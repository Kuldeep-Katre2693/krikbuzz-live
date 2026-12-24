import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  authResponseSchema, ballEventSchema, chatHistorySchema, chatResponseSchema, leaderboardSchema,
  predictionResponseSchema, predictionWindowSchema, type BallEvent,
} from '@krikbuzz/shared';
import { Client } from 'pg';
import { WebSocket } from 'ws';
import { generateVAPIDKeys } from 'web-push';

const databaseUrl = new URL(process.env.REDIS_TEST_DATABASE_URL ?? 'postgresql://postgres:fixture@127.0.0.1:5432/krikbuzz_redis_ci');
const redisUrl = new URL(process.env.REDIS_TEST_URL ?? 'redis://127.0.0.1:6379');
const container = process.env.REDIS_TEST_CONTAINER_ID;
const simulatorIntervalMs = Number(process.env.SIMULATOR_INTERVAL_MS ?? '2300');
assert.equal(databaseUrl.hostname, '127.0.0.1');
assert.equal(databaseUrl.pathname, '/krikbuzz_redis_ci');
assert.equal(redisUrl.hostname, '127.0.0.1');
assert.match(container ?? '', /^[a-f0-9]{12,64}$/);
assert(Number.isInteger(simulatorIntervalMs) && simulatorIntervalMs > 100 && simulatorIntervalMs <= 3000);

const pg = new Client({ connectionString: databaseUrl.href, connectionTimeoutMillis: 5000 });
const secret = randomBytes(48).toString('base64');
const namespace = `ci-${randomUUID()}`;
const vapid = generateVAPIDKeys();
let acceptedPushes = 0;
const match = '/api/matches/demo';
const instances: { origin: string; clockId: string; process: ReturnType<typeof spawn>; logs: string[] }[] = [];
const sockets: WebSocket[] = [];
let redisStopped = false;

