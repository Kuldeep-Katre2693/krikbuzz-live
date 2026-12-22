import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  ballEventSchema, leaderboardSchema, predictionBuckets, predictionEventSchema, predictionWindowSchema,
  type Leaderboard, type MatchSummary,
} from '@krikbuzz/shared';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.ts';
import { defaultSimulatorIntervalMs } from '../../src/config/env.ts';
import { createPrismaClient } from '../../src/lib/prisma.ts';
import { attachBallHub } from '../../src/realtime/hub.ts';
import { createAuthService } from '../../src/services/auth.ts';
import { bootstrapDemo } from '../../src/services/demo.ts';
import { createMatchService } from '../../src/services/matches.ts';
import { hashPassword } from '../../src/services/passwords.ts';
import { startSimulator } from '../../src/services/simulator.ts';
import { prismaUsers } from '../../src/services/users.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'ws://127.0.0.1:3000/ws' },
    match: { type: 'string', default: 'demo' },
    clients: { type: 'string', default: '50' },
    balls: { type: 'string', default: '20' },
    reconnect: { type: 'string', default: '10' },
    'connect-timeout': { type: 'string', default: '8000' },
    'latency-threshold': { type: 'string', default: '1000' },
    'prediction-fans': { type: 'string', default: '0' },
    embedded: { type: 'boolean' },
  },
});

function integer(name: 'clients' | 'balls' | 'reconnect' | 'connect-timeout' | 'latency-threshold' | 'prediction-fans', min: number) {
  const value = Number(values[name]);
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid --${name}`);
  return value;
}

const clientCount = integer('clients', 2);
const liveBallCount = integer('balls', 8);
const reconnectCount = integer('reconnect', 0);
const connectTimeout = integer('connect-timeout', 1);
const threshold = integer('latency-threshold', 1);
const predictionFanCount = integer('prediction-fans', 0);
if (reconnectCount >= clientCount) throw new Error('Keep at least one client connected for the whole test');
if (predictionFanCount > 0 && (!values.embedded || liveBallCount < 12 || values.match !== 'demo')) {
  throw new Error('--prediction-fans requires --embedded, demo and at least 12 balls');
}

interface Receipt {
  at: number;
  latency: number;
  generation: number;
}

interface Fan {
  socket?: WebSocket;
  cursor: number;
  receipts: Map<number, Receipt>;
  generation: number;
  replayThrough: number;
  disconnectedAtSeq: number;
  reconnectStart: number;
  duplicate: number[];
  disorder: number[];
  failure?: string;
  leaderboard?: Leaderboard;
}

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) => sorted.length
    ? Math.round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]! * 100) / 100 : null;
  return { min: quantile(0), median: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: quantile(1) };
}

interface PredictionFan {
  userId: string;
  name: string;
  token: string;
}

async function startEmbedded(published: Map<number, number>, settlementTimes: Map<number, number>) {
  const url = process.env.WS_LOAD_DATABASE_URL;
  if (!url) throw new Error('Set WS_LOAD_DATABASE_URL to a migrated disposable PostgreSQL database');
  const prisma = createPrismaClient(url);
  const auth = createAuthService(prismaUsers(prisma), randomBytes(32).toString('base64'));
  let predictionFans: PredictionFan[] = [];
  try {
    await bootstrapDemo(prisma);
    if (predictionFanCount > 0) {
      const match = await prisma.match.findUniqueOrThrow({ where: { id: 'demo' } });
      if (match.latestSeq !== 0 || await prisma.prediction.count() > 0) {
        throw new Error('Use a fresh migrated disposable schema for --prediction-fans');
      }
      const password = 'benchmark-fan-password';
      const passwordHash = await hashPassword(password);
      const users = Array.from({ length: predictionFanCount }, (_, index) => ({
        id: `load-fan-${String(index).padStart(4, '0')}`, email: `load-fan-${index}@example.test`,
        name: `Load Fan ${index + 1}`, passwordHash,
      }));
      await prisma.user.createMany({ data: users });
      predictionFans = await Promise.all(users.map(async ({ id, name, email }) => {
        const { token } = await auth.login({ email, password });
        return { userId: id, name, token };
      }));
    }
  } catch (error) {
    await prisma.$disconnect();
    throw error;
  }
  const matches = createMatchService(prisma, predictionFanCount > 0 ? () => ({ kind: 'legal', runs: 1 }) : undefined, (ball, updates) => {
    published.set(ball.seq, performance.now());
    if (updates.settlementMs !== undefined) settlementTimes.set(ball.seq, updates.settlementMs);
    hub.publish(ball);
    hub.publishPredictions(ball.matchId, updates);
  });
  const server = createServer(createApp(auth, matches));
  const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
  const simulator = startSimulator(matches, defaultSimulatorIntervalMs);
  await simulator.ready;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local server address');
  return {
    url: new URL(`ws://127.0.0.1:${address.port}/ws`),
    predictionFans,
    async stop() {
      const closed = new Promise<void>(resolve => { server.close(() => resolve()); });
      await Promise.all([closed, hub.close(), simulator.stop()]);
      await prisma.$disconnect();
    },
  };
}

