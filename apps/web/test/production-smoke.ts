import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import {
  ballEventSchema, chatHistorySchema, leaderboardSchema, matchAiSnapshotSchema,
  ownPredictionsSchema, predictionWindowSchema,
} from '@krikbuzz/shared';
import { createPrismaClient } from '../../api/src/lib/prisma.ts';
import { hashPassword } from '../../api/src/services/passwords.ts';
import { createMatchService } from '../../api/src/services/matches.ts';
import { generateFixtureVapid } from '../../api/test/fixtures/vapid-fixture.ts';
import { verifyOffline } from './offline-smoke.ts';
import { verifyVoice } from './voice-smoke.ts';
import { verifyPush } from './push-smoke.ts';

const dbUrl = process.env.PRODUCTION_SMOKE_DATABASE_URL;
function isLocalDatabase(value: string) {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname); }
  catch { return false; }
}
if (!dbUrl || !isLocalDatabase(dbUrl)) {
  throw new Error('Set PRODUCTION_SMOKE_DATABASE_URL to a fresh, migrated local test database.');
}
const db = createPrismaClient(dbUrl, 2);
const freePort = createServer().listen(0, '127.0.0.1');
await once(freePort, 'listening');
const port = (freePort.address() as { port: number }).port;
await new Promise<void>(resolve => freePort.close(() => resolve()));
const origin = `http://127.0.0.1:${port}`;
const secret = randomBytes(32).toString('hex');
const admin = { email: 'phase9-admin@example.test', password: 'fixture-steward-password' };
const details = { email: 'phase9-fan@example.test', password: 'fixture-viewer-password', name: 'Phase 9 Fan' };
const compiled = fileURLToPath(new URL('../../api/dist/server.js', import.meta.url));
const providerFixture = new URL('../../api/test/fixtures/production-groq.ts', import.meta.url).href;
const pushFixture = new URL('../../api/test/fixtures/production-push.ts', import.meta.url).href;
const vapid = generateFixtureVapid();

async function waitFor<T>(read: () => Promise<T>, isReady: (value: T) => boolean, description: string) {
  const until = Date.now() + 18_000;
  do {
    const value = await read();
    if (isReady(value)) return value;
    await delay(120);
  } while (Date.now() < until);
  throw new Error(`Timed out waiting for ${description}`);
}

async function call(path: string, options?: { body: object; token?: string }) {
  return fetch(origin + path, options ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(options.token && { Authorization: `Bearer ${options.token}` }) },
    body: JSON.stringify(options.body), signal: AbortSignal.timeout(8000),
  } : { signal: AbortSignal.timeout(8000) });
}