async function until(predicate: () => unknown | Promise<unknown>, label: string, timeoutMs = 20_000) {
  const deadline = performance.now() + timeoutMs;
  do {
    if (await predicate()) return;
    await delay(55);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

async function api(origin: string, path: string, body?: object, token?: string) {
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, body: await response.json() };
}

function docker(cmd: 'stop' | 'start') {
  execFileSync('docker', [cmd, container!], { stdio: 'ignore', timeout: 20_000 });
}

async function startInstance() {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  await new Promise<void>(resolve => reservation.close(() => resolve()));
  const origin = `http://127.0.0.1:${address.port}`;
  const child = spawn(process.execPath, [
    '--import', new URL('../fixtures/production-groq.ts', import.meta.url).href,
    '--import', new URL('../fixtures/production-push.ts', import.meta.url).href, 'apps/api/dist/server.js',
  ], {
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(address.port), JWT_SECRET: secret, DATABASE_URL: databaseUrl.href,
      REDIS_URL: redisUrl.href, REDIS_CHANNEL_NAMESPACE: namespace, SIMULATOR_ENABLED: 'true', SIMULATOR_INTERVAL_MS: String(simulatorIntervalMs),
      AI_WORKER_ENABLED: 'true', GROQ_API_KEY: 'production-smoke-fixture', AI_MODEL: 'openai/gpt-oss-20b',
      AI_REQUESTS_PER_DAY: '100', AI_REQUESTS_PER_MINUTE: '60', AI_CONCURRENCY: '4',
      AI_COMMENTARY_REQUESTS_PER_DAY: '40', AI_SUMMARY_REQUESTS_PER_DAY: '10',
      AI_ASK_REQUESTS_PER_DAY: '3', AI_MODERATION_REQUESTS_PER_DAY: '10',
      VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:push@example.test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const instance = { origin, clockId: '', process: child, logs: [] as string[] };
  instances.push(instance);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
    instance.logs.push(String(chunk));
    acceptedPushes += String(chunk).split('Wicket push transport fixture accepted one encrypted request.').length - 1;
    if (instance.logs.length > 30) instance.logs.shift();
  });
  await until(async () => {
    if (child.exitCode !== null) throw new Error('Backend exited at startup');
    return (await api(origin, '/api/realtime').catch(() => undefined))?.status === 200;
  }, 'Redis readiness');
  instance.clockId = (await api(origin, '/api/clock')).body.clockId;
  assert(instance.clockId);
  return instance;
}

interface Viewer {
  socket: WebSocket;
  seq: number;
  ready?: number;
  closed?: number;
  error?: unknown;
  balls: BallEvent[];
  events: Record<string, unknown>[];
}

async function watch(origin: string, since: number) {
  const socket = new WebSocket(origin.replace('http:', 'ws:') + `/ws?matchId=demo&since=${since}&ready=1`);
  sockets.push(socket);
  const viewer: Viewer = { socket, seq: since, balls: [], events: [] };
  socket.on('error', error => { viewer.error = error; });
  socket.on('close', code => { viewer.closed = code; });
  socket.on('message', raw => {
    try {
      const message = JSON.parse(raw.toString());
      if (message.type === 'ball') {
        const ball = ballEventSchema.parse(message);
        assert.equal(ball.seq, viewer.seq + 1);
        viewer.seq = ball.seq;
        viewer.balls.push(ball);
      } else if (message.type === 'ready') {
        assert.equal(message.seq, viewer.seq);
        viewer.ready = viewer.seq;
      } else viewer.events.push(message);
    } catch (error) {
      viewer.error = error;
    }
  });
  await until(() => {
    if (viewer.error) throw viewer.error;
    return viewer.ready !== undefined;
  }, 'WebSocket replay acknowledgement');
  return viewer;
}

function expectOne(viewer: Viewer, matches: (event: Record<string, unknown>) => unknown) {
  if (viewer.error) throw viewer.error;
  return viewer.events.filter(matches).length === 1;
}

async function latest() {
  const { rows: [row] } = await pg.query<{ latestSeq: number }>(`SELECT "latestSeq" FROM "Match" WHERE id = 'demo'`);
  return row!.latestSeq;
}

async function stopInstance(instance: typeof instances[number]) {
  if (instance.process.exitCode !== null || instance.process.signalCode !== null) return;
  const closed = once(instance.process, 'exit', { signal: AbortSignal.timeout(10_000) });
  instance.process.kill('SIGTERM');
  const [code] = await closed;
  assert.equal(code, 0);
}

async function benchmark(a: string, b: string) {
  const ws = (origin: string) => origin.replace('http:', 'ws:') + '/ws';
  const child = spawn(process.execPath, ['apps/api/test/load/websocket-load.ts', '--url', ws(a), '--peer-url', ws(b),
    '--clients', '50', '--balls', '20', '--reconnect', '10'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'close');
  console.log(output.trim());
  assert.equal(code, 0, 'two-backend benchmark');
  const result = JSON.parse(output);
  assert.equal(result.connected, 50);
  assert.equal(result.actualDeliveries, 1000);
  assert.equal(result.reconnectSuccessful, 10);
  assert(result.receiptPaths.some((path: { remote: number }) => path.remote > 0));
}

try {
  await pg.connect();
  assert.equal((await pg.query('SELECT id FROM "Match"')).rowCount, 0, 'use a fresh migrated test database');
  const [a, b] = await Promise.all([startInstance(), startInstance()]);
  assert.notEqual(a.process.pid, b.process.pid);
  assert.notEqual(a.clockId, b.clockId);
  const baseline = await latest();
  const [left, right] = await Promise.all([watch(a.origin, baseline), watch(b.origin, baseline)]);
  const signup = async (origin: string, name: string) => {
    const response = await api(origin, '/api/auth/signup', { email: `${name}@example.test`, password: 'Fixture passphrase 2026', name });
    assert.equal(response.status, 201);
    return authResponseSchema.parse(response.body);
  };
  const first = await signup(a.origin, 'Alice');
  const second = await signup(b.origin, 'Bob');
  const subscriptionKey = createECDH('prime256v1');
  subscriptionKey.generateKeys();
  const registered = await fetch(a.origin + match + '/notifications', {
    method: 'PUT', headers: { Authorization: `Bearer ${first.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: 'https://fcm.googleapis.com/fcm/send/krikbuzz-integration-fixture',
      keys: { p256dh: subscriptionKey.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }),
  });
  assert.equal(registered.status, 204);
  const window = predictionWindowSchema.parse((await api(a.origin, match + '/prediction-window')).body);
  assert(window.target);
  const pick = { ...window.target, cycleId: window.cycleId, bucket: '0-5' };
  const submitted = await api(a.origin, match + '/predictions', pick, first.token);
  assert.equal(submitted.status, 201);
  const prediction = predictionResponseSchema.parse(submitted.body).prediction;
  assert.equal((await api(b.origin, match + '/predictions', pick, first.token)).status, 409);

  const chat = async (origin: string, token: string, text: string) => {
    const response = await api(origin, match + '/chat', { text }, token);
    assert.equal(response.status, 201);
    return chatResponseSchema.parse(response.body).message;
  };
  const chatViewed = (viewer: Viewer, id: string) =>
    expectOne(viewer, event => event.type === 'chat' && (event.message as { id: string }).id === id);
  const firstChat = await chat(a.origin, first.token, 'Testing cross-instance cricket chat');
  const secondChat = await chat(b.origin, second.token, 'Watching from the other backend');
  await until(() => [left, right].every(viewer => chatViewed(viewer, firstChat.id) && chatViewed(viewer, secondChat.id)), 'chat in both directions');
  const asks = await Promise.all(Array.from({ length: 6 }, (_, index) => index % 2
    ? api(a.origin, match + '/ask', { question: 'What is the score?' }, first.token)
    : api(b.origin, match + '/ask', { question: 'What is the score?' }, second.token)));
  assert.deepEqual(asks.map(result => result.status).sort(), [200, 200, 200, 503, 503, 503]);

  await benchmark(a.origin, b.origin);
  const ranked = (viewer: Viewer) => expectOne(viewer, event => event.type === 'leaderboard'
    && leaderboardSchema.parse(event).leaderboard.some(row => row.userId === first.user.id && row.settledPredictions === 1));
  await until(() => [left, right].every(ranked), 'a single settled leaderboard from both backends');
  const scores = await pg.query<{ status: string; count: number }>(
    `SELECT status, count(*)::int AS count FROM "Prediction" WHERE "userId" = $1 AND id = $2 GROUP BY status`, [first.user.id, prediction.id]);
  assert.deepEqual(scores.rows, [{ status: 'SETTLED', count: 1 }]);
  const commentary = left.events.find(event => event.type === 'commentary');
  assert(commentary);
  assert(expectOne(right, event => event.type === 'commentary' && event.ballSeq === commentary.ballSeq));

  // Move only the isolated fixture innings near its final delivery so the real worker can publish a summary.
  await pg.query(`UPDATE "Innings" SET "legalBalls" = 119 WHERE id = (
    SELECT "inningsId" FROM "Ball" WHERE "matchId" = 'demo' ORDER BY seq DESC LIMIT 1
  ) AND NOT completed`);
  await until(() => {
    const summary = left.events.find(event => event.type === 'innings-summary');
    return summary && expectOne(right, event => event.type === 'innings-summary' && event.cycleId === summary.cycleId
      && event.innings === summary.innings);
  }, 'committed AI summary on both backends');
  console.log('Verified one settlement, prediction windows, leaderboard, bidirectional chat, commentary, summary, and the shared Ask ceiling.');
  assert([left, right].every(viewer => viewer.events.some(event => event.type === 'prediction-window')));

  docker('stop');
  redisStopped = true;
  await until(async () => {
    const statuses = await Promise.all([api(a.origin, '/api/realtime'), api(b.origin, '/api/realtime')]);
    return statuses.every(state => state.status === 503 && state.body.status === 'degraded');
  }, 'honest Redis outage status');
  const outageStart = await latest();
  const saved = await chat(a.origin, first.token, 'A committed chat message during the broker outage');
  await until(() => [left, right].every(viewer => viewer.seq >= outageStart + 3), 'ordered PostgreSQL catch-up during the outage');
  assert([left, right].some(viewer => viewer.balls.some(ball => ball.seq > outageStart && !ball.deliveryTiming)));
  assert(!chatViewed(right, saved.id));
  const replayFrom = Math.min(left.seq, right.seq) - 3;

  docker('start');
  redisStopped = false;
  await until(async () => {
    const statuses = await Promise.all([api(a.origin, '/api/realtime'), api(b.origin, '/api/realtime')]);
    return statuses.every(state => state.status === 200 && state.body.status === 'ready');
  }, 'Redis recovery status');
  await until(() => left.closed === 1012 && right.closed === 1012, 'snapshot refresh reconnect after Redis recovery');
  const [switched, other] = await Promise.all([watch(b.origin, replayFrom), watch(a.origin, replayFrom)]);
  assert(switched.balls.filter(ball => ball.seq <= switched.ready!).length >= 3);
  assert(other.balls.filter(ball => ball.seq <= other.ready!).length >= 3);
  const history = chatHistorySchema.parse((await api(b.origin, match + '/chat')).body);
  assert.equal(history.messages.filter(message => message.id === saved.id).length, 1);
  const recovered = await chat(b.origin, second.token, 'Realtime chat after the Redis restart');
  await until(() => [other, switched].every(viewer => chatViewed(viewer, recovered.id)), 'remote chat after Redis recovery');
  console.log('Verified broker stop and restart, both 503 status responses, ordered database fallback, cross-backend replay, snapshot recovery and resumed Redis fan-out.');

  const afterRestart = await latest();
  await until(() => switched.balls.some(ball => ball.seq > afterRestart && ball.deliveryTiming), 'live Redis ball after restart');
  const writer = switched.balls.find(ball => ball.seq > afterRestart && ball.deliveryTiming)!.deliveryTiming!.clockId;
  const failedOver = writer === a.clockId ? b : a;
  await stopInstance(writer === a.clockId ? a : b);
  const stoppedAt = await latest();
  await until(async () => await latest() >= stoppedAt + 2, 'automatic simulator failover');
  assert.equal((await api(failedOver.origin, '/api/realtime')).status, 200);
  await stopInstance(failedOver);
  const sequences = await pg.query<{ seq: number; interval: number | null }>(`
    SELECT seq, extract(epoch FROM ("createdAt" - lag("createdAt") OVER (ORDER BY seq)))::float8 * 1000 AS interval
    FROM "Ball" WHERE "matchId" = 'demo' ORDER BY seq
  `);
  sequences.rows.forEach((row, index) => assert.equal(row.seq, index + 1));
  const minimumInterval = Math.min(...sequences.rows.flatMap(row => row.interval === null ? [] : [row.interval]));
  assert(minimumInterval >= simulatorIntervalMs - 100, 'competing automatic simulators must not generate an extra ball within a scheduled turn');
  const quota = (await pg.query<{ featureRequests: { feature: string }[]; requests: Date[] }>(
    `SELECT "featureRequests", requests FROM "AiQuota" WHERE id = 'groq'`)).rows[0]!;
  const completed = (await pg.query<{ commentary: number; summaries: number; retried: number }>(`
    SELECT count(*) FILTER (WHERE "ballId" IS NOT NULL)::int AS commentary,
           count(*) FILTER (WHERE "inningsId" IS NOT NULL)::int AS summaries,
           count(*) FILTER (WHERE attempts <> 1)::int AS retried FROM "AiJob" WHERE status = 'COMPLETED'
  `)).rows[0]!;
  const count = (feature: string) => quota.featureRequests.filter(entry => entry.feature === feature).length;
  assert.equal(count('ask'), 3);
  assert.equal(count('moderation'), 4);
  assert.equal(count('commentary'), completed.commentary);
  assert.equal(count('summary'), completed.summaries);
  assert.equal(completed.retried, 0);
  assert.equal(quota.requests.length, quota.featureRequests.length);
  assert.equal(await latest(), sequences.rowCount);
  const expectedPushes = (await pg.query<{ count: number }>(`
    SELECT count(*)::int AS count FROM "Ball" ball JOIN "PushSubscription" subscription
      ON subscription."matchId" = ball."matchId" AND subscription."createdAt" <= ball."createdAt"
    WHERE ball."isWicket"
      AND NOT EXISTS (SELECT "ballId" FROM "WicketPush" WHERE "ballId" = ball.id)
      AND NOT EXISTS (SELECT "ballId" FROM "WicketPushDelivery" WHERE "ballId" = ball.id)
  `)).rows[0]!.count;
  assert.equal(acceptedPushes, expectedPushes);
  console.log(JSON.stringify({ pushWorkersEnabled: 2, acceptedEncryptedFixturePushes: acceptedPushes }));
  assert([left, right, switched, other].every(viewer => !viewer.error));
  console.log(JSON.stringify({ simulatorIntervalMs, persistedBalls: sequences.rowCount, minimumTransactionStartIntervalMs: minimumInterval,
    simulatorFailover: true, settledPredictions: 1, globalQuota: { asks: count('ask'), moderation: count('moderation'),
      commentary: completed.commentary, summaries: completed.summaries }, completedJobsRetried: completed.retried }, null, 2));
} catch (error) {
  for (const [index, instance] of instances.entries()) console.error(`Backend ${index + 1}:`, instance.logs.join('').trim());
  throw error;
} finally {
  if (redisStopped) docker('start');
  for (const socket of sockets) socket.terminate();
  await Promise.allSettled(instances.map(stopInstance));
  await pg.end();
}
