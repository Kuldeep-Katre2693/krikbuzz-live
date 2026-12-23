import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { ballEventSchema, type BallEvent } from '@krikbuzz/shared';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.ts';
import { defaultSimulatorIntervalMs, loadEnvironment } from '../src/config/env.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { attachBallHub } from '../src/realtime/hub.ts';
import { createAuthService } from '../src/services/auth.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import { hashPassword } from '../src/services/passwords.ts';
import type { Outcome } from '../src/services/scoring.ts';
import { startSimulator } from '../src/services/simulator.ts';
import { prismaUsers } from '../src/services/users.ts';

loadEnvironment();
const databaseUrl = process.env.TEST_DATABASE_URL;
const directUrl = process.env.TEST_DATABASE_URL_UNPOOLED || databaseUrl;
const dot = { kind: 'legal', runs: 0 } as const;

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}

describe.skipIf(!databaseUrl)('WebSocket integration with PostgreSQL', () => {
  const schema = `ws_test_${randomUUID().replaceAll('-', '')}`;
  const secret = randomBytes(32).toString('base64');
  let schemaCreated = false;
  let fixtureUrl: string;
  const clients = new Set<WebSocket>();
  let chooseOutcome: () => Outcome = () => dot;
  let server: Awaited<ReturnType<typeof startServer>>;
  let admin: string;

  async function startServer(heartbeatMs?: number) {
    const prisma = createPrismaClient(fixtureUrl);
    const auth = createAuthService(prismaUsers(prisma), secret);
    const matches = createMatchService(prisma, () => chooseOutcome(), ball => publish(ball));
    const http = createServer(createApp(auth, matches));
    const history = { latestSeq: matches.latestSeq, ballBatch: matches.ballBatch };
    const hub = attachBallHub(http, history, { heartbeatMs });
    let publish = hub.publish;
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Invalid listener address');
    return {
      prisma, auth, matches, hub, history,
      client: request(http),
      url: `ws://127.0.0.1:${address.port}`,
      overridePublish(next: typeof hub.publish) { publish = next; },
      async close() {
        const closed = new Promise<void>(resolve => http.close(() => resolve()));
        await Promise.all([closed, hub.close()]);
        await prisma.$disconnect();
      },
    };
  }

  async function subscribe(path: string, origin = server.url, autoPong = true) {
    const socket = new WebSocket(origin + path, { handshakeTimeout: 8000, autoPong });
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    socket.on('error', () => { /* open and close are asserted by the test */ });
    const messages: BallEvent[] = [];
    socket.on('message', data => { messages.push(ballEventSchema.parse(JSON.parse(data.toString()))); });
    await once(socket, 'open', { signal: AbortSignal.timeout(8000) });
    return {
      socket, messages,
      async receive(count: number) {
        await vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(count), { timeout: 12_000 });
        return messages.map(ball => ball.seq);
      },
      async disconnect() {
        const closed = once(socket, 'close');
        socket.close();
        await closed;
      },
    };
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    fixtureUrl = url.toString();
    const direct = new Client({ connectionString: directUrl, connectionTimeoutMillis: 15_000 });
    try {
      await direct.connect();
      await direct.query(`CREATE SCHEMA "${schema}"`);
      schemaCreated = true;
      await direct.query(`SET search_path TO "${schema}"`);
      const migrations = new URL('../prisma/migrations/', import.meta.url);
      const folders = (await readdir(migrations, { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
      for (const folder of folders) {
        await direct.query(await readFile(new URL(`${folder}/migration.sql`, migrations), 'utf8'));
      }
    } finally {
      await direct.end();
    }
    server = await startServer();
    await bootstrapDemo(server.prisma);
    const email = 'ws-admin@example.test';
    const password = 'websocket-fixture-password';
    await server.prisma.user.create({
      data: { email, name: 'WebSocket Fixture', passwordHash: await hashPassword(password), role: 'admin' },
    });
    ({ token: admin } = await server.auth.login({ email, password }));
  }, 60_000);

  afterEach(() => {
    for (const socket of clients) socket.terminate();
    chooseOutcome = () => dot;
    server?.overridePublish(server.hub.publish);
  });

  afterAll(async () => {
    await server?.close();
    if (!schemaCreated) return;
    const direct = new Client({ connectionString: directUrl, connectionTimeoutMillis: 15_000 });
    try {
      await direct.connect();
      await direct.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await direct.end();
    }
  }, 30_000);

  const latest = async () => (await server.matches.latestSeq('demo'))!;
  const connect = (since: number) => subscribe(`/ws?matchId=demo&since=${since}`);
  const simulate = () => server.matches.simulate('demo');

  test.each([
    ['/wrong?matchId=demo', 404], ['/ws', 400], ['/ws?matchId=%20', 400],
    ['/ws?matchId=unknown', 404], ['/ws?matchId=demo&matchId=demo', 400],
    ['/ws?matchId=demo&since=-1', 400], ['/ws?matchId=demo&since=1.5', 400],
    ['/ws?matchId=demo&since=', 400], ['/ws?matchId=demo&since=0&since=1', 400],
    ['/ws?matchId=demo&since=0?wrong', 400], ['/ws?matchId=demo&unknown=1', 400],
    ['/ws?matchId=demo&since=999999', 409], ['/ws?matchId=demo&since=9007199254740992', 400],
  ])('rejects %s with %s', async (path, status) => {
    const socket = new WebSocket(server.url + path, { handshakeTimeout: 8000 });
    socket.on('error', () => { /* expected upgrade rejection */ });
    const response = await new Promise<number | undefined>(resolve => {
      socket.once('unexpected-response', (_request, result) => {
        result.resume();
        socket.terminate();
        resolve(result.statusCode);
      });
      socket.once('error', () => resolve(undefined));
    });
    expect(response).toBe(status);
  }, 12_000);

  test('public viewers receive the same committed admin delivery as the REST API', async () => {
    const cursor = await latest();
    const [first, second] = await Promise.all([connect(cursor), connect(cursor)]);
    const response = await server.client.post('/api/matches/demo/simulate')
      .auth(admin, { type: 'bearer' }).expect(201);
    expect(await first.receive(1)).toEqual([cursor + 1]);
    expect(await second.receive(1)).toEqual([cursor + 1]);
    const replay = await server.client.get(`/api/matches/demo/balls?since=${cursor}`).expect(200);
    expect(first.messages).toEqual([response.body.ball]);
    expect(second.messages).toEqual(replay.body.balls);
    await server.client.get('/api/health').expect(200, { status: 'ok' });
  }, 30_000);

  test('a rolled-back delivery leaves no event or skip', async () => {
    const cursor = await latest();
    const fan = await connect(cursor);
    chooseOutcome = () => { throw new Error('fixture rollback'); };
    await expect(simulate()).rejects.toThrow('fixture rollback');
    expect(await latest()).toBe(cursor);
    chooseOutcome = () => dot;
    const committed = await simulate();
    expect(await fan.receive(1)).toEqual([cursor + 1]);
    expect(fan.messages).toEqual([committed]);
  }, 30_000);

  test('replays from omitted, zero, and nonzero cursors, including after disconnect', async () => {
    const cursor = await latest();
    const first = await connect(cursor);
    await simulate();
    expect(await first.receive(1)).toEqual([cursor + 1]);
    await first.disconnect();
    await simulate();
    await simulate();
    await simulate();
    const end = await latest();
    const [omitted, zero, reconnect] = await Promise.all([
      subscribe('/ws?matchId=demo'), connect(0), connect(cursor + 1),
    ]);
    const all = await zero.receive(end);
    expect(all).toEqual(Array.from({ length: end }, (_, index) => index + 1));
    expect(await omitted.receive(end)).toEqual(all);
    expect(await reconnect.receive(3)).toEqual([cursor + 2, cursor + 3, cursor + 4]);
  }, 40_000);

  test('replays bounded pages and includes a delivery committed while a page is held', async () => {
    const cursor = await latest();
    await simulate();
    await simulate();
    const entered = barrier();
    const resume = barrier();
    const actual = server.history.ballBatch;
    const replay = vi.spyOn(server.history, 'ballBatch').mockImplementation(async (id, from, to) => {
      const balls = await actual(id, from, to, 1);
      if (from === cursor) {
        entered.release();
        await resume.reached;
      }
      return balls;
    });

    try {
      const fan = await connect(cursor);
      await entered.reached;
      const during = await simulate();
      server.hub.publish(during);
      resume.release();
      expect(await fan.receive(3)).toEqual([cursor + 1, cursor + 2, cursor + 3]);
      const live = await simulate();
      expect(await fan.receive(4)).toEqual([cursor + 1, cursor + 2, cursor + 3, live.seq]);
      expect(replay.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      resume.release();
      replay.mockRestore();
    }
  }, 45_000);

  test('opt-in viewers receive the ready marker after ordered replay and before live deliveries', async () => {
    const cursor = await latest();
    await simulate();
    await simulate();
    const socket = new WebSocket(`${server.url}/ws?matchId=demo&since=${cursor}&ready=1`);
    clients.add(socket);
    const received: { type: string; matchId: string; seq: number }[] = [];
    socket.on('message', data => { received.push(JSON.parse(data.toString())); });
    await vi.waitFor(() => expect(received).toHaveLength(3));
    expect(received.map(({ type, seq }) => [type, seq])).toEqual([
      ['ball', cursor + 1], ['ball', cursor + 2], ['ready', cursor + 2],
    ]);
    expect(received[2]).toEqual({ type: 'ready', matchId: 'demo', seq: cursor + 2 });
    await simulate();
    await vi.waitFor(() => expect(received[3]).toMatchObject({ type: 'ball', seq: cursor + 3 }));
  });

  test('uses PostgreSQL to fill an out-of-order publication gap during concurrent simulation', async () => {
    const cursor = await latest();
    const replayReady = barrier();
    const original = server.history.latestSeq;
    const watch = vi.spyOn(server.history, 'latestSeq').mockImplementation(async id => {
      const result = await original(id);
      // Let the replay continuation switch to live before generating deliveries.
      setImmediate(replayReady.release);
      return result;
    });
    try {
      const fan = await connect(cursor);
      await replayReady.reached;
      // A prime delivery establishes the fan in live mode before ordering is tested.
      const prime = await simulate();
      expect(await fan.receive(1)).toEqual([prime.seq]);
      let missing: BallEvent | undefined;
      server.overridePublish(ball => {
        if (ball.seq === prime.seq + 1) {
          missing = ball;
          return;
        }
        server.hub.publish(ball);
      });
      await Promise.all([simulate(), simulate()]);
      expect(await fan.receive(3)).toEqual([prime.seq, prime.seq + 1, prime.seq + 2]);
      server.hub.publish(missing!);
      server.overridePublish(server.hub.publish);
      await simulate();
      expect(await fan.receive(4)).toEqual([prime.seq, prime.seq + 1, prime.seq + 2, prime.seq + 3]);
    } finally {
      watch.mockRestore();
    }
  }, 40_000);

  test('reconciles a committed tail with no later notification and ignores its delayed publication', async () => {
    const cursor = await latest();
    const fan = await connect(cursor);
    const prime = await simulate();
    expect(await fan.receive(1)).toEqual([prime.seq]);
    server.overridePublish(() => {});
    const missing = await simulate();
    await server.hub.reconcile(false);
    expect(fan.messages).toHaveLength(1);
    const closed = once(fan.socket, 'close', { signal: AbortSignal.timeout(8000) });
    await server.hub.reconcile(false);
    expect(await fan.receive(2)).toEqual([prime.seq, missing.seq]);
    expect((await closed)[0]).toBe(1012);
    const reconnected = await connect(missing.seq);
    server.hub.publish(missing);
    server.overridePublish(server.hub.publish);
    const after = await simulate();
    expect(await reconnected.receive(1)).toEqual([after.seq]);
  });

  test('publishes automatic simulation through the same committed path', async () => {
    const cursor = await latest();
    const fan = await connect(cursor);
    const simulator = startSimulator(server.matches, defaultSimulatorIntervalMs);
    try {
      await simulator.ready;
      expect(await fan.receive(1)).toEqual([cursor + 1]);
      const [persisted] = await server.matches.balls('demo', cursor);
      expect(fan.messages[0]).toEqual(persisted);
    } finally {
      await simulator.stop();
    }
  }, 30_000);

  test('replays the cycle boundary after rebuilding the API and its PostgreSQL client', async () => {
    // Put the fixture at the last legal ball of its chase so just two real commits span the cycle.
    const current = (await server.matches.list())[0]!;
    await server.prisma.innings.updateMany({
      where: { cycleId: current.cycle.id }, data: { completed: true },
    });
    await server.prisma.innings.create({
      data: {
        cycleId: current.cycle.id, number: 2, battingTeamId: current.teams.away.id,
        legalBalls: 119, target: 30,
      },
    });
    const cursor = await latest();
    const last = await simulate();
    const first = await simulate();
    expect(last.cycleId).not.toBe(first.cycleId);
    await server.close();
    server = await startServer();
    const fan = await connect(cursor);
    expect(await fan.receive(2)).toEqual([last.seq, first.seq]);
    expect(fan.messages).toEqual([last, first]);
  }, 45_000);

  test('cleans up closed connections and rejects inbound messages', async () => {
    const fan = await connect(await latest());
    const closed = once(fan.socket, 'close');
    const before = await latest();
    fan.socket.send(JSON.stringify({ type: 'simulate' }));
    expect((await closed)[0]).toBe(1008);
    await vi.waitFor(() => expect(server.hub.connectionCount).toBe(0), { timeout: 3000 });
    expect(await latest()).toBe(before);
  }, 20_000);

  test('terminates a slow fan and lets it replay while another fan stays live', async () => {
    const cursor = await latest();
    const slow = await connect(cursor);
    const healthy = await connect(cursor);
    const prime = await simulate();
    await Promise.all([slow.receive(1), healthy.receive(1)]);
    const closed = once(slow.socket, 'close');
    const buffer = vi.spyOn(WebSocket.prototype, 'bufferedAmount', 'get').mockReturnValueOnce(2_000_000);
    try {
      const next = await simulate();
      expect((await closed)[0]).toBe(1006);
      expect(await healthy.receive(2)).toEqual([prime.seq, next.seq]);
      const returning = await connect(prime.seq);
      expect(await returning.receive(1)).toEqual([next.seq]);
    } finally {
      buffer.mockRestore();
    }
  }, 30_000);

  test('heartbeat removes a viewer that does not pong and shutdown closes healthy viewers', async () => {
    const short = await startServer(250);
    try {
      const cursor = await latest();
      const idle = await subscribe(`/ws?matchId=demo&since=${cursor}`, short.url, false);
      const idleClosed = once(idle.socket, 'close', { signal: AbortSignal.timeout(6000) });
      const healthy = await subscribe(`/ws?matchId=demo&since=${cursor}`, short.url);
      expect((await idleClosed)[0]).toBe(1006);
      expect(healthy.socket.readyState).toBe(WebSocket.OPEN);
      const closed = once(healthy.socket, 'close');
      await short.close();
      expect((await closed)[0]).toBe(1001);
      expect(short.hub.connectionCount).toBe(0);
    } finally {
      await short.close();
    }
  }, 25_000);
});
