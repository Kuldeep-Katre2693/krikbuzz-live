import { createApp } from './app.ts';
import { readDatabaseUrl, readEnv, readJwtSecret } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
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
const matches = createMatchService(prisma);
const app = createApp(createAuthService(prismaUsers(prisma), secret), matches);
const simulator = SIMULATOR_ENABLED ? startSimulator(matches, SIMULATOR_INTERVAL_MS) : undefined;
await simulator?.ready;

const server = app.listen(PORT, () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});

function shutdown() {
  const stopping = simulator?.stop();
  server.close(() => {
    Promise.resolve(stopping).then(() => prisma.$disconnect()).catch(() => {
      console.error('Unable to close the database connection.');
      process.exitCode = 1;
    });
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
