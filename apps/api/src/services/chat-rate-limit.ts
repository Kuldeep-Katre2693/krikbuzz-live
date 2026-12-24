import type { PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { sqlSchema } from '../lib/prisma.ts';

export const chatAttemptLimit = 5;
const windowMs = 10_000;

export function chatRetryAfter(now: Date, newestAttempts: readonly Date[]) {
  const fifthNewest = newestAttempts[chatAttemptLimit - 1];
  if (!fifthNewest) return 0;
  return Math.max(0, Math.ceil((fifthNewest.getTime() + windowMs - now.getTime()) / 1000));
}

export function createChatRateLimit(prisma: PrismaClient, scope: 'chat' | 'ask' | 'push' = 'chat') {
  const schema = sqlSchema(prisma);
  const limit = scope === 'chat' ? chatAttemptLimit : scope === 'ask' ? 3 : 12;
  const period = scope === 'chat' ? windowMs : 60_000;
  return {
    async reserve(userId: string) {
      await prisma.$transaction(async tx => {
        // The row lock serializes reservations across processes. The attempt transaction
        // commits before any moderation request can start.
        const [user] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM ${schema}."User" WHERE id = ${userId} FOR NO KEY UPDATE
        `;
        if (!user) throw new HttpError(401, 'Invalid or expired bearer token');
        const [clock] = await tx.$queryRaw<{ now: Date }[]>`
          SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now
        `;
        const current = await tx.chatAttempt.findMany({
          where: { userId, scope }, orderBy: { createdAt: 'desc' }, take: limit,
          select: { createdAt: true },
        });
        const oldest = current[limit - 1]?.createdAt;
        const retryAfter = oldest ? Math.ceil((oldest.getTime() + period - clock!.now.getTime()) / 1000) : 0;
        if (retryAfter > 0) throw new HttpError(429, `Too many ${scope} attempts. Try again shortly.`, retryAfter);
        await tx.chatAttempt.create({ data: { userId, scope, createdAt: clock!.now }, select: { id: true } });
      }, { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 15_000 });
    },

    prune() {
      return prisma.$executeRaw`
        DELETE FROM ${schema}."ChatAttempt"
        WHERE "createdAt" < (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 hour'
      `;
    },
  };
}
