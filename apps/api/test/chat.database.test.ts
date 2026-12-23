import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chatEventSchema, chatHistorySchema, chatResponseSchema, type ChatEvent } from '@krikbuzz/shared';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createModerator } from '../src/ai/moderation.ts';
import { AiProviderError, type AiProvider } from '../src/ai/provider.ts';
import { createApp } from '../src/app.ts';
import { defaultSimulatorIntervalMs, loadEnvironment } from '../src/config/env.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { attachBallHub } from '../src/realtime/hub.ts';
import { createAuthService } from '../src/services/auth.ts';
import { createChatService } from '../src/services/chat.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import { hashPassword } from '../src/services/passwords.ts';
import { prismaUsers } from '../src/services/users.ts';

loadEnvironment();
const databaseUrl = process.env.TEST_DATABASE_URL;
const directUrl = process.env.TEST_DATABASE_URL_UNPOOLED || databaseUrl;
const migrations = new URL('../prisma/migrations/', import.meta.url);
const path = '/api/matches/demo/chat';
const safe = { allowed: true, category: 'safe' };
const blocked = { allowed: false, category: 'harassment' };

describe.skipIf(!databaseUrl)('PostgreSQL fan chat', () => {
  const schema = `chat_test_${randomUUID().replaceAll('-', '')}`;
  const secret = randomBytes(32).toString('base64');
  let db: ReturnType<typeof createPrismaClient>;
  let direct: Client;
  let schemaCreated = false;
  let fixtureUrl: string;
  let running: Awaited<ReturnType<typeof start>>;
  let tokens: string[];
  const sockets = new Set<WebSocket>();
  const complete = vi.fn<AiProvider['completeJson']>();
  const published = vi.fn<(event: ChatEvent) => void>();

  async function start(prisma: typeof db) {
    const matches = createMatchService(prisma, () => ({ kind: 'legal', runs: 0 }), ball => hub.publish(ball));
    const chat = createChatService(prisma, createModerator({ completeJson: complete }, 'fixture-model'), event => {
      published(event);
      hub.publishChat(event);
    });
    const auth = createAuthService(prismaUsers(prisma), secret);
    const server = createServer(createApp(auth, matches, chat));
    const hub = attachBallHub(server, matches);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing chat test server address');
    const host = `127.0.0.1:${address.port}`;
    return {
      host, api: request(`http://${host}`), matches, auth,
      async stop() {
        await hub.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
      },
    };
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    fixtureUrl = url.href;
    direct = new Client({ connectionString: directUrl, connectionTimeoutMillis: 15_000 });
    await direct.connect();
    await direct.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await direct.query(`SET search_path TO "${schema}"`);
    const files = (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory())
      .map(entry => entry.name).sort();
    for (const name of files) await direct.query(await readFile(new URL(`${name}/migration.sql`, migrations), 'utf8'));
    db = createPrismaClient(fixtureUrl);
    await bootstrapDemo(db);
    await db.match.create({ data: { id: 'other', homeTeamId: 'nagpur-strikers', awayTeamId: 'mumbai-blazers' } });
    running = await start(db);
    const password = 'fixture-chat-password';
    const passwordHash = await hashPassword(password);
    const users = [
      { id: 'fan-a', email: 'a@example.test', name: 'Asha', role: 'fan' as const, passwordHash },
      { id: 'fan-b', email: 'b@example.test', name: 'Ravi', role: 'fan' as const, passwordHash },
      { id: 'admin', email: 'admin@example.test', name: 'Admin', role: 'admin' as const, passwordHash },
    ];
    await db.user.createMany({ data: users });
    tokens = await Promise.all(users.map(async ({ email }) => (await running.auth.login({ email, password })).token));
  }, 65_000);

  afterAll(async () => {
    try {
      await running?.stop();
      await db?.$disconnect();
      if (schemaCreated) await direct.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await direct?.end();
    }
  }, 30_000);

  beforeEach(async () => {
    await db.chatMessage.deleteMany();
    await db.chatAttempt.deleteMany();
    complete.mockReset().mockResolvedValue(safe);
    published.mockReset();
  }, 20_000);

  afterEach(() => {
    for (const socket of sockets) socket.terminate();
    sockets.clear();
  });

  const submit = (text: unknown, index = 0, endpoint = path) =>
    running.api.post(endpoint).auth(tokens[index]!, { type: 'bearer' }).send({ text });
  const history = async () => chatHistorySchema.parse((await running.api.get(path).expect(200)).body);

  async function subscribe(matchId = 'demo') {
    const since = await running.matches.latestSeq(matchId);
    const socket = new WebSocket(`ws://${running.host}/ws?matchId=${matchId}&since=${since}`);
    const messages: unknown[] = [];
    sockets.add(socket);
    socket.on('message', raw => messages.push(JSON.parse(raw.toString())));
    await once(socket, 'open', { signal: AbortSignal.timeout(8000) });
    return messages;
  }

  test('authenticates fans and rejects invalid input before reserving or moderating', async () => {
    await running.api.post(path).send({ text: 'great' }).expect(401);
    await running.api.post(path).auth('invalid', { type: 'bearer' }).send({ text: 'great' }).expect(401);
    await submit('great', 2).expect(403);
    await submit('great', 0, '/api/matches/unknown/chat').expect(404);
    await running.api.get('/api/matches/unknown/chat').expect(404);
    await Promise.all(['', '   ', 'x'.repeat(501), 3].map(text => submit(text).expect(400)));
    await running.api.post(path).auth(tokens[0]!, { type: 'bearer' }).send({ text: 'great', name: 'spoof' }).expect(400);
    expect(complete).not.toHaveBeenCalled();
    expect(await db.chatAttempt.count()).toBe(0);
  }, 25_000);

  test('persists an approved message, publishes once to its match, and keeps the ball cursor', async () => {
    const before = await running.matches.latestSeq('demo');
    const [first, second, other] = await Promise.all([subscribe(), subscribe(), subscribe('other')]);
    const { body } = await submit('  Great batting!  ').expect(201);
    const result = chatResponseSchema.parse(body);
    expect(body).toEqual(result);
    const { matchId, ...content } = result.message;
    expect(content).toMatchObject({ user: { id: 'fan-a', name: 'Asha' }, text: 'Great batting!' });
    expect(await db.chatMessage.findUniqueOrThrow({ where: { id: content.id } })).toMatchObject({ text: content.text });
    const event = chatEventSchema.parse({ type: 'chat', matchId, message: content });
    await vi.waitFor(() => {
      expect(first).toEqual([event]);
      expect(second).toEqual([event]);
    }, { timeout: 8000 });
    expect(other).toEqual([]);
    expect(published).toHaveBeenCalledExactlyOnceWith(event);
    expect((await history()).messages).toEqual([result.message]);
    expect(await running.matches.latestSeq('demo')).toBe(before);
    const ball = await running.matches.simulate('demo');
    await vi.waitFor(() => expect(first).toEqual([event, ball]), { timeout: 8000 });
  }, 30_000);

  test('rejects abusive messages privately and charges those attempts before the sixth request', async () => {
    const messages = await subscribe();
    complete.mockResolvedValue(blocked);
    const responses = await Promise.all(Array.from({ length: 6 }, () => submit('fixture abuse')));
    expect(responses.map(result => result.status).sort()).toEqual([422, 422, 422, 422, 422, 429]);
    expect(responses.find(result => result.status === 429)?.headers['retry-after']).toMatch(/^\d+$/);
    expect(complete).toHaveBeenCalledTimes(5);
    expect(await db.chatAttempt.count()).toBe(5);
    expect((await history()).messages).toEqual([]);
    expect(messages).toEqual([]);
    expect(published).not.toHaveBeenCalled();
  }, 30_000);

  test('shares a concurrency-safe window across matches, separates users, and expires old attempts', async () => {
    const otherPath = '/api/matches/other/chat';
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => submit('Cheers', 0, index % 2 ? path : otherPath)));
    expect(results.map(result => result.status).sort()).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
    expect(complete).toHaveBeenCalledTimes(5);
    const { rows: [recent] } = await direct.query<{ count: number }>(`
      SELECT count(*)::int AS count FROM "ChatAttempt"
      WHERE "createdAt" >= (clock_timestamp() AT TIME ZONE 'UTC') - interval '30 seconds'
        AND "createdAt" <= clock_timestamp() AT TIME ZONE 'UTC'
    `);
    expect(recent?.count).toBe(5);
    await submit('Different fan', 1).expect(201);
    await direct.query(`UPDATE "ChatAttempt"
      SET "createdAt" = (statement_timestamp() AT TIME ZONE 'UTC') - interval '11 seconds' WHERE "userId" = $1`, ['fan-a']);
    await submit('New window', 0).expect(201);
    expect(await db.chatAttempt.count({ where: { userId: 'fan-a' } })).toBe(6);
    await direct.query(`UPDATE "ChatAttempt"
      SET "createdAt" = (statement_timestamp() AT TIME ZONE 'UTC') - interval '2 hours'
      WHERE "userId" = $1 AND "createdAt" < (statement_timestamp() AT TIME ZONE 'UTC') - interval '10 seconds'`, ['fan-a']);
    const chat = createChatService(db, createModerator({ completeJson: complete }, 'fixture-model'));
    expect(await chat.pruneAttempts()).toBe(5);
    expect(await db.chatAttempt.count()).toBe(2);
  }, 40_000);

  test('fails closed on timeout, upstream failures, and invalid or contradictory model output', async () => {
    const messages = await subscribe();
    complete.mockRejectedValueOnce(new AiProviderError('timeout'))
      .mockRejectedValueOnce(new AiProviderError('http', 429, 86_090_000))
      .mockRejectedValueOnce(new AiProviderError('http', 401))
      .mockResolvedValueOnce({ allowed: 'yes' })
      .mockResolvedValueOnce({ allowed: true, category: 'threat' });
    const results = await Promise.all(Array.from({ length: 5 }, () => submit('Unmoderated fixture').expect(503)));
    expect(results.map(result => result.headers['retry-after']).filter(Boolean)).toEqual(['86090']);
    expect(await db.chatAttempt.count()).toBe(5);
    expect((await history()).messages).toEqual([]);
    expect(messages).toEqual([]);
    expect(published).not.toHaveBeenCalled();
  }, 30_000);

  test('keeps approved messages in history when publication fails and suppresses events when persistence fails', async () => {
    await direct.query(`CREATE FUNCTION fail_chat_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture insert failure'; END $$`);
    await direct.query(`CREATE TRIGGER fail_chat_insert AFTER INSERT ON "ChatMessage"
      FOR EACH ROW EXECUTE FUNCTION fail_chat_insert()`);
    try {
      await submit('Transaction rollback fixture').expect(500);
      expect((await history()).messages).toEqual([]);
      expect(published).not.toHaveBeenCalled();
    } finally {
      await direct.query('DROP TRIGGER fail_chat_insert ON "ChatMessage"');
      await direct.query('DROP FUNCTION fail_chat_insert()');
    }
    published.mockImplementationOnce(() => { throw new Error('fixture publication failure'); });
    await submit('Persisted despite delivery failure').expect(201);
    expect((await history()).messages.map(message => message.text)).toEqual(['Persisted despite delivery failure']);
  }, 30_000);

  test('returns bounded chronological history and paginates equal timestamps without overlap', async () => {
    await db.chatMessage.createMany({
      data: Array.from({ length: 53 }, (_, index) => ({
        id: `fixture-${String(index).padStart(3, '0')}`, matchId: 'demo', userId: 'fan-a',
        text: 'Fixture', createdAt: new Date('2026-12-22T08:00:00.000Z'),
      })),
    });
    const latest = await history();
    expect(latest.messages).toHaveLength(50);
    expect(latest.messages[0]?.id).toBe('fixture-003');
    expect(latest.messages.at(-1)?.id).toBe('fixture-052');
    const older = chatHistorySchema.parse((await running.api.get(path).query({ before: latest.nextBefore }).expect(200)).body);
    expect(older.messages.map(message => message.id)).toEqual(['fixture-000', 'fixture-001', 'fixture-002']);
    expect(older.nextBefore).toBeNull();
    await Promise.all([
      running.api.get(path).query({ limit: 101 }).expect(400),
      running.api.get(path).query({ limit: 0 }).expect(400),
      running.api.get(path).query({ before: 'unknown' }).expect(400),
    ]);
  }, 30_000);

  test('commits and streams a delivery while a moderation request is pending', async () => {
    const messages = await subscribe();
    let markEntered!: () => void;
    let release!: (result: unknown) => void;
    const entered = new Promise<void>(resolve => { markEntered = resolve; });
    const pending = new Promise<unknown>(resolve => { release = resolve; });
    complete.mockImplementationOnce(() => {
      markEntered();
      return pending;
    });
    const submitting = submit('Held moderation').then(response => response);
    try {
      await entered;
      expect(await db.chatAttempt.count()).toBe(1);
      expect(await db.chatMessage.count()).toBe(0);
      const ball = await running.matches.simulateAutomatically(defaultSimulatorIntervalMs);
      expect(ball).not.toBeNull();
      await vi.waitFor(() => expect(messages).toEqual([ball]), { timeout: 8000 });
    } finally {
      release(safe);
    }
    expect((await submitting).status).toBe(201);
  }, 30_000);

  test('preserves history through cycle rollover and a fresh API process state', async () => {
    await submit('Across cycles').expect(201);
    const summary = (await running.matches.list())[0]!;
    await db.innings.updateMany({ where: { cycleId: summary.cycle.id }, data: { completed: true } });
    await db.innings.create({
      data: { cycleId: summary.cycle.id, number: 2, battingTeamId: summary.teams.away.id, legalBalls: 119 },
    });
    await running.matches.simulate('demo');
    expect((await running.matches.simulate('demo')).cycleId).not.toBe(summary.cycle.id);
    const freshDb = createPrismaClient(fixtureUrl);
    const fresh = await start(freshDb);
    try {
      await running.stop();
      const result = chatHistorySchema.parse((await fresh.api.get(path).expect(200)).body);
      expect(result.messages.map(message => message.text)).toEqual(['Across cycles']);
    } finally {
      running = fresh;
      await freshDb.$disconnect();
    }
  }, 40_000);
});