async function submitFanPredictions(apiUrl: URL, fans: PredictionFan[]) {
  const get = (path: string) => fetch(new URL(`/api/matches/demo/${path}`, apiUrl), { signal: AbortSignal.timeout(30_000) });
  const response = await get('prediction-window');
  const window = predictionWindowSchema.parse(await response.json());
  if (window.target?.innings !== 1 || window.target.over !== 2) throw new Error('Expected the second over to be open');
  const started = performance.now();
  const attempts = await Promise.all(fans.map(async ({ token }, index) => {
    const submit = () => fetch(new URL('/api/matches/demo/predictions', apiUrl), {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...window.target, cycleId: window.cycleId, bucket: predictionBuckets[index % 3] }),
      signal: AbortSignal.timeout(30_000),
    });
    const initial = await submit();
    await initial.arrayBuffer();
    const duplicate = await submit();
    const rejection = await duplicate.json() as { error?: string };
    return { accepted: initial.status === 201, rejectedDuplicate: duplicate.status === 409
      && rejection.error === 'Prediction already submitted' };
  }));
  const accepted = attempts.filter(attempt => attempt.accepted).length;
  const rejectedDuplicates = attempts.filter(attempt => attempt.rejectedDuplicate).length;
  return { accepted, rejectedDuplicates, submissionMs: Math.round((performance.now() - started) * 100) / 100 };
}

