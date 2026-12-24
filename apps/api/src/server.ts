import { createServer } from 'node:http';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { BallEvent } from '@krikbuzz/shared';
import { createAiBudget } from './ai/budget.ts';
import { createGroqProvider } from './ai/groq-provider.ts';
import { createMatchAi } from './ai/grounding.ts';
import { createAiWorker, startAiWorker } from './ai/jobs.ts';
import { createModerator } from './ai/moderation.ts';
import { createAiQuotaStore } from './ai/quota-store.ts';
import { createApp } from './app.ts';
import { defaultAiModel, readDatabaseUrl, readEnv, readJwtSecret } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
import { clockTime, serverClockId } from './lib/server-clock.ts';
import { wicketPushRouter } from './push/router.ts';
import { createWebPushTransport, readVapid } from './push/transport.ts';
import { createWicketPushWorker, startWicketPushWorker } from './push/worker.ts';
import { createEventBus } from './realtime/bus.ts';
import { attachBallHub } from './realtime/hub.ts';
import { createMatchAiRouter } from './routes/match-ai.ts';
import { createAuthService } from './services/auth.ts';
import { createChatService } from './services/chat.ts';
import { bootstrapDemo } from './services/demo.ts';
import { createMatchService, type MatchCommitUpdates } from './services/matches.ts';
import { startSimulator } from './services/simulator.ts';
import { prismaUsers } from './services/users.ts';

const {
  NODE_ENV, PORT, DATABASE_POOL_MAX, TRUST_PROXY_HOPS, SIMULATOR_ENABLED, SIMULATOR_INTERVAL_MS,
  REDIS_URL, REDIS_CHANNEL_NAMESPACE,
  GROQ_API_KEY, AI_MODEL, AI_MODERATION_MODEL, AI_REQUEST_TIMEOUT_MS,
  AI_WORKER_ENABLED, AI_REQUESTS_PER_MINUTE, AI_REQUESTS_PER_DAY, AI_CONCURRENCY, aiFeatureLimits,
} = readEnv();
const secret = readJwtSecret();
const databaseUrl = readDatabaseUrl();
const vapid = readVapid(process.env);
const production = NODE_ENV === 'production';
const webDist = production ? fileURLToPath(new URL('../../web/dist/', import.meta.url)) : undefined;
if (webDist) {
  await access(new URL('../../web/dist/index.html', import.meta.url)).catch(() => {
    throw new Error('Production frontend is missing. Run the production build first.');
  });
}
const prisma = createPrismaClient(databaseUrl, DATABASE_POOL_MAX);
const aiLimits = { minute: AI_REQUESTS_PER_MINUTE, day: AI_REQUESTS_PER_DAY, features: aiFeatureLimits };
const budget = createAiBudget({ ...aiLimits, concurrency: AI_CONCURRENCY }, Date.now,
  GROQ_API_KEY ? createAiQuotaStore(prisma, aiLimits) : undefined);
try {
  await bootstrapDemo(prisma);
  await budget.restore();
  if (vapid) await prisma.wicketPush.findFirst({ select: { ballId: true } });
} catch (error) {
  await prisma.$disconnect();
  console.error('Unable to initialize the demo match or background services. Check PostgreSQL connectivity and applied migrations.',
    error instanceof Error ? error.name : 'Unknown error');
  process.exit(1);
}
let lastBallAt = 0;
const cadence = {
  balls: 0, maxCommitIntervalMs: 0, maxTransactionMs: 0, maxTransactionStartMs: 0,
  maxAllocationMs: 0, maxPublicationMs: 0, maxSchedulerDelayMs: 0,
};
function publishBall(ball: BallEvent, updates: MatchCommitUpdates) {
  const started = performance.now();
  const committedAt = updates.committedAt ?? clockTime();
  bus.publish({ type: 'committed-ball', ball: { ...ball,
    deliveryTiming: { clockId: serverClockId, committedAt, publishedAt: clockTime() },
  }, window: updates.window, leaderboardChanged: updates.leaderboardChanged });
  cadence.balls++;
  if (lastBallAt) cadence.maxCommitIntervalMs = Math.max(cadence.maxCommitIntervalMs, committedAt - lastBallAt);
  lastBallAt = committedAt;
  cadence.maxTransactionMs = Math.max(cadence.maxTransactionMs, updates.transactionMs ?? 0);
  cadence.maxTransactionStartMs = Math.max(cadence.maxTransactionStartMs, updates.transactionStartMs ?? 0);
  cadence.maxAllocationMs = Math.max(cadence.maxAllocationMs, updates.allocationMs ?? 0);
  cadence.maxPublicationMs = Math.max(cadence.maxPublicationMs, performance.now() - started);
}
const matches = createMatchService(prisma, undefined, publishBall, Boolean(vapid));
const provider = budget.wrap(createGroqProvider({ apiKey: GROQ_API_KEY, timeoutMs: AI_REQUEST_TIMEOUT_MS, observe: budget.observe }));
const ai = createMatchAi(provider, AI_MODEL || defaultAiModel);
const chat = createChatService(prisma, createModerator(provider, AI_MODERATION_MODEL || AI_MODEL || defaultAiModel),
  event => bus.publish(event));