async function launch(withAi: boolean, withPush = false) {
  const child = spawn(process.execPath, [...(withAi ? ['--import', providerFixture] : []), '--import', pushFixture, compiled], {
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(port), DATABASE_URL: dbUrl, JWT_SECRET: secret,
      DATABASE_POOL_MAX: '6', TRUST_PROXY_HOPS: '0', GROQ_API_KEY: withAi ? 'production-smoke-fixture' : '',
      AI_CONCURRENCY: '2', AI_WORKER_ENABLED: 'true', AI_MODEL: 'openai/gpt-oss-20b', AI_MODERATION_MODEL: '',
      AI_REQUESTS_PER_DAY: '100', AI_REQUESTS_PER_MINUTE: '10', SIMULATOR_ENABLED: 'true', SIMULATOR_INTERVAL_MS: '2300',
      VAPID_PUBLIC_KEY: withPush ? vapid.publicKey : '', VAPID_PRIVATE_KEY: withPush ? vapid.privateKey : '',
      VAPID_SUBJECT: withPush ? 'mailto:push@example.test' : '',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  // Server logs deliberately contain no environment values or credential-bearing URLs.
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  try {
    await waitFor(() => call('/api/health').catch(() => undefined), response => response?.ok === true, 'compiled API');
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}

let stop: (() => Promise<void>) | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const matchPath = '/api/matches/demo';
const chatMessage = 'What an over from the bowlers!';
try {
  assert.equal(await db.match.count(), 0, 'Use a dedicated empty smoke database');
  assert.equal(await db.user.count(), 0, 'Use a dedicated empty smoke database');
  await db.user.create({ data: { email: admin.email, name: 'Fixture steward', role: 'admin', passwordHash: await hashPassword(admin.password) } });
  stop = await launch(true);
  assert.equal(await (await call('/api/health')).text(), '{"status":"ok"}');
  const { matches } = await (await call('/api/matches')).json();
  assert.equal(matches[0].id, 'demo');
  assert.equal((await call('/api/unknown')).status, 404);
  assert.equal((await call('/ws')).status, 426);

  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const subscriptions: string[] = [];
  page.on('websocket', socket => {
    const url = new URL(socket.url());
    if (url.pathname === '/ws') subscriptions.push(url.searchParams.get('since') ?? '');
  });
  const bundle = page.waitForResponse(response => /\/assets\/index-[\w-]+\.js$/.test(response.url()));
  await page.goto(origin + '/match-centre');
  const script = await bundle;
  assert.equal(script.status(), 200);
  assert.match(script.headers()['cache-control'] ?? '', /immutable/);
  await expect(page.getByRole('heading', { name: 'Match centre' })).toBeVisible();
  await expect(page.locator('.connection')).toHaveText('Live');
  await page.reload();
  await expect(page.locator('.connection')).toHaveText('Live');
  const initial = await (await call(matchPath + '/balls?limit=20')).json();
  assert.ok(initial.balls.length > 0);
  initial.balls.map((entry: unknown) => ballEventSchema.parse(entry));
  await expect(page.locator('.timeline .inline-score').first()).toBeVisible();

  const signedUp = await call('/api/auth/signup', { body: details });
  assert.equal(signedUp.status, 201);
  const session = await signedUp.json();
  assert.equal(session.user.role, 'fan');
  const login = await call('/api/auth/login', { body: { email: details.email, password: details.password } });
  assert.equal(login.status, 200);
  const token = (await login.json()).token as string;
  const noPush = await fetch(origin + matchPath + '/notifications', { headers: { Authorization: `Bearer ${token}` } });
  assert.deepEqual(await noPush.json(), { available: false });
  assert.equal((await call(matchPath + '/simulate', { body: {}, token })).status, 403);
  const adminLogin = await call('/api/auth/login', { body: admin });
  assert.equal(adminLogin.status, 200);
  const adminToken = (await adminLogin.json()).token as string;

  assert.equal((await call(matchPath + '/chat', { body: { text: chatMessage }, token })).status, 201);
  assert.equal((await call(matchPath + '/chat', { body: { text: 'Fixture blocked message' }, token })).status, 422);
  const outage = await call(matchPath + '/chat', { body: { text: 'Fixture provider offline' }, token });
  assert.equal(outage.status, 503);
  assert.ok(!(await outage.text()).includes('Fixture-only provider detail'));
  const ask = await call(matchPath + '/ask', { body: { question: 'What is the score?' }, token });
  assert.equal(ask.status, 200);
  assert.match((await ask.json()).answer, /Cycle \d+, through ball #\d+/);
  await waitFor(async () => matchAiSnapshotSchema.parse(await (await call(matchPath + '/ai')).json()),
    snapshot => snapshot.commentary.some(item => item.result), 'persisted AI commentary');

  const pickResponse = await waitFor(async () => {
    const window = predictionWindowSchema.parse(await (await call(matchPath + '/prediction-window')).json());
    return window.target && await call(matchPath + '/predictions', {
      body: { ...window.target, cycleId: window.cycleId, bucket: '6-10' }, token,
    });
  }, response => response?.status === 201, 'eligible over submission');
  assert.equal(pickResponse?.status, 201);
  for (let ball = 0; ball < 16; ball++) {
    assert.equal((await call(matchPath + '/simulate', { body: {}, token: adminToken })).status, 201);
    const privatePicks = await fetch(origin + matchPath + '/predictions/me', { headers: { Authorization: `Bearer ${token}` } });
    if (ownPredictionsSchema.parse(await privatePicks.json()).predictions.some(pick => pick.status === 'SETTLED')) break;
  }
  const ladder = leaderboardSchema.parse(await (await call(matchPath + '/leaderboard')).json());
  assert.ok(ladder.leaderboard.some(row => row.userId === session.user.id && row.settledPredictions === 1));

  const connectionCount = subscriptions.length;
  await verifyVoice(browser, origin, { email: details.email, password: details.password });
  await stop();
  stop = undefined;
  await expect(page.locator('.connection')).toHaveText(/Reconnecting|Offline/);
  const before = await db.match.findUniqueOrThrow({ where: { id: 'demo' } });
  stop = await launch(false, true);
  await expect(page.locator('.connection')).toHaveText('Live', { timeout: 15_000 });
  assert.ok(subscriptions.length > connectionCount);
  const after = await (await call(`${matchPath}/balls?since=${before.latestSeq}`)).json();
  assert.equal(after.balls[0].seq, before.latestSeq + 1);
  const history = chatHistorySchema.parse(await (await call(matchPath + '/chat')).json());
  assert.deepEqual(history.messages.map(message => message.text), [chatMessage]);
  const ai = matchAiSnapshotSchema.parse(await (await call(matchPath + '/ai')).json());
  assert.equal(ai.backgroundAvailable, false);
  await expect(page.getByText('AI temporarily unavailable').first()).toBeVisible();
  assert.equal((await call(matchPath + '/ask', { body: { question: 'What is the current run rate?' }, token })).status, 503);
  await verifyOffline(browser, origin, { email: details.email, password: details.password }, async () => {
    const cycleNumber = async () => (await (await call('/api/matches')).json()).matches[0].cycle.number as number;
    const cycle = await cycleNumber();
    for (let attempt = 0; attempt < 20 && await cycleNumber() === cycle; attempt++) {
      await db.innings.updateMany({ where: { completed: false, cycle: { matchId: 'demo' } }, data: { legalBalls: 119 } });
      assert.equal((await call(matchPath + '/simulate', { body: {}, token: adminToken })).status, 201);
    }
    assert(await cycleNumber() > cycle, 'The isolated simulator advanced through a match cycle while the browser was offline');
    for (let caughtUp = 0; caughtUp < 65; caughtUp++) {
      assert.equal((await call(matchPath + '/simulate', { body: {}, token: adminToken })).status, 201);
    }
  });
  await verifyPush(browser, origin, { email: details.email, password: details.password }, token, vapid.publicKey, async () => {
    const wickets = createMatchService(db, freeHit => freeHit ? { kind: 'legal', runs: 0 } : { kind: 'wicket' }, undefined, true);
    if (!(await wickets.simulate('demo')).isWicket) assert((await wickets.simulate('demo')).isWicket);
  });
  console.log('Compiled production smoke passed (Express, Edge/Chromium, PostgreSQL, WebSocket restart and fixture Groq).');
} finally {
  await Promise.all([browser?.close(), stop?.()]);
  await db.$disconnect();
}