async function benchmark(
  url: URL, publicationTimes: Map<number, number> | null, predictionFans: PredictionFan[], settlementTimes: Map<number, number>,
) {
  url.searchParams.set('matchId', values.match);
  const matchesUrl = new URL('/api/matches', url);
  matchesUrl.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  async function latestSeq() {
    const response = await fetch(matchesUrl, { signal: AbortSignal.timeout(connectTimeout) });
    if (!response.ok) throw new Error(`GET matches returned ${response.status}`);
    const data = await response.json() as { matches: MatchSummary[] };
    const match = data.matches.find(entry => entry.id === values.match);
    if (!match) throw new Error('Match was not found');
    return match.latestSeq;
  }

  const initial = await latestSeq();
  const fans: Fan[] = Array.from({ length: clientCount }, () => ({
    cursor: initial, receipts: new Map(), generation: 0, replayThrough: initial,
    disconnectedAtSeq: initial, reconnectStart: 0, duplicate: [], disorder: [],
  }));

  async function connect(fan: Fan) {
    const target = new URL(url);
    target.searchParams.set('since', String(fan.cursor));
    const socket = new WebSocket(target, { handshakeTimeout: connectTimeout });
    fan.socket = socket;
    socket.on('message', raw => {
      const at = performance.now();
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'leaderboard' || message.type === 'prediction-window') {
          const event = predictionEventSchema.parse(message);
          if (event.matchId !== values.match) throw new Error('Unexpected match');
          if (event.type === 'leaderboard') fan.leaderboard = event;
          return;
        }
        const ball = ballEventSchema.parse(message);
        if (ball.matchId !== values.match) throw new Error('Unexpected match');
        if (fan.receipts.has(ball.seq)) {
          fan.duplicate.push(ball.seq);
          return;
        }
        if (ball.seq !== fan.cursor + 1) fan.disorder.push(ball.seq);
        fan.cursor = Math.max(fan.cursor, ball.seq);
        const start = publicationTimes?.get(ball.seq);
        const latency = publicationTimes ? (start === undefined ? NaN : at - start) : Date.now() - Date.parse(ball.createdAt);
        fan.receipts.set(ball.seq, { at, latency, generation: fan.generation });
      } catch {
        fan.failure = 'Invalid ball message';
        socket.terminate();
      }
    });
    socket.on('error', () => { fan.failure = 'WebSocket transport error'; });
    await once(socket, 'open', { signal: AbortSignal.timeout(connectTimeout) });
    socket.once('close', () => {
      if (fan.socket === socket) fan.failure ??= 'Unexpected disconnect';
    });
  }

  async function until(check: () => boolean, ms: number) {
    const deadline = performance.now() + ms;
    while (!check() && performance.now() < deadline && !fans.some(fan => fan.failure)) await wait(25);
    return check();
  }

  const returning = fans.slice(0, reconnectCount);
  const stable = fans.slice(reconnectCount);
  let connected = 0;
  let first = initial + 1;
  let end = initial + liveBallCount;
  let windowObserved = false;
  let failure: string | undefined;
  let predictionResults: object | undefined;
  try {
    await Promise.all(fans.map(async fan => { await connect(fan); connected++; }));
    first = await latestSeq() + 1;
    end = first + liveBallCount - 1;
    const submissions = predictionFans.length > 0
      ? submitFanPredictions(matchesUrl, predictionFans).catch(() => null) : null;
    if (returning.length > 0) {
      const cut = first + Math.floor(liveBallCount / 4);
      if (!await until(() => stable.every(fan => fan.cursor >= cut), 30_000)) throw new Error('Feed stalled before reconnect');
      await Promise.all(returning.map(async fan => {
        const socket = fan.socket!;
        fan.socket = undefined;
        const closed = once(socket, 'close');
        socket.terminate();
        await closed;
        fan.disconnectedAtSeq = fan.cursor;
      }));
      const missed = Math.max(...returning.map(fan => fan.disconnectedAtSeq)) + 3;
      if (!await until(() => stable.every(fan => fan.cursor >= missed), 30_000)) throw new Error('Feed stalled while clients were away');
      const through = await latestSeq();
      await Promise.all(returning.map(async fan => {
        fan.generation++;
        fan.replayThrough = through;
        fan.reconnectStart = performance.now();
        await connect(fan);
      }));
    }
    windowObserved = await until(() => fans.every(fan => fan.cursor >= end), liveBallCount * 4000 + 15_000);
    if (submissions) {
      const result = await submissions;
      if (!result) throw new Error('Prediction workload failed to submit');
      const snapshot = leaderboardSchema.parse(await (await fetch(new URL('/api/matches/demo/leaderboard', matchesUrl),
        { signal: AbortSignal.timeout(connectTimeout) })).json());
      const expected = predictionFans.map(({ userId, name }, index) => ({
        userId, name, totalPoints: index % 3 === 1 ? 10 : 3,
        settledPredictions: 1, exactPredictions: Number(index % 3 === 1),
      })).sort((a, b) => b.totalPoints - a.totalPoints || a.userId.localeCompare(b.userId))
        .map((row, index) => ({ ...row, rank: index + 1 }));
      const correct = JSON.stringify(snapshot.leaderboard) === JSON.stringify(leaderboardSchema.parse({
        ...snapshot, leaderboard: expected,
      }).leaderboard);
      const realtimeRecipients = fans.filter(fan => JSON.stringify(leaderboardSchema.safeParse(fan.leaderboard)
        .data?.leaderboard) === JSON.stringify(snapshot.leaderboard)).length;
      const elapsed = settlementTimes.get(12);
      const settlementMs = elapsed === undefined ? null : Math.round(elapsed * 100) / 100;
      predictionResults = { ...result, settlementMs, leaderboardCorrect: correct, realtimeRecipients };
      if (result.accepted !== predictionFans.length || result.rejectedDuplicates !== predictionFans.length
        || !correct || settlementMs === null || realtimeRecipients < stable.length) {
        throw new Error('Prediction workload assertions failed');
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Unexpected benchmark failure';
  } finally {
    for (const fan of fans) {
      const socket = fan.socket;
      fan.socket = undefined;
      socket?.terminate();
    }
  }

  const latencies: number[] = [];
  const spread: number[] = [];
  let missing = 0;
  let replayMissing = 0;
  let replayExpected = 0;
  let expectedLive = 0;
  let actualLive = 0;
  for (let seq = first; seq <= end; seq++) {
    const arrivals: number[] = [];
    for (const fan of fans) {
      const receipt = fan.receipts.get(seq);
      if (!receipt) missing++;
      const replayed = seq > fan.disconnectedAtSeq && seq <= fan.replayThrough;
      if (replayed) continue;
      expectedLive++;
      if (!receipt) continue;
      actualLive++;
      arrivals.push(receipt.at);
      latencies.push(receipt.latency);
    }
    if (arrivals.length > 0) spread.push(Math.max(...arrivals) - Math.min(...arrivals));
  }
  const replayTimes: number[] = [];
  for (const fan of returning) {
    for (let seq = fan.disconnectedAtSeq + 1; seq <= fan.replayThrough; seq++) {
      replayExpected++;
      if (fan.receipts.get(seq)?.generation !== 1) replayMissing++;
    }
    const lastReplay = fan.receipts.get(fan.replayThrough);
    if (lastReplay?.generation === 1) replayTimes.push(lastReplay.at - fan.reconnectStart);
  }
  const successful = returning.filter(fan => !fan.failure && fan.duplicate.length === 0 && fan.disorder.length === 0
    && fan.replayThrough - fan.disconnectedAtSeq >= 3
    && Array.from({ length: fan.replayThrough - fan.disconnectedAtSeq }, (_, index) => fan.disconnectedAtSeq + index + 1)
      .every(seq => fan.receipts.get(seq)?.generation === 1)).length;
  const duplicates = fans.reduce((total, fan) => total + fan.duplicate.filter(seq => seq <= end).length, 0);
  const outOfOrder = fans.reduce((total, fan) => total + fan.disorder.filter(seq => seq <= end).length, 0);
  const invalidLatencies = latencies.filter(ms => !Number.isFinite(ms) || ms < 0).length;
  const slow = latencies.filter(ms => ms > threshold).length;
  const simulatorIntervals = [];
  if (publicationTimes) {
    for (let seq = first + 1; seq <= end; seq++) {
      const previous = publicationTimes.get(seq - 1);
      const current = publicationTimes.get(seq);
      if (previous !== undefined && current !== undefined) simulatorIntervals.push(current - previous);
    }
  }
  console.log(JSON.stringify({
    connected, observedLiveBalls: spread.length, expectedDeliveries: clientCount * liveBallCount,
    actualDeliveries: clientCount * liveBallCount - missing, missing, duplicates, outOfOrder,
    expectedLive, actualLive, missingLive: expectedLive - actualLive, liveLatencySamples: latencies.length,
    latencyReference: publicationTimes ? 'monotonic time from post-commit publication to receipt'
      : 'database transaction-start wall time to receipt, an upper bound with synchronized clocks',
    deliveryMs: summary(latencies.filter(Number.isFinite)), invalidLatencies, overThreshold: slow,
    fanoutSpreadMs: summary(spread), reconnectReplayMs: summary(replayTimes),
    replayExpected, replayReceived: replayExpected - replayMissing, reconnectSuccessful: successful,
    reconnectAttempted: reconnectCount, reconnectSuccessRate: reconnectCount ? successful / reconnectCount : null,
    simulatorIntervalsMs: summary(simulatorIntervals),
    simulatorIntervalSamplesMs: simulatorIntervals.map(ms => Math.round(ms * 100) / 100),
    intervalsOver3000Ms: simulatorIntervals.filter(ms => ms > 3000).length,
    predictionResults, failure,
  }, null, 2));
  if (failure || !windowObserved || connected !== clientCount || missing || replayMissing || duplicates || outOfOrder
    || invalidLatencies || slow || successful !== reconnectCount || fans.some(fan => fan.failure)) {
    throw new Error('WebSocket load assertions failed');
  }
}

const publications = new Map<number, number>();
const settlementTimes = new Map<number, number>();
const embedded = values.embedded ? await startEmbedded(publications, settlementTimes) : undefined;
try {
  await benchmark(embedded?.url ?? new URL(values.url), embedded ? publications : null, embedded?.predictionFans ?? [], settlementTimes);
} finally {
  await embedded?.stop();
}
