import { createServer } from 'node:http';
import type { BallEvent } from '@krikbuzz/shared';
import { createAiBudget } from './ai/budget.ts';
import { createGroqProvider } from './ai/groq-provider.ts';
import { createMatchAi } from './ai/grounding.ts';
import { createAiWorker, startAiWorker } from './ai/jobs.ts';
import { createModerator } from './ai/moderation.ts';
import { createApp } from './app.ts';
import { defaultAiModel, readDatabaseUrl, readEnv, readJwtSecret } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
import { attachBallHub } from './realtime/hub.ts';
import { createMatchAiRouter } from './routes/match-ai.ts';
import { createAuthService } from './services/auth.ts';
import { createChatService } from './services/chat.ts';
import { bootstrapDemo } from './services/demo.ts';
import { createMatchService, type MatchCommitUpdates } from './services/matches.ts';
import { startSimulator } from './services/simulator.ts';
import { prismaUsers } from './services/users.ts';

const {
  PORT, SIMULATOR_ENABLED, SIMULATOR_INTERVAL_MS, GROQ_API_KEY, AI_MODEL, AI_MODERATION_MODEL, AI_REQUEST_TIMEOUT_MS,
  AI_WORKER_ENABLED, AI_REQUESTS_PER_MINUTE, AI_REQUESTS_PER_DAY, AI_CONCURRENCY,
} = readEnv();
const secret = readJwtSecret();
const databaseUrl = readDatabaseUrl();
const prisma = createPrismaClient(databaseUrl);
try {
  await bootstrapDemo(prisma);
} catch (error) {
  await prisma.$disconnect();
  console.error('Unable to initialize the demo match', error instanceof Error ? error.name : 'Unknown error');
  process.exit(1);
}
let lastBallAt = 0;
const cadence = {
  balls: 0, maxCommitIntervalMs: 0, maxTransactionMs: 0, maxTransactionStartMs: 0,
  maxAllocationMs: 0, maxPublicationMs: 0, maxSchedulerDelayMs: 0,
};
function publishBall(ball: BallEvent, updates: MatchCommitUpdates) {
  const started = performance.now();
  hub.publish(ball);
  hub.publishPredictions(ball.matchId, updates);
  cadence.balls++;
  if (lastBallAt) cadence.maxCommitIntervalMs = Math.max(cadence.maxCommitIntervalMs, started - lastBallAt);
  lastBallAt = started;
  cadence.maxTransactionMs = Math.max(cadence.maxTransactionMs, updates.transactionMs ?? 0);
  cadence.maxTransactionStartMs = Math.max(cadence.maxTransactionStartMs, updates.transactionStartMs ?? 0);
  cadence.maxAllocationMs = Math.max(cadence.maxAllocationMs, updates.allocationMs ?? 0);
  cadence.maxPublicationMs = Math.max(cadence.maxPublicationMs, performance.now() - started);
}
const matches = createMatchService(prisma, undefined, publishBall);
const budget = createAiBudget({ minute: AI_REQUESTS_PER_MINUTE, day: AI_REQUESTS_PER_DAY, concurrency: AI_CONCURRENCY });
const provider = budget.wrap(createGroqProvider({ apiKey: GROQ_API_KEY, timeoutMs: AI_REQUEST_TIMEOUT_MS, observe: budget.observe }));
const ai = createMatchAi(provider, AI_MODEL || defaultAiModel);
const chat = createChatService(prisma, createModerator(provider, AI_MODERATION_MODEL || AI_MODEL || defaultAiModel),
  event => hub.publishChat(event));
const auth = createAuthService(prismaUsers(prisma), secret);
const app = createApp(auth, matches, chat, createMatchAiRouter(prisma, ai, auth));
const server = createServer(app);
const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
// Automatic deliveries have one reserved database connection. Fan requests and
// background inference bookkeeping use the main pool.
const simulatorDb = SIMULATOR_ENABLED ? createPrismaClient(databaseUrl, 1) : undefined;
const simulator = simulatorDb ? startSimulator(createMatchService(simulatorDb, undefined, publishBall), SIMULATOR_INTERVAL_MS, delay => {
  cadence.maxSchedulerDelayMs = Math.max(cadence.maxSchedulerDelayMs, delay);
}) : undefined;
const worker = createAiWorker(prisma, ai, { availableIn: () => budget.availableIn('background'), publish: hub.publishAi });
const runningAi = AI_WORKER_ENABLED && GROQ_API_KEY ? startAiWorker(worker) : undefined;
let pruning: Promise<unknown> | undefined;
let reporting: Promise<unknown> | undefined;
const reportTimer = setInterval(() => {
  reporting ??= worker.snapshot().then(queue => console.info('Match metrics', JSON.stringify({
    cadence, ai: budget.stats(), queue,
  }))).catch(() => console.error('Unable to read match metrics')).finally(() => { reporting = undefined; });
}, 60_000);
reportTimer.unref();
const pruneTimer = setInterval(() => {
  pruning ??= chat.pruneAttempts().catch(() => console.error('Unable to prune chat attempts'))
    .finally(() => { pruning = undefined; });
}, 15 * 60_000);
pruneTimer.unref();
await simulator?.ready;

server.listen(PORT, () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});

function shutdown() {
  clearInterval(pruneTimer);
  clearInterval(reportTimer);
  const stopped = new Promise<void>(resolve => { server.close(() => resolve()); });
  void Promise.all([simulator?.stop(), runningAi?.stop(), hub.close(), stopped, pruning, reporting])
    .then(() => Promise.all([prisma.$disconnect(), simulatorDb?.$disconnect()]))
    .catch(() => {
      console.error('Unable to close the database connection.');
      process.exitCode = 1;
    });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
