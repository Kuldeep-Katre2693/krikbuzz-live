import type { PrismaClient } from '../generated/prisma/client.ts';
import { sqlSchema } from '../lib/prisma.ts';
import { aiBudgetDayMs, aiFeatures, aiFeatureWait, aiRequestWait,
  type AiBudgetStore, type AiFeature, type AiFeatureLimits, type AiRequestLimits } from './budget.ts';

const key = 'groq';
type FeatureRequest = { feature: AiFeature; at: number };

function recentFeatureRequests(value: unknown, now: number): FeatureRequest[] {
  if (!Array.isArray(value)) throw new Error('Invalid persisted AI feature quota');
  return value.filter((entry): entry is FeatureRequest => {
    if (!entry || !aiFeatures.includes(entry.feature) || !Number.isFinite(entry.at)) {
      throw new Error('Invalid persisted AI feature reservation');
    }
    return entry.at > now - aiBudgetDayMs;
  });
}

export function createAiQuotaStore(prisma: PrismaClient, limits: AiRequestLimits): AiBudgetStore {
  const schema = sqlSchema(prisma);

  function waits(timestamps: number[], entries: FeatureRequest[], blockedUntil: Date | null, now: number) {
    const cooldown = blockedUntil ? blockedUntil.getTime() - now : 0;
    const features: Partial<AiFeatureLimits> = {};
    if (limits.features) {
      const times: Record<AiFeature, number[]> = { commentary: [], summary: [], ask: [], moderation: [] };
      for (const entry of entries) times[entry.feature].push(entry.at);
      for (const feature of aiFeatures) features[feature] = aiFeatureWait(times[feature], limits.features[feature], now);
    }
    return {
      interactive: Math.max(cooldown, aiRequestWait(timestamps, 'interactive', limits, now)),
      background: Math.max(cooldown, aiRequestWait(timestamps, 'background', limits, now)),
      ...(limits.features && { features }),
    };
  }

  return {
    async restore() {
      const [row] = await prisma.$queryRaw<{
        requests: Date[]; featureRequests: unknown; blockedUntil: Date | null; now: Date;
      }[]>`SELECT "requests", "featureRequests", "blockedUntil", clock_timestamp() AT TIME ZONE 'UTC' AS now
        FROM ${schema}."AiQuota" WHERE id = ${key}`;
      if (!row) throw new Error('AI quota row is missing');
      const now = row.now.getTime();
      return waits(row.requests.map(date => date.getTime()), recentFeatureRequests(row.featureRequests, now), row.blockedUntil, now);
    },
    async reserve(priority, feature) {
      if (limits.features && !feature) throw new Error('AI feature is required');
      return prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM ${schema}."AiQuota" WHERE id = ${key} FOR UPDATE`;
        const row = await tx.aiQuota.findUniqueOrThrow({ where: { id: key } });
        const [time] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
        const now = time!.now.getTime();
        const timestamps = row.requests.map(date => date.getTime()).filter(timestamp => timestamp > now - aiBudgetDayMs);
        const entries = recentFeatureRequests(row.featureRequests, now);
        const before = waits(timestamps, entries, row.blockedUntil, now);
        if (before[priority] > 0 || (feature && (before.features?.[feature] ?? 0) > 0)) {
          return { admitted: false, waits: before };
        }

        timestamps.push(now);
        if (limits.features && feature) entries.push({ feature, at: now });
        await tx.aiQuota.update({ where: { id: key }, data: {
          requests: timestamps.map(timestamp => new Date(timestamp)), featureRequests: entries,
        } });
        return { admitted: true, waits: waits(timestamps, entries, row.blockedUntil, now) };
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
