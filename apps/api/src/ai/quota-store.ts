import type { PrismaClient } from '../generated/prisma/client.ts';
import { sqlSchema } from '../lib/prisma.ts';
import { aiBudgetDayMs, aiRequestWait, type AiBudgetStore, type AiRequestLimits } from './budget.ts';

const key = 'groq';

export function createAiQuotaStore(prisma: PrismaClient, limits: AiRequestLimits): AiBudgetStore {
  const schema = sqlSchema(prisma);

  function waits(timestamps: number[], blockedUntil: Date | null, now: number) {
    const cooldown = blockedUntil ? blockedUntil.getTime() - now : 0;
    return {
      interactive: Math.max(cooldown, aiRequestWait(timestamps, 'interactive', limits, now)),
      background: Math.max(cooldown, aiRequestWait(timestamps, 'background', limits, now)),
    };
  }

  return {
    async restore() {
      const row = await prisma.aiQuota.findUniqueOrThrow({ where: { id: key } });
      return waits(row.requests.map(date => date.getTime()), row.blockedUntil, Date.now());
    },
    async reserve(priority) {
      return prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM ${schema}."AiQuota" WHERE id = ${key} FOR UPDATE`;
        const row = await tx.aiQuota.findUniqueOrThrow({ where: { id: key } });
        const [time] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
        const now = time!.now.getTime();
        const timestamps = row.requests.map(date => date.getTime()).filter(timestamp => timestamp > now - aiBudgetDayMs);
        const before = waits(timestamps, row.blockedUntil, now);
        if (before[priority] > 0) return { admitted: false, waits: before };

        timestamps.push(now);
        await tx.aiQuota.update({ where: { id: key }, data: { requests: timestamps.map(timestamp => new Date(timestamp)) } });
        return { admitted: true, waits: waits(timestamps, row.blockedUntil, now) };
      }, { isolationLevel: 'ReadCommitted' });
    },
    async defer(waitMs) {
      await prisma.$executeRaw`
        UPDATE ${schema}."AiQuota"
        SET "blockedUntil" = GREATEST("blockedUntil",
          (clock_timestamp() AT TIME ZONE 'UTC') + ${Math.ceil(waitMs)}::double precision * interval '1 millisecond')
        WHERE id = ${key}
      `;
    },
  };
}
