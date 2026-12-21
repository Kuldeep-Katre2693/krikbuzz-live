import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { ballEventSchema, type MatchSummary } from '@krikbuzz/shared';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.ts';
import { createPrismaClient } from '../../src/lib/prisma.ts';
import { attachBallHub } from '../../src/realtime/hub.ts';
import { createAuthService } from '../../src/services/auth.ts';
import { bootstrapDemo } from '../../src/services/demo.ts';
import { createMatchService } from '../../src/services/matches.ts';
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
    embedded: { type: 'boolean' },
  },
});

function integer(name: 'clients' | 'balls' | 'reconnect' | 'connect-timeout' | 'latency-threshold', min: number) {
  const value = Number(values[name]);
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid --${name}`);
  return value;
}

const clientCount = integer('clients', 2);
const liveBallCount = integer('balls', 8);
const reconnectCount = integer('reconnect', 0);
const connectTimeout = integer('connect-timeout', 1);
const threshold = integer('latency-threshold', 1);
if (reconnectCount >= clientCount) throw new Error('Keep at least one client connected for the whole test');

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
}

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) => sorted.length
    ? Math.round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]! * 100) / 100 : null;
  return { min: quantile(0), median: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: quantile(1) };
}

async function startEmbedded(published: Map<number, number>) {
  const url = process.env.WS_LOAD_DATABASE_URL;
  if (!url) throw new Error('Set WS_LOAD_DATABASE_URL to a migrated disposable PostgreSQL database');
  const prisma = createPrismaClient(url);
  try {
    await bootstrapDemo(prisma);
  } catch (error) {
    await prisma.$disconnect();
    throw error;
  }
  const matches = createMatchService(prisma, undefined, ball => {
    published.set(ball.seq, performance.now());
    hub.publish(ball);
  });
  const server = createServer(createApp(createAuthService(prismaUsers(prisma), randomBytes(32).toString('base64')), matches));
  const hub = attachBallHub(server, matches);
  const simulator = startSimulator(matches, 2500);
  await simulator.ready;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local server address');
  return {
    url: new URL(`ws://127.0.0.1:${address.port}/ws`),
    async stop() {
      const closed = new Promise<void>(resolve => { server.close(() => resolve()); });
      await Promise.all([closed, hub.close(), simulator.stop()]);
      await prisma.$disconnect();
    },
  };
}

async function benchmark(url: URL, publicationTimes: Map<number, number> | null) {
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
        const ball = ballEventSchema.parse(JSON.parse(raw.toString()));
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
  try {
    await Promise.all(fans.map(async fan => { await connect(fan); connected++; }));
    first = await latestSeq() + 1;
    end = first + liveBallCount - 1;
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
    failure,
  }, null, 2));
  if (!windowObserved || connected !== clientCount || missing || replayMissing || duplicates || outOfOrder
    || invalidLatencies || slow || successful !== reconnectCount || fans.some(fan => fan.failure)) {
    throw new Error('WebSocket load assertions failed');
  }
}

const publications = new Map<number, number>();
const embedded = values.embedded ? await startEmbedded(publications) : undefined;
try {
  await benchmark(embedded?.url ?? new URL(values.url), embedded ? publications : null);
} finally {
  await embedded?.stop();
}