const auth = createAuthService(prismaUsers(prisma), secret);
const backgroundAvailable = Boolean(AI_WORKER_ENABLED && GROQ_API_KEY);
const app = createApp(auth, matches, chat, createMatchAiRouter(prisma, ai, auth, backgroundAvailable), {
  webDist, trustProxyHops: TRUST_PROXY_HOPS, protectAuth: production, realtimeStatus: () => bus.status(),
  wicketPush: wicketPushRouter(prisma, auth, vapid?.publicKey),
});
const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 5000 }, app);
const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
const bus = createEventBus({
  url: REDIS_URL, namespace: REDIS_CHANNEL_NAMESPACE, recover: hub.refreshClients,
  receive(event) {
    if (event.type === 'committed-ball') {
      hub.publish(event.ball);
      hub.publishPredictions(event.ball.matchId, event);
    } else if (event.type === 'chat') hub.publishChat(event);
    else hub.publishAi(event);
  },
});
let reconciling: Promise<void> | undefined;
const reconcileTimer = REDIS_URL ? setInterval(() => {
  reconciling ??= hub.reconcile(bus.status().status === 'degraded')
    .catch(() => console.warn('Unable to reconcile realtime deliveries from PostgreSQL.'))
    .finally(() => { reconciling = undefined; });
}, 2000) : undefined;
reconcileTimer?.unref();
// Automatic deliveries have one reserved database connection. Fan requests and
// background inference bookkeeping use the main pool.
const simulatorDb = SIMULATOR_ENABLED ? createPrismaClient(databaseUrl, 1) : undefined;
const simulator = simulatorDb ? startSimulator(createMatchService(simulatorDb, undefined, publishBall, Boolean(vapid)), SIMULATOR_INTERVAL_MS, delay => {
  cadence.maxSchedulerDelayMs = Math.max(cadence.maxSchedulerDelayMs, delay);
}) : undefined;
const worker = createAiWorker(prisma, ai, { availableIn: feature => budget.availableIn('background', feature), publish: bus.publish,
  prioritizeLive: true, idleWaitMs: SIMULATOR_INTERVAL_MS });
const runningAi = backgroundAvailable ? startAiWorker(worker) : undefined;
const runningPush = vapid ? startWicketPushWorker(createWicketPushWorker(prisma, createWebPushTransport(vapid))) : undefined;
let pruning: Promise<unknown> | undefined;
let reporting: Promise<unknown> | undefined;
const reportTimer = setInterval(() => {
  reporting ??= worker.snapshot().then(queue => console.info('Match metrics', JSON.stringify({
    cadence, ai: budget.stats(), queue,
  }))).catch(() => console.error('Unable to read match metrics')).finally(() => { reporting = undefined; });
}, 5 * 60_000);
reportTimer.unref();
const pruneTimer = setInterval(() => {
  pruning ??= chat.pruneAttempts().catch(() => console.error('Unable to prune chat attempts'))
    .finally(() => { pruning = undefined; });
}, 15 * 60_000);
pruneTimer.unref();
await simulator?.ready;

server.listen(PORT, '0.0.0.0', () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});

function shutdown() {
  clearInterval(pruneTimer);
  clearInterval(reportTimer);
  clearInterval(reconcileTimer);
  const stopped = new Promise<void>(resolve => { server.close(() => resolve()); });
  void Promise.all([simulator?.stop(), runningAi?.stop(), runningPush?.stop(), hub.close(), stopped, pruning, reporting, reconciling])
    .finally(() => bus.close())
    .then(() => Promise.all([prisma.$disconnect(), simulatorDb?.$disconnect()]))
    .catch(() => {
      console.error('Unable to close the database connection.');
      process.exitCode = 1;
    });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
