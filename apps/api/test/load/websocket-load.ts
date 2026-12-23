import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  askAnswerSchema, ballEventSchema, chatEventSchema, chatHistorySchema, chatResponseSchema, matchAiEventSchema,
  leaderboardSchema, predictionBuckets, predictionEventSchema, predictionWindowSchema,
  type BallEvent, type Leaderboard, type MatchSummary,
} from '@krikbuzz/shared';
import { WebSocket } from 'ws';
import { createAiBudget } from '../../src/ai/budget.ts';
import { createMatchAi } from '../../src/ai/grounding.ts';
import { createAiWorker, startAiWorker } from '../../src/ai/jobs.ts';
import { createModerator } from '../../src/ai/moderation.ts';
import { createApp } from '../../src/app.ts';
import { defaultSimulatorIntervalMs } from '../../src/config/env.ts';
import { createPrismaClient } from '../../src/lib/prisma.ts';
import { clockTime, serverClockId } from '../../src/lib/server-clock.ts';
import { attachBallHub } from '../../src/realtime/hub.ts';
import { createMatchAiRouter } from '../../src/routes/match-ai.ts';
import { createAuthService } from '../../src/services/auth.ts';
import { createChatService } from '../../src/services/chat.ts';
import { bootstrapDemo } from '../../src/services/demo.ts';
import { createMatchService, type MatchCommitUpdates } from '../../src/services/matches.ts';
import { hashPassword } from '../../src/services/passwords.ts';
import { startSimulator } from '../../src/services/simulator.ts';
import { prismaUsers } from '../../src/services/users.ts';
import { fixtureAiProvider } from '../fixtures/match-ai.ts';
import { crossClockInterval, deliveryLatency, latencyVerdict, observedIntervals, sampleClock, synchronizeClock,
  type ClockSample, type ObservedDelivery } from './clock.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'ws://127.0.0.1:3000/ws' },
    'peer-url': { type: 'string' },
    match: { type: 'string', default: 'demo' },
    clients: { type: 'string', default: '50' },
    balls: { type: 'string', default: '20' },
    reconnect: { type: 'string', default: '10' },
    'connect-timeout': { type: 'string', default: '8000' },
    'latency-threshold': { type: 'string', default: '1000' },
    'prediction-fans': { type: 'string', default: '0' },
    'chat-fans': { type: 'string', default: '0' },
    'ai-workload': { type: 'boolean' },
    embedded: { type: 'boolean' },
  },
});

function integer(name: 'clients' | 'balls' | 'reconnect' | 'connect-timeout' | 'latency-threshold' | 'prediction-fans' | 'chat-fans', min: number) {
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
const chatFanCount = integer('chat-fans', 0);
const moderationDelayMs = 2500;
const askFanCount = values['ai-workload'] ? 3 : 0;
if (reconnectCount >= clientCount) throw new Error('Keep at least one client connected for the whole test');
if (predictionFanCount > 0 && (!values.embedded || liveBallCount < 12 || values.match !== 'demo')) {
  throw new Error('--prediction-fans requires --embedded, demo and at least 12 balls');
}
if (chatFanCount > 0 && (!values.embedded || values.match !== 'demo' || chatFanCount > 20)) {
  throw new Error('--chat-fans requires --embedded and demo, and allows at most 20 fans');
}
if (askFanCount && (!values.embedded || values.match !== 'demo')) throw new Error('--ai-workload requires embedded demo');
if (values.embedded && values['peer-url']) throw new Error('--peer-url requires two external servers');

interface Receipt {
  at: number;
  delivery: ObservedDelivery;
  generation: number;
  backend: number;
}

interface Fan {
  socket?: WebSocket;
  backend: number;
  cursor: number;
  receipts: Map<number, Receipt>;
  generation: number;
  replayThrough: number;
  disconnectedAtSeq: number;
  reconnectStart: number;
  readyAt?: number;
  duplicate: number[];
  disorder: number[];
  failure?: string;
  leaderboard?: Leaderboard;
  chatIds: Set<string>;
  chatDuplicates: number;
  commentarySeqs: Set<number>;
}

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p: number) => sorted.length
    ? Math.round(sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]! * 100) / 100 : null;
  return { min: quantile(0), median: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: quantile(1) };
}

