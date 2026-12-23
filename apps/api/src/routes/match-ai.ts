import { askQuestionSchema } from '@krikbuzz/shared';
import { json, Router } from 'express';
import { type MatchAi } from '../ai/grounding.ts';
import { createAiHistory } from '../ai/jobs.ts';
import { AiProviderError } from '../ai/provider.ts';
import type { PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { requireAuthentication, requireRole } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';
import { createChatRateLimit } from '../services/chat-rate-limit.ts';
import { createCricketStats } from '../services/cricket-stats.ts';

export function createMatchAiRouter(prisma: PrismaClient, ai: MatchAi, auth: AuthService, backgroundAvailable?: boolean) {
  const router = Router();
  const history = createAiHistory(prisma);
  const stats = createCricketStats(prisma);
  const askLimit = createChatRateLimit(prisma, 'ask');

  router.get('/:id/ai', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    const cycle = request.query.cycle;
    if (cycle !== undefined && (typeof cycle !== 'string' || !/^[1-9]\d{0,9}$/.test(cycle) || Number(cycle) > 2_147_483_647)) {
      throw new HttpError(400, 'cycle must be a positive stored cycle number');
    }
    const snapshot = await history(request.params.id, cycle === undefined ? undefined : Number(cycle));
    response.json({ ...snapshot, backgroundAvailable });
  });
  router.post<{ id: string }>('/:id/ask', requireAuthentication(auth), requireRole('fan'), json({ limit: '4kb' }),
    async (request, response) => {
      response.set('Cache-Control', 'no-store');
      const result = askQuestionSchema.safeParse(request.body);
      if (!result.success) throw new HttpError(400, 'Enter a question of up to 300 characters');
      const matchId = request.params.id;
      if (!await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } })) {
        throw new HttpError(404, 'Match not found');
      }
      await askLimit.reserve(response.locals.user!.id);
      const intent = await ai.interpret(result.data.question).catch((error: unknown) => {
        const retry = error instanceof AiProviderError ? error.retryMs : undefined;
        throw new HttpError(503, 'Ask the Match is temporarily unavailable.', retry ? Math.ceil(retry / 1000) : undefined);
      });
      response.json({ answer: await stats.answer(matchId, intent) });
    });
  return router;
}
