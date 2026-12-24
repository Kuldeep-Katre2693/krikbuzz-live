import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { createApp } from '../src/app.ts';
import { loadEnvironment } from '../src/config/env.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { wicketPushRouter } from '../src/push/router.ts';
import { createWebPushTransport, readVapid, trustedPushEndpoint, type PushTransport } from '../src/push/transport.ts';
import { createWicketPushWorker } from '../src/push/worker.ts';
import { createAuthService } from '../src/services/auth.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import type { Outcome } from '../src/services/scoring.ts';
import { prismaUsers } from '../src/services/users.ts';

function subscription() {
  const key = createECDH('prime256v1');
  key.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/fixture-${randomUUID()}`, expirationTime: null,
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
}
const keys = generateVAPIDKeys();
const validConfig = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'mailto:push@example.test' };
const route = '/api/matches/demo/notifications';

test('requires a valid VAPID pair and contact, and treats missing configuration as disabled', () => {
  expect(readVapid({})).toBeUndefined();
  expect(readVapid(validConfig)?.publicKey).toBe(keys.publicKey);
  expect(readVapid({ ...validConfig, VAPID_PRIVATE_KEY: generateVAPIDKeys().privateKey })).toBeUndefined();
  expect(readVapid({ ...validConfig, VAPID_SUBJECT: 'example.test' })).toBeUndefined();
});

test('validates provider origins and refuses redirects and untrusted outbound endpoints', async () => {
  const valid = subscription();
  const invalid = [
    'http://fcm.googleapis.com/fcm/send/placeholder-placeholder',
    'https://example.test/fcm/send/placeholder-placeholder',
    'https://127.0.0.1/',
    'https://fcm.googleapis.com:443/fcm/send/placeholder-placeholder',
    'https://fcm.googleapis.com/path',
    'https://fcm.googleapis.com/fcm/send/placeholder-placeholder#test',
  ];
  expect(invalid.every(endpoint => !trustedPushEndpoint(endpoint))).toBe(true);
  expect(trustedPushEndpoint(valid.endpoint)).toBe(true);
  expect(trustedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/synthetic-fixture-token')).toBe(true);
  expect(trustedPushEndpoint('https://web.push.apple.com/synthetic-fixture-token')).toBe(true);
  expect(trustedPushEndpoint('https://wns2-example.notify.windows.com/w/?token=fixture')).toBe(true);
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response(null,
    { status: 302, headers: { Location: 'https://example.test/' } }));
  const transport = createWebPushTransport(readVapid(validConfig)!, upstream);
  await expect(transport({ endpoint: invalid[0]!, ...valid.keys }, 'fixture', 60)).resolves.toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  await expect(transport({ endpoint: valid.endpoint, ...valid.keys }, 'fixture', 60)).resolves.toBe(302);
  expect(upstream).toHaveBeenCalledExactlyOnceWith(valid.endpoint, expect.objectContaining({ method: 'POST', redirect: 'manual' }));
  expect(upstream.mock.calls[0]![1]!.body).toBeInstanceOf(Uint8Array);
});

loadEnvironment();
const fixtureDb = process.env.TEST_DATABASE_URL;
describe.skipIf(!fixtureDb)('PostgreSQL wicket push', () => {
  const schema = `wicket_push_test_${randomUUID().replaceAll('-', '')}`;
  let sql: Client;
  let db: ReturnType<typeof createPrismaClient>;
  let dbUrl: string;
  let created = false;
  let auth: ReturnType<typeof createAuthService>;
  let fan: string;
  let other: string;
  let outcome: Outcome;
  let simulate: () => ReturnType<ReturnType<typeof createMatchService>['simulate']>;

  beforeAll(async () => {
    const url = new URL(fixtureDb!);
    url.searchParams.set('schema', schema);
    dbUrl = url.href;
    sql = new Client({ connectionString: process.env.TEST_DATABASE_URL_UNPOOLED || fixtureDb, connectionTimeoutMillis: 15_000 });
    await sql.connect();
    await sql.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await sql.query(`SET search_path TO "${schema}"`);
    const migrations = new URL('../prisma/migrations/', import.meta.url);
    for (const entry of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      await sql.query(await readFile(new URL(`${entry.name}/migration.sql`, migrations), 'utf8'));
    }
    db = createPrismaClient(dbUrl);
    await bootstrapDemo(db);
    auth = createAuthService(prismaUsers(db), randomBytes(32).toString('base64url'));
    fan = (await auth.signup({ email: 'push-fan@example.test', name: 'Fan', password: 'test-password' })).token;
    other = (await auth.signup({ email: 'push-other@example.test', name: 'Other fan', password: 'test-password' })).token;
    const match = createMatchService(db, () => outcome, undefined, true);
    simulate = () => match.simulate('demo');
  }, 40_000);

  beforeEach(async () => {
    outcome = { kind: 'legal', runs: 0 };
    await db.wicketPush.deleteMany();
    await db.pushSubscription.deleteMany();
    await db.chatAttempt.deleteMany({ where: { scope: 'push' } });
  });

  afterAll(async () => {
    try {
      await db?.$disconnect();
      if (created) await sql.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally { await sql?.end(); }
  });

  const api = () => request(createApp(undefined, undefined, undefined, undefined, { wicketPush: wicketPushRouter(db, auth, keys.publicKey) }));
  const add = (value = subscription(), token = fan) => api().put(route).auth(token, { type: 'bearer' }).send(value);
  const remove = (endpoint: string, token = fan) => api().delete(route).auth(token, { type: 'bearer' }).send({ endpoint });
  async function wicket() {
    outcome = { kind: 'wicket' };
    return simulate();
  }

  test('requires a fan, returns only the public key and enforces ownership and idempotency', async () => {
    await api().get(route).expect(401);
    await api().get(route).auth(fan, { type: 'bearer' }).expect(200, { available: true, publicKey: keys.publicKey });
    const selected = subscription();
    const registrations = await Promise.all([add(selected), add(selected)]);
    expect(registrations.map(response => response.status)).toEqual([204, 204]);
    await add(selected, other).expect(409);
    await remove(selected.endpoint, other).expect(409);
    await api().post(route + '/status').auth(other, { type: 'bearer' }).send({ endpoint: selected.endpoint }).expect(200, { enabled: false });
    await api().post(route + '/status').auth(fan, { type: 'bearer' }).send({ endpoint: selected.endpoint }).expect(200, { enabled: true });
    expect(await db.pushSubscription.count()).toBe(1);
    await remove(selected.endpoint).expect(204);
    await remove(selected.endpoint).expect(204);
    expect(await db.pushSubscription.count()).toBe(0);
  });

  test('rejects malformed subscriptions and bounds registration and request rates', async () => {
    const value = subscription();
    const disabled = request(createApp(undefined, undefined, undefined, undefined, { wicketPush: wicketPushRouter(db, auth) }));
    await disabled.get(route).auth(fan, { type: 'bearer' }).expect(200, { available: false });
    await disabled.put(route).auth(fan, { type: 'bearer' }).send(value).expect(503);
    await add({ ...value, endpoint: 'https://example.test/push' }).expect(400);
    await add({ ...value, keys: { ...value.keys, auth: 'invalid' } }).expect(400);
    await api().put(route).auth(fan, { type: 'bearer' }).send({ endpoint: 'x'.repeat(5000) }).expect(413);
    for (let index = 0; index < 5; index++) await add().expect(204);
    await add().expect(409);
    for (let index = 0; index < 6; index++) await add().expect(409);
    const limited = await add().expect(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  }, 25_000);

  test('enqueues only committed wickets and rolls back the outbox with the ball', async () => {
    const normal = await simulate();
    expect(await db.wicketPush.count()).toBe(0);
    await sql.query(`CREATE FUNCTION reject_wicket_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture rollback'; END $$`);
    await sql.query(`CREATE TRIGGER reject_wicket_fixture AFTER INSERT ON "WicketPush"
      FOR EACH ROW EXECUTE FUNCTION reject_wicket_fixture()`);
    try {
      await expect(wicket()).rejects.toThrow();
      expect(await db.wicketPush.count()).toBe(0);
      expect((await db.match.findUniqueOrThrow({ where: { id: 'demo' } })).latestSeq).toBe(normal.seq);
    } finally {
      await sql.query(`DROP TRIGGER reject_wicket_fixture ON "WicketPush"; DROP FUNCTION reject_wicket_fixture()`);
    }
    const ball = await wicket();
    expect(ball.isWicket).toBe(true);
    expect(ball.seq).toBe(normal.seq + 1);
    expect(await db.wicketPush.count()).toBe(1);
  });

  test('two workers claim each opted-in recipient once and skip late subscriptions', async () => {
    await add().expect(204);
    await add().expect(204);
    const ball = await wicket();
    await add().expect(204);
    const second = createPrismaClient(dbUrl);
    const send = vi.fn<PushTransport>().mockResolvedValue(201);
    try {
      await Promise.all([db, second].map(client => createWicketPushWorker(client, send).runOnce()));
      expect(send).toHaveBeenCalledTimes(2);
      expect(new Set(send.mock.calls.map(([target]) => target.endpoint)).size).toBe(2);
      expect(JSON.parse(send.mock.calls[0]![1])).toMatchObject({ type: 'wicket', matchId: 'demo', seq: ball.seq,
        battingTeam: 'Nagpur Strikers', dismissedPlayer: ball.dismissedPlayer?.name, scoreRuns: ball.score.runs,
        scoreWickets: ball.score.wickets, over: ball.over });
      expect(await db.wicketPush.count()).toBe(0);
      expect(await db.wicketPushDelivery.count()).toBe(0);
    } finally { await second.$disconnect(); }
  });

  test('recovers a lease and bounds retries, removes invalid subscriptions, and expires stale work', async () => {
    await add().expect(204);
    await wicket();
    const send = vi.fn<PushTransport>().mockResolvedValueOnce(429).mockResolvedValueOnce(503).mockResolvedValueOnce(410);
    const worker = createWicketPushWorker(db, send);
    const past = new Date(Date.now() - 10_000);
    await worker.runOnce();
    expect(await db.wicketPushDelivery.findFirst()).toMatchObject({ attempts: 1, leaseToken: null });
    await worker.runOnce();
    expect(send).toHaveBeenCalledTimes(1);
    await db.wicketPushDelivery.updateMany({ data: { leaseToken: 'expired-worker-lease', availableAt: past } });
    await worker.runOnce();
    expect(await db.wicketPushDelivery.findFirst()).toMatchObject({ attempts: 2 });
    await db.wicketPushDelivery.updateMany({ data: { availableAt: past } });
    await worker.runOnce();
    expect(send).toHaveBeenCalledTimes(3);
    expect(await db.pushSubscription.count()).toBe(0);
    await add().expect(204);
    await wicket();
    await db.wicketPush.updateMany({ data: { expiresAt: past } });
    await worker.runOnce();
    expect(send).toHaveBeenCalledTimes(3);
    expect(await db.wicketPush.count()).toBe(0);
  });
});
