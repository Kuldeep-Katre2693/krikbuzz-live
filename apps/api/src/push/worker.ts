import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { sqlSchema } from '../lib/prisma.ts';
import type { PushTransport } from './transport.ts';

const attempts = 3;
const batch = 4;

export function createWicketPushWorker(prisma: PrismaClient, send: PushTransport) {
  const schema = sqlSchema(prisma);

  async function runOnce() {
    // Consume the wicket and materialize recipient jobs in a single statement.
    // A crash rolls back both operations. Existing subscriptions only receive future wickets.
    await prisma.$executeRaw`
      WITH selected AS (
        SELECT "ballId" FROM ${schema}."WicketPush" ORDER BY "expiresAt"
        FOR UPDATE SKIP LOCKED LIMIT ${batch}::int
      ), removed AS (
        DELETE FROM ${schema}."WicketPush" job USING selected
        WHERE job."ballId" = selected."ballId"
        RETURNING job."ballId", job."expiresAt"
      )
      INSERT INTO ${schema}."WicketPushDelivery" ("ballId", "subscriptionId", "expiresAt", "availableAt")
      SELECT removed."ballId", subscription.id, removed."expiresAt", statement_timestamp() AT TIME ZONE 'UTC'
      FROM removed
      JOIN ${schema}."Ball" ball ON ball.id = removed."ballId"
      JOIN ${schema}."PushSubscription" subscription ON subscription."matchId" = ball."matchId"
      WHERE removed."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
        AND subscription."createdAt" <= ball."createdAt"
        AND (subscription."expiresAt" IS NULL OR subscription."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC'))
      ON CONFLICT DO NOTHING
    `;
    await prisma.$executeRaw`
      DELETE FROM ${schema}."WicketPushDelivery" job USING (
        SELECT "ballId", "subscriptionId" FROM ${schema}."WicketPushDelivery"
        WHERE "expiresAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY "expiresAt" FOR UPDATE SKIP LOCKED LIMIT 100
      ) stale WHERE job."ballId" = stale."ballId" AND job."subscriptionId" = stale."subscriptionId"
    `;
    const leaseToken = randomUUID();
    const jobs = await prisma.$transaction(async tx => {
      const claimed = await tx.$executeRaw`
        WITH selected AS (
          SELECT "ballId", "subscriptionId"
          FROM ${schema}."WicketPushDelivery"
          WHERE "availableAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
            AND "expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
            AND attempts < ${attempts}::int
          ORDER BY "availableAt", "ballId", "subscriptionId"
          FOR UPDATE SKIP LOCKED LIMIT ${batch}::int
        )
        UPDATE ${schema}."WicketPushDelivery" job
        SET "leaseToken" = ${leaseToken}, attempts = attempts + 1,
            "availableAt" = (statement_timestamp() AT TIME ZONE 'UTC') + interval '20 seconds'
        FROM selected WHERE job."ballId" = selected."ballId" AND job."subscriptionId" = selected."subscriptionId"
      `;
      return claimed ? tx.wicketPushDelivery.findMany({
        where: { leaseToken },
        include: { subscription: true, ball: { include: { innings: { include: { battingTeam: true } }, dismissedPlayer: true } } },
      }) : [];
    });
    await Promise.all(jobs.map(async ({ ball, subscription, expiresAt, attempts: attempt }) => {
      const owned = { ballId: ball.id, subscriptionId: subscription.id, leaseToken };
      const ttl = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
      const payload = JSON.stringify({
        type: 'wicket', matchId: ball.matchId, seq: ball.seq, battingTeam: ball.innings.battingTeam.name,
        dismissedPlayer: ball.dismissedPlayer?.name ?? null, scoreRuns: ball.scoreRuns, scoreWickets: ball.scoreWickets,
        over: ball.over, ballInOver: ball.ballInOver, expiresAt: expiresAt.getTime(),
      });
      const status = ttl > 0 && (!subscription.expiresAt || subscription.expiresAt.getTime() > Date.now())
        ? await send(subscription, payload, ttl).catch(() => 503) : 400;
      if (status === 404 || status === 410) {
        await prisma.pushSubscription.deleteMany({
          where: { id: subscription.id, p256dh: subscription.p256dh, auth: subscription.auth },
        });
      }
      const next = new Date(Date.now() + 5000 * 2 ** (attempt - 1));
      if ((status === 429 || status >= 500) && attempt < attempts && next < expiresAt) {
        await prisma.wicketPushDelivery.updateMany({ where: owned, data: { leaseToken: null, availableAt: next } });
      } else await prisma.wicketPushDelivery.deleteMany({ where: owned });
    }));
    return jobs.length;
  }

  return { runOnce };
}

export function startWicketPushWorker(worker: ReturnType<typeof createWicketPushWorker>) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function tick() {
    let delay = 1000;
    try {
      if (await worker.runOnce()) delay = 50;
    } catch {
      delay = 5000;
      console.warn('Wicket push worker tick failed.');
    }
    if (!stopped) timer = setTimeout(() => { pending = tick(); }, delay);
  }
  let pending = tick();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await pending;
    },
  };
}
