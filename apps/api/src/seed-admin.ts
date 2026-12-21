import { signupSchema } from '@krikbuzz/shared';
import { loadEnvironment, readDatabaseUrl } from './config/env.ts';
import { createPrismaClient } from './lib/prisma.ts';
import { hashPassword } from './services/passwords.ts';

async function seedAdmin() {
  loadEnvironment();
  const result = signupSchema.safeParse({
    email: process.env.ADMIN_EMAIL,
    password: process.env.ADMIN_PASSWORD,
    name: process.env.ADMIN_NAME,
  });
  if (!result.success) {
    console.error('Set valid ADMIN_EMAIL, ADMIN_PASSWORD and ADMIN_NAME before running db:seed.');
    process.exitCode = 1;
    return;
  }

  const { email, password, name } = result.data;
  const prisma = createPrismaClient(readDatabaseUrl());
  try {
    const passwordHash = await hashPassword(password);
    await prisma.user.upsert({
      where: { email },
      create: { email, name, passwordHash, role: 'admin' },
      update: { name, passwordHash, role: 'admin' },
      select: { id: true },
    });
    console.info('Admin account provisioned.');
  } finally {
    await prisma.$disconnect();
  }
}

seedAdmin().catch(() => {
  console.error('Admin provisioning failed. Check DATABASE_URL and confirm the user migration is applied.');
  process.exitCode = 1;
});
