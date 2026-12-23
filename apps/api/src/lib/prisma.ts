import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client.ts';

const schemas = new WeakMap<PrismaClient, string>();

export function createPrismaClient(connectionString: string, maxConnections?: number) {
  const schema = new URL(connectionString).searchParams.get('schema') ?? undefined;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: maxConnections,
    connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 }, { schema }) });
  schemas.set(prisma, schema ?? 'public');
  return prisma;
}

export function sqlSchema(prisma: PrismaClient) {
  // Raw queries need explicit qualification with Prisma's PostgreSQL adapter.
  const schema = schemas.get(prisma) ?? 'public';
  return Prisma.raw(`"${schema.replaceAll('"', '""')}"`);
}
