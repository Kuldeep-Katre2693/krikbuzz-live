import { createApp } from './app.ts';
import { readDatabaseUrl, readEnv, readJwtSecret } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
import { createAuthService } from './services/auth.ts';
import { prismaUsers } from './services/users.ts';

const { PORT } = readEnv();
const secret = readJwtSecret();
const prisma = createPrismaClient(readDatabaseUrl());
const app = createApp(createAuthService(prismaUsers(prisma), secret));

const server = app.listen(PORT, () => {
  console.info(`Krikbuzz Live API listening on port ${PORT}`);
});

function shutdown() {
  server.close(() => {
    prisma.$disconnect().catch(() => {
      console.error('Unable to close the database connection.');
      process.exitCode = 1;
    });
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
