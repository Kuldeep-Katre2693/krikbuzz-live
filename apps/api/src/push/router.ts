import { demoMatchId } from '@krikbuzz/shared';
import { json, Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { requireAuthentication, requireRole } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';
import { createChatRateLimit } from '../services/chat-rate-limit.ts';
import { browserSubscription, pushEndpoint } from './transport.ts';

const endpointBody = z.strictObject({ endpoint: pushEndpoint });

export function wicketPushRouter(prisma: PrismaClient, auth: AuthService, publicKey?: string) {
  const router = Router();
  const limit = createChatRateLimit(prisma, 'push');
  router.use('/:id/notifications', requireAuthentication(auth), requireRole('fan'), json({ limit: '4kb' }), (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (request.params.id !== demoMatchId) { next(new HttpError(404, 'Match not found')); return; }
    next();
  });
  router.get('/:id/notifications', (_request, response) => {
    response.json({ available: Boolean(publicKey), ...(publicKey && { publicKey }) });
  });
  router.post('/:id/notifications/status', async (request, response) => {
    const input = endpointBody.safeParse(request.body);
    if (!input.success) throw new HttpError(400, 'Invalid push subscription');
    const userId = response.locals.user!.id;
    if (!publicKey) { response.json({ enabled: false }); return; }
    const subscription = await prisma.pushSubscription.findFirst({
      where: { endpoint: input.data.endpoint, userId, matchId: demoMatchId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, select: { id: true },
    });
    response.json({ enabled: Boolean(subscription) });
  });
  router.put('/:id/notifications', async (request, response) => {
    const input = browserSubscription.safeParse(request.body);
    if (!input.success) throw new HttpError(400, 'Invalid push subscription');
    if (!publicKey) throw new HttpError(503, 'Wicket alerts are unavailable');
    const userId = response.locals.user!.id;
    await limit.reserve(userId);
    const { endpoint, keys, expirationTime } = input.data;
    const expiresAt = expirationTime ? new Date(expirationTime) : null;
    const now = new Date();
    if (expiresAt && expiresAt <= now) throw new HttpError(400, 'Push subscription has expired');
    await prisma.$transaction(async tx => {
      // Serialize registration limits for demo without blocking the simulator's row lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(82132, 4)`;
      await tx.pushSubscription.deleteMany({ where: { expiresAt: { lte: now } } });
      const existing = await tx.pushSubscription.findUnique({ where: { endpoint } });
      if (existing) {
        if (existing.userId !== userId || existing.matchId !== demoMatchId) {
          throw new HttpError(409, 'This browser subscription belongs to another account');
        }
        // If opt-out raced the update, return a retryable conflict instead of recreating it.
        if (!(await tx.pushSubscription.updateMany({ where: { id: existing.id, userId }, data: { ...keys, expiresAt } })).count) {
          throw new HttpError(409, 'The subscription changed. Try again.');
        }
        return;
      }
      if (await tx.pushSubscription.count({ where: { userId } }) >= 5
        || await tx.pushSubscription.count({ where: { matchId: demoMatchId } }) >= 250) {
        throw new HttpError(409, 'Wicket alert subscription capacity reached');
      }
      await tx.pushSubscription.create({ data: { endpoint, userId, matchId: demoMatchId, ...keys, expiresAt } });
    });
    response.status(204).end();
  });
  router.delete('/:id/notifications', async (request, response) => {
    const input = endpointBody.safeParse(request.body);
    if (!input.success) throw new HttpError(400, 'Invalid push subscription');
    const userId = response.locals.user!.id;
    await limit.reserve(userId);
    const { endpoint } = input.data;
    const own = await prisma.pushSubscription.deleteMany({ where: { userId, matchId: demoMatchId, endpoint } });
    if (!own.count && await prisma.pushSubscription.findUnique({ where: { endpoint }, select: { id: true } })) {
      throw new HttpError(409, 'This browser subscription belongs to another account');
    }
    response.status(204).end();
  });
  return router;
}
