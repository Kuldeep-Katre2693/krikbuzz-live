import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { readDatabaseUrl, readEnv, readJwtSecret } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
import { attachBallHub } from './realtime/hub.ts';
import { createAuthService } from './services/auth.ts';
import { bootstrapDemo } from './services/demo.ts';
import { createMatchService } from './services/matches.ts';
import { startSimulator } from './services/simulator.ts';
import { prismaUsers } from './services/users.ts';

const { PORT, SIMULATOR_ENABLED, SIMULATOR_INTERVAL_MS } = readEnv();
const secret = readJwtSecret();
const prisma = createPrismaClient(readDatabaseUrl());
try {
  await bootstrapDemo(prisma);
} catch (error) {
  await prisma.$disconnect();
  console.error('Unable to initialize the demo match', error instanceof Error ? error.name : 'Unknown error');
  process.exit(1);
}
const matches = createMatchService(prisma, undefined, (ball, updates) => {
  hub.publish(ball);
  hub.publishPredictions(ball.matchId, updates);
});
const app = createApp(createAuthService(prismaUsers(prisma), secret), matches);
const server = createServer(app);
const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
const simulator = SIMULATOR_ENABLED ? startSimulator(matches, SIMULATOR_INTERVAL_MS) : undefined;
await simulator?.ready;

server.listen(PORT, () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});

function shutdown() {
  const stopped = new Promise<void>(resolve => { server.close(() => resolve()); });
  void Promise.all([simulator?.stop(), hub.close(), stopped]).then(() => prisma.$disconnect()).catch(() => {
    console.error('Unable to close the database connection.');
    process.exitCode = 1;
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
