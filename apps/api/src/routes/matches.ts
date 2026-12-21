import { Router } from 'express';
import { HttpError } from '../lib/http-error.ts';
import { requireAuthentication, requireRole } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';
import type { MatchService } from '../services/matches.ts';

export function matchRouter(matches: MatchService, auth: AuthService) {
  const router = Router();
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/', async (_request, response) => {
    response.json({ matches: await matches.list() });
  });

  router.get('/:id/balls', async (request, response) => {
    const raw = request.query.since;
    if (raw !== undefined && (typeof raw !== 'string' || !/^\d+$/.test(raw)
      || !Number.isSafeInteger(Number(raw)))) {
      throw new HttpError(400, 'since must be a non-negative integer');
    }
    const since = Number(raw ?? 0);
    // A cursor beyond the PostgreSQL Int range can never have later balls.
    response.json({ balls: await matches.balls(request.params.id, Math.min(since, 2_147_483_647)) });
  });

  router.post<{ id: string }>('/:id/simulate', requireAuthentication(auth), requireRole('admin'), async (request, response) => {
    response.status(201).json({ ball: await matches.simulate(request.params.id) });
  });

  return router;
}