interface WorkloadFan {
  userId: string;
  name: string;
  token: string;
}

interface ModerationTiming {
  started: number;
  ended: number;
}

interface DeliveryTiming {
  transactionMs?: number;
  transactionStartMs?: number;
  allocationMs?: number;
}
const transactionTiming = new Map<number, DeliveryTiming>();
const commentaryTiming = new Map<number, number>();
const schedulerDelay: number[] = [];

async function startEmbedded(
  published: Map<number, number>, settlementTimes: Map<number, number>, moderation: ModerationTiming[],
) {
  const url = process.env.WS_LOAD_DATABASE_URL;
  if (!url) throw new Error('Set WS_LOAD_DATABASE_URL to a migrated disposable PostgreSQL database');
  const prisma = createPrismaClient(url);
  const auth = createAuthService(prismaUsers(prisma), randomBytes(32).toString('base64'));
  let workloadFans: WorkloadFan[] = [];
  const workloadFanCount = Math.max(predictionFanCount, chatFanCount + askFanCount);
  try {
    await bootstrapDemo(prisma);
    if (workloadFanCount > 0) {
      const match = await prisma.match.findUniqueOrThrow({ where: { id: 'demo' } });
      if (match.latestSeq !== 0 || await prisma.prediction.count() > 0) {
        throw new Error('Use a fresh migrated disposable schema for the fan workloads');
      }
      const password = 'benchmark-fan-password';
      const passwordHash = await hashPassword(password);
      const users = Array.from({ length: workloadFanCount }, (_, index) => ({
        id: `load-fan-${String(index).padStart(4, '0')}`, email: `load-fan-${index}@example.test`,
        name: `Load Fan ${index + 1}`, passwordHash,
      }));
      await prisma.user.createMany({ data: users });
      workloadFans = await Promise.all(users.map(async ({ id, name, email }) => {
        const { token } = await auth.login({ email, password });
        return { userId: id, name, token };
      }));
    }
  } catch (error) {
    await prisma.$disconnect();
    throw error;
  }
  function publishBall(ball: BallEvent, updates: MatchCommitUpdates) {
    published.set(ball.seq, performance.now());
    transactionTiming.set(ball.seq, {
      transactionMs: updates.transactionMs, transactionStartMs: updates.transactionStartMs, allocationMs: updates.allocationMs,
    });
    if (updates.settlementMs !== undefined) settlementTimes.set(ball.seq, updates.settlementMs);
    hub.publish(ball, updates.committedAt);
    hub.publishPredictions(ball.matchId, updates);
  }
  const matches = createMatchService(prisma, undefined, publishBall);
  const simulatorDb = createPrismaClient(url, 1);
  const automaticMatches = createMatchService(simulatorDb,
    predictionFanCount > 0 ? () => ({ kind: 'legal', runs: 1 }) : undefined, publishBall);
  const budget = createAiBudget({ minute: 300, day: 1000, concurrency: 32 });
  const provider = budget.wrap({
    async completeJson(request) {
      if (request.schemaName === 'chat_moderation') {
        const started = performance.now();
        await wait(moderationDelayMs);
        moderation.push({ started, ended: performance.now() });
      } else {
        await wait(request.priority === 'background' ? 1200 : 750);
      }
      return fixtureAiProvider.completeJson(request);
    },
  });
  const moderate = createModerator(provider, 'load-test');
  const ai = createMatchAi(provider, 'load-test');
  const chat = createChatService(prisma, moderate, event => hub.publishChat(event));
  const server = createServer(createApp(auth, matches, chat, createMatchAiRouter(prisma, ai, auth)));
  const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
  const aiWorker = createAiWorker(prisma, ai, {
    availableIn: () => budget.availableIn('background'),
    publish(event) {
      hub.publishAi(event);
      if (event.type === 'commentary') commentaryTiming.set(event.ballSeq, performance.now());
    },
  });
  const working = values['ai-workload'] ? startAiWorker(aiWorker) : undefined;
  const simulator = startSimulator(automaticMatches, defaultSimulatorIntervalMs, delay => schedulerDelay.push(delay));
  await simulator.ready;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local server address');
  return {
    url: new URL(`ws://127.0.0.1:${address.port}/ws`),
    workloadFans,
    aiSnapshot: values['ai-workload'] ? aiWorker.snapshot : undefined,
    async stop() {
      const closed = new Promise<void>(resolve => { server.close(() => resolve()); });
      await Promise.all([closed, hub.close(), simulator.stop(), working?.stop()]);
      await Promise.all([prisma.$disconnect(), simulatorDb.$disconnect()]);
    },
  };
}

