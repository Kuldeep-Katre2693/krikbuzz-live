import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { authResponseSchema } from '@krikbuzz/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { loadEnvironment } from '../src/config/env.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { createAuthService } from '../src/services/auth.ts';
import { prismaUsers } from '../src/services/users.ts';

loadEnvironment();
const databaseUrl = process.env.TEST_DATABASE_URL;
const run = promisify(execFile);

describe.skipIf(!databaseUrl)('PostgreSQL auth integration', () => {
  const secret = randomBytes(32).toString('base64');
  const suffix = randomUUID();
  const fanEmail = `fan-${suffix}@example.test`;
  const adminEmail = `admin-${suffix}@example.test`;
  const password = 'database-fixture-password';
  let prisma: ReturnType<typeof createPrismaClient>;
  let client: ReturnType<typeof request>;

  beforeAll(async () => {
    prisma = createPrismaClient(databaseUrl!);
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    client = request(createApp(createAuthService(prismaUsers(prisma), secret)));
  }, 30_000);

  afterAll(async () => {
    if (!prisma) return;
    try {
      await prisma.user.deleteMany({ where: { email: { in: [fanEmail, adminEmail] } } });
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  test('persists one fan under concurrent signup and authenticates via PostgreSQL', async () => {
    const requests = await Promise.all([
      client.post('/api/auth/signup').send({ email: fanEmail, name: 'Neon Fan', password }),
      client.post('/api/auth/signup').send({ email: ` ${fanEmail.toUpperCase()} `, name: 'Neon Fan', password }),
    ]);
    expect(requests.map((result) => result.status).sort()).toEqual([201, 409]);
    const signup = authResponseSchema.parse(requests.find((result) => result.status === 201)?.body);
    expect(signup.user.role).toBe('fan');

    const record = await prisma.user.findUniqueOrThrow({ where: { email: fanEmail } });
    expect(record.id).toBe(signup.user.id);
    expect(record.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(record.passwordHash).not.toBe(password);

    const login = await client.post('/api/auth/login').send({ email: fanEmail, password });
    expect(login.status).toBe(200);
    const { token, user } = authResponseSchema.parse(login.body);
    expect(user).toStrictEqual(signup.user);
    const profile = await client.get('/api/auth/me').auth(token, { type: 'bearer' });
    expect(profile.body).toStrictEqual(user);
  }, 30_000);

  test('provisions and updates the intended admin through the seed command', async () => {
    const seed = async (name: string) => {
      try {
        await run(process.execPath, [fileURLToPath(new URL('../src/seed-admin.ts', import.meta.url))], {
          env: {
            ...process.env, DATABASE_URL: databaseUrl, ADMIN_EMAIL: ` ${adminEmail.toUpperCase()} `,
            ADMIN_PASSWORD: password, ADMIN_NAME: name,
          },
          timeout: 15_000,
        });
      } catch {
        throw new Error('Admin seed subprocess failed');
      }
    };

    await seed('Initial Admin');
    const first = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });
    await seed('Updated Admin');
    const login = await client.post('/api/auth/login').send({ email: adminEmail, password });
    expect(login.status).toBe(200);
    expect(authResponseSchema.parse(login.body).user).toStrictEqual({
      id: first.id, email: adminEmail, name: 'Updated Admin', role: 'admin',
    });
  }, 45_000);
});