async function submitFanPredictions(apiUrl: URL, fans: WorkloadFan[]) {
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

async function submitFanChat(apiUrl: URL, fans: WorkloadFan[]) {
  const url = new URL('/api/matches/demo/chat', apiUrl);
  const attempts = await Promise.all(fans.map(async ({ token }) =>
    Promise.all(Array.from({ length: 6 }, async (_, index) => {
      const response = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `Benchmark cheering ${index + 1}` }), signal: AbortSignal.timeout(30_000),
      });
      const body = await response.json();
      if (response.status === 201) return { id: chatResponseSchema.parse(body).message.id };
      return { throttled: response.status === 429 && /^\d+$/.test(response.headers.get('Retry-After') ?? '') };
    })),
  ));
  const accepted = attempts.flatMap(attempt => attempt.flatMap(result => result.id ? [result.id] : []));
  const limited = attempts.flat().filter(result => result.throttled).length;
  const correctPerFan = attempts.every(attempt => attempt.filter(result => result.id).length === 5
    && attempt.filter(result => result.throttled).length === 1);
  return { accepted, limited, correctPerFan };
}

async function submitAskWorkload(apiUrl: URL, fans: WorkloadFan[]) {
  await wait(1000);
  const endpoint = new URL('/api/matches/demo/ask', apiUrl);
  const results = await Promise.all(fans.map(async ({ token }) => Promise.all(Array.from({ length: 4 }, async () => {
    const started = performance.now();
    const response = await fetch(endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the score?' }), signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json();
    if (response.status === 200) askAnswerSchema.parse(body);
    return { status: response.status, ms: performance.now() - started };
  }))));
  return {
    correctPerFan: results.every(items => items.filter(item => item.status === 200).length === 3
      && items.filter(item => item.status === 429).length === 1),
    answered: results.flat().filter(item => item.status === 200).length,
    limited: results.flat().filter(item => item.status === 429).length,
    responseMs: summary(results.flat().filter(item => item.status === 200).map(item => item.ms)),
  };
}

async function benchmark(
  url: URL, publicationTimes: Map<number, number> | null, workloadFans: WorkloadFan[],
  settlementTimes: Map<number, number>, moderation: ModerationTiming[],
  aiSnapshot?: ReturnType<typeof createAiWorker>['snapshot'],
) {
  const predictionFans = workloadFans.slice(0, predictionFanCount);
  const chatFans = workloadFans.slice(0, chatFanCount);
  url.searchParams.set('matchId', values.match);
  const endpoints = [url];
  if (values['peer-url']) {
    const peer = new URL(values['peer-url']);
    if (peer.origin === url.origin) throw new Error('--peer-url must use a different origin');
    peer.searchParams.set('matchId', values.match);
    endpoints.push(peer);
  }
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
  const clocks = endpoints.map(endpoint => {
    const clockUrl = new URL('/api/clock', endpoint);
    clockUrl.protocol = endpoint.protocol === 'wss:' ? 'https:' : 'http:';
    return { clockUrl, rounds: [] as ClockSample[][], invalid: 0 };
  });
  async function sampleClockRound(clock: typeof clocks[number]) {
    const samples: ClockSample[] = [];
    for (let index = 0; index < 4; index++) {
      try {
        const sent = clockTime();
        const response = await fetch(clock.clockUrl, { cache: 'no-store', signal: AbortSignal.timeout(Math.min(2500, connectTimeout)) });
        const body = await response.text();
        const received = clockTime();
        const sample = response.ok ? sampleClock(sent, received, JSON.parse(body)) : undefined;
        if (sample) samples.push(sample);
        else clock.invalid++;
      } catch {
        clock.invalid++;
      }
    }
    clock.rounds.push(samples);
  }
  async function sampleRound() {
    if (!publicationTimes) await Promise.all(clocks.map(sampleClockRound));
  }
  await sampleRound();
  const backlogBefore = await aiSnapshot?.();
  const workloadStarted = performance.now();
  const fans: Fan[] = Array.from({ length: clientCount }, (_, index) => ({
    backend: index % endpoints.length,
    cursor: initial, receipts: new Map(), generation: 0, replayThrough: initial,
    disconnectedAtSeq: initial, reconnectStart: 0, duplicate: [], disorder: [], chatIds: new Set(), chatDuplicates: 0,
    commentarySeqs: new Set(),
  }));

  async function connect(fan: Fan) {
    const target = new URL(endpoints[fan.backend]!);
    target.searchParams.set('since', String(fan.cursor));
    target.searchParams.set('ready', '1');
    const socket = new WebSocket(target, { handshakeTimeout: connectTimeout });
    fan.socket = socket;
    socket.on('message', raw => {
      const at = performance.now();
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'ready') {
          if (message.matchId !== values.match || message.seq !== fan.cursor) throw new Error('Invalid replay acknowledgment');
          if (fan.readyAt === undefined) {
            if (fan.generation > 0 && message.seq < fan.replayThrough) throw new Error('Incomplete replay acknowledgment');
            if (fan.generation > 0) fan.replayThrough = message.seq;
            fan.readyAt = at;
          }
          return;
        }
        if (message.type === 'commentary' || message.type === 'innings-summary'
          || message.type === 'commentary-unavailable' || message.type === 'innings-summary-unavailable') {
          const aiEvent = matchAiEventSchema.parse(message);
          if (aiEvent.matchId !== values.match) throw new Error('Unexpected AI match');
          if (aiEvent.type === 'commentary') {
            if (fan.commentarySeqs.has(aiEvent.ballSeq)) throw new Error('Duplicate commentary event');
            fan.commentarySeqs.add(aiEvent.ballSeq);
          }
          return;
        }
        if (message.type === 'chat') {
          const chat = chatEventSchema.parse(message);
          if (chat.matchId !== values.match) throw new Error('Unexpected match');
          if (fan.chatIds.has(chat.message.id)) fan.chatDuplicates++;
          fan.chatIds.add(chat.message.id);
          return;
        }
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
        fan.receipts.set(ball.seq, { at, generation: fan.generation, backend: fan.backend, delivery: {
          transactionStartedAt: Date.parse(ball.createdAt), timing: ball.deliveryTiming,
        } });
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
  let chatResults: object | undefined;
  let aiResults: object | undefined;
  try {
    await Promise.all(fans.map(async fan => { await connect(fan); connected++; }));
    if (!await until(() => fans.every(fan => fan.readyAt !== undefined), connectTimeout)) {
      throw new Error('Initial replay did not complete');
    }
    first = await latestSeq() + 1;
    end = first + liveBallCount - 1;
    const submissions = predictionFans.length > 0
      ? submitFanPredictions(matchesUrl, predictionFans).catch(() => null) : null;
    const chatting = chatFans.length > 0 ? submitFanChat(matchesUrl, chatFans).catch(() => null) : null;
    const asking = aiSnapshot ? submitAskWorkload(matchesUrl, workloadFans.slice(-askFanCount)).catch(() => null) : null;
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
        if (endpoints.length > 1) fan.backend = 1 - fan.backend;
        fan.replayThrough = through;
        fan.reconnectStart = performance.now();
        fan.readyAt = undefined;
        await connect(fan);
      }));
    }
    const refresh = (async () => {
      if (await until(() => stable.every(fan => fan.cursor >= first + Math.floor(liveBallCount / 2)),
        liveBallCount * 4000 + 15_000)) await sampleRound();
    })();
    windowObserved = await until(() => fans.every(fan => fan.cursor >= end && fan.readyAt !== undefined),
      liveBallCount * 4000 + 15_000);
    await refresh;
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
    if (chatting) {
      const result = await chatting;
      if (!result) throw new Error('Chat workload failed to submit');
      const historyUrl = new URL('/api/matches/demo/chat?limit=100', matchesUrl);
      const history = chatHistorySchema.parse(await (await fetch(historyUrl, { signal: AbortSignal.timeout(connectTimeout) })).json());
      const historyIds = new Set(history.messages.map(message => message.id));
      const realtimeRecipients = fans.filter(fan => result.accepted.every(id => fan.chatIds.has(id))).length;
      const chatDuplicates = fans.reduce((count, fan) => count + fan.chatDuplicates, 0);
      const published = [...publicationTimes!.values()];
      const ballsDuringModeration = published
        .filter(at => moderation.some(call => call.started <= at && at < call.ended)).length;
      const intervalsDuringModeration = published.slice(1).flatMap((current, index) => {
        const previous = published[index]!;
        return moderation.some(call => call.started < current && call.ended > previous) ? [current - previous] : [];
      });
      chatResults = {
        accepted: result.accepted.length, rateLimited: result.limited, correctPerFan: result.correctPerFan,
        historyCount: historyIds.size, realtimeRecipients, chatDuplicates, moderationCalls: moderation.length,
        moderationDelayMs, moderationMs: summary(moderation.map(call => call.ended - call.started)), ballsDuringModeration,
        intervalsDuringModerationMs: summary(intervalsDuringModeration),
      };
      if (!result.correctPerFan || moderation.length !== result.accepted.length || historyIds.size !== result.accepted.length
        || !result.accepted.every(id => historyIds.has(id)) || realtimeRecipients < stable.length || chatDuplicates
        || ballsDuringModeration === 0) throw new Error('Chat workload assertions failed');
    }
    if (asking && aiSnapshot && backlogBefore) {
      const ask = await asking;
      const queue = await aiSnapshot();
      const recipients = stable.filter(fan => fan.commentarySeqs.size > 0).length;
      const delays = [...commentaryTiming].flatMap(([seq, at]) => {
        const committed = publicationTimes?.get(seq);
        return committed === undefined ? [] : [at - committed];
      });
      aiResults = {
        ask, recipients, queue, initialPending: backlogBefore.pending,
        commentaryDelayMs: summary(delays),
        jobsPerMinute: Math.round((queue.completed - backlogBefore.completed) * 60_000 / (performance.now() - workloadStarted) * 100) / 100,
      };
      if (!ask?.correctPerFan || queue.completed === 0 || queue.failed > 0 || recipients !== stable.length) {
        throw new Error('AI workload assertions failed');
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

  await sampleRound();
  const offsets = clocks.map(clock => publicationTimes
    ? { clockId: serverClockId, lower: 0, upper: 0, offset: 0, uncertainty: 0, rtt: 0 }
    : synchronizeClock(clock.rounds));
  const originClocks = new Map(offsets.flatMap(sync => sync ? [[sync.clockId, sync] as const] : []));
  const receiptPaths = endpoints.map(() => ({ local: 0, remote: 0 }));
  const latencies: NonNullable<ReturnType<typeof deliveryLatency>>[] = [];
  const estimatedDeliveries: { seq: number; latency: number }[] = [];
  const observed = new Map<number, ObservedDelivery>();
  const spread: number[] = [];
  let missingTiming = 0;
  let invalidTiming = 0;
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
      if (receipt && (!observed.has(seq) || receipt.delivery.timing)) observed.set(seq, receipt.delivery);
      const replayed = seq > fan.disconnectedAtSeq && seq <= fan.replayThrough;
      if (replayed) continue;
      expectedLive++;
      if (!receipt) continue;
      actualLive++;
      arrivals.push(receipt.at);
      const timing = receipt.delivery.timing;
      if (!timing) {
        missingTiming++;
        continue;
      }
      const sync = originClocks.get(timing.clockId);
      const estimate = sync && timing.committedAt <= timing.publishedAt
        ? deliveryLatency(performance.timeOrigin + receipt.at, timing.publishedAt, sync) : undefined;
      if (!estimate) invalidTiming++;
      else {
        latencies.push(estimate);
        estimatedDeliveries.push({ seq, latency: estimate.estimate });
        if (timing.clockId === offsets[receipt.backend]?.clockId) receiptPaths[receipt.backend]!.local++;
        else receiptPaths[receipt.backend]!.remote++;
      }
    }
    if (arrivals.length > 0) spread.push(Math.max(...arrivals) - Math.min(...arrivals));
  }
  const replayTimes: number[] = [];
  for (const fan of returning) {
    for (let seq = fan.disconnectedAtSeq + 1; seq <= fan.replayThrough; seq++) {
      replayExpected++;
      if (fan.receipts.get(seq)?.generation !== 1) replayMissing++;
    }
    if (fan.readyAt !== undefined && fan.generation === 1) replayTimes.push(fan.readyAt - fan.reconnectStart);
  }
  const successful = returning.filter(fan => !fan.failure && fan.readyAt !== undefined
    && fan.duplicate.length === 0 && fan.disorder.length === 0
    && fan.replayThrough - fan.disconnectedAtSeq >= 3
    && Array.from({ length: fan.replayThrough - fan.disconnectedAtSeq }, (_, index) => fan.disconnectedAtSeq + index + 1)
      .every(seq => fan.receipts.get(seq)?.generation === 1)).length;
  const duplicates = fans.reduce((total, fan) => total + fan.duplicate.filter(seq => seq <= end).length, 0);
  const outOfOrder = fans.reduce((total, fan) => total + fan.disorder.filter(seq => seq <= end).length, 0);
  const verdict = latencyVerdict(latencies, expectedLive, threshold);
  const intervals = { transactionStartMs: [] as number[], commitMs: [] as number[], publicationMs: [] as number[] };
  const commitBounds: { seq: number; lower: number; upper: number }[] = [];
  const publicationBounds: number[] = [];
  let slowestDelivery: ({ seq: number; intervalMs: number } & DeliveryTiming) | undefined;
  for (let seq = first + 1; seq <= end; seq++) {
    const prev = observed.get(seq - 1);
    const next = observed.get(seq);
    const timing = observedIntervals(prev, next);
    const a = prev?.timing;
    const b = next?.timing;
    let commit = timing.commitMs === undefined ? undefined : { lower: timing.commitMs, upper: timing.commitMs, estimate: timing.commitMs };
    let publication = timing.publicationMs === undefined ? undefined
      : { lower: timing.publicationMs, upper: timing.publicationMs, estimate: timing.publicationMs };
    if (a && b && a.clockId !== b.clockId && a.committedAt <= a.publishedAt && b.committedAt <= b.publishedAt) {
      const prevSync = originClocks.get(a.clockId);
      const nextSync = originClocks.get(b.clockId);
      if (prevSync && nextSync) {
        commit = crossClockInterval(a.committedAt, b.committedAt, prevSync, nextSync);
        publication = crossClockInterval(a.publishedAt, b.publishedAt, prevSync, nextSync);
      }
    }
    for (const key of ['transactionStartMs', 'commitMs', 'publicationMs'] as const) {
      const interval = { ...timing, commitMs: commit?.estimate, publicationMs: publication?.estimate }[key];
      if (interval !== undefined) intervals[key].push(interval);
    }
    if (publication) publicationBounds.push(publication.upper);
    if (commit) {
      commitBounds.push({ seq, lower: commit.lower, upper: commit.upper });
      if (!slowestDelivery || commit.estimate > slowestDelivery.intervalMs) {
        slowestDelivery = { seq, intervalMs: commit.estimate, ...transactionTiming.get(seq) };
      }
    }
  }
  const cadenceVerdict = latencyVerdict(commitBounds, liveBallCount - 1, 3000);
  const clockReport = clocks.map((clock, index) => ({
    clockId: offsets[index]?.clockId, offsetServerMinusClientMs: offsets[index]?.offset ?? null,
    roundTripMs: offsets[index]?.rtt ?? null, uncertaintyMs: offsets[index]?.uncertainty ?? null,
    validSamplesByRound: clock.rounds.map(round => round.length), invalidSyncSamples: clock.invalid,
  }));
  console.log(JSON.stringify({
    connected, observedLiveBalls: spread.length, expectedDeliveries: clientCount * liveBallCount,
    actualDeliveries: clientCount * liveBallCount - missing, missing, duplicates, outOfOrder,
    expectedLive, actualLive, missingLive: expectedLive - actualLive, liveLatencySamples: latencies.length,
    latencyReference: 'server post-commit publication to client receipt',
    clockSynchronization: clockReport[0],
    ...(endpoints.length > 1 && { peerClockSynchronization: clockReport[1], receiptPaths }),
    deliveryMs: summary(latencies.map(sample => sample.estimate)),
    deliveryBoundsMs: { lower: summary(latencies.map(sample => sample.lower)), upper: summary(latencies.map(sample => sample.upper)) },
    negativeEstimatesWithinUncertainty: latencies.filter(sample => sample.estimate < 0).length,
    missingTiming, invalidTiming, latencyThresholdMs: threshold, latencyVerdict: verdict,
    estimatedOverThreshold: estimatedDeliveries.filter(delivery => delivery.latency > threshold),
    confirmedOverThreshold: latencies.filter(sample => sample.lower > threshold).length,
    fanoutSpreadMs: summary(spread), reconnectReplayMs: summary(replayTimes),
    replayExpected, replayReceived: replayExpected - replayMissing, reconnectSuccessful: successful,
    reconnectAttempted: reconnectCount, reconnectSuccessRate: reconnectCount ? successful / reconnectCount : null,
    cadence: { verdict: cadenceVerdict, expectedIntervals: liveBallCount - 1,
      transactionStartMs: { samples: intervals.transactionStartMs.length, ...summary(intervals.transactionStartMs) },
      commitAcknowledgmentMs: { samples: intervals.commitMs.length, ...summary(intervals.commitMs) },
      publicationMs: { samples: intervals.publicationMs.length, ...summary(intervals.publicationMs) },
      maxCommitUpperMs: summary(commitBounds.map(sample => sample.upper)).max,
      maxPublicationUpperMs: summary(publicationBounds).max,
      intervalsOver3000Ms: commitBounds.filter(sample => sample.lower > 3000),
      intervalsPossiblyOver3000Ms: commitBounds.filter(sample => sample.lower <= 3000 && sample.upper > 3000) },
    slowestDelivery, schedulerDelayMs: summary(schedulerDelay),
    predictionResults, chatResults, aiResults, failure,
  }, null, 2));
  if (failure || !windowObserved || connected !== clientCount || missing || replayMissing || duplicates || outOfOrder
    || successful !== reconnectCount || fans.some(fan => fan.failure)) {
    throw new Error('WebSocket load assertions failed');
  }
  if (verdict !== 'passed' || cadenceVerdict !== 'passed') throw new Error('Latency or committed cadence requirement was not established');
  if (endpoints.length > 1 && (originClocks.size !== endpoints.length || !receiptPaths.some(path => path.remote))) {
    throw new Error('Cross-instance delivery was not established');
  }
}

const publications = new Map<number, number>();
const settlementTimes = new Map<number, number>();
const moderation: ModerationTiming[] = [];
const embedded = values.embedded ? await startEmbedded(publications, settlementTimes, moderation) : undefined;
try {
  await benchmark(
    embedded?.url ?? new URL(values.url), embedded ? publications : null, embedded?.workloadFans ?? [],
    settlementTimes, moderation, embedded?.aiSnapshot,
  );
} finally {
  await embedded?.stop();
}
