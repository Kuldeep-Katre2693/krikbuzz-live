import { once } from 'node:events';
import { maxBallHistoryPage, submitPredictionSchema } from '@krikbuzz/shared';
import { json, Router } from 'express';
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
    const since = Math.min(Number(raw ?? 0), 2_147_483_647);
    const { before, limit } = request.query;
    const integer = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
    if (before !== undefined && (!integer(before) || Number(before) < 1 || limit === undefined)) {
      throw new HttpError(400, 'before must be a positive sequence used with limit');
    }
    if (limit !== undefined && (!integer(limit) || Number(limit) < 1 || Number(limit) > maxBallHistoryPage)) {
      throw new HttpError(400, `limit must be from 1 to ${maxBallHistoryPage}`);
    }
    if (limit !== undefined) {
      response.json({ balls: await matches.balls(request.params.id, since,
        { limit: Number(limit), through: before === undefined ? undefined : Math.min(Number(before) - 1, 2_147_483_647) }) });
      return;
    }
    const disconnected = new AbortController();
    response.once('close', () => disconnected.abort());
    response.type('json');
    let separator = '{"balls":[';
    try {
      for await (const page of matches.ballHistory(request.params.id, since, disconnected.signal)) {
        if (!response.write(separator + JSON.stringify(page).slice(1, -1))) {
          await once(response, 'drain', { signal: disconnected.signal });
        }
        separator = ',';
      }
      if (!disconnected.signal.aborted) response.end((separator === ',' ? '' : separator) + ']}');
    } catch (error) {
      if (!disconnected.signal.aborted) throw error;
    }
  });

  router.get('/:id/scorecard', async (request, response) => {
    response.json(await matches.scorecard(request.params.id));
  });

  router.post<{ id: string }>('/:id/simulate', requireAuthentication(auth), requireRole('admin'), async (request, response) => {
    response.status(201).json({ ball: await matches.simulate(request.params.id) });
  });

  router.get('/:id/prediction-window', async (request, response) => {
    response.json(await matches.predictions.window(request.params.id));
  });

  router.get('/:id/leaderboard', async (request, response) => {
    response.json(await matches.predictions.leaderboard(request.params.id));
  });

  const authenticatedFan = [requireAuthentication(auth), requireRole('fan')];
  router.get<{ id: string }>('/:id/predictions/me', ...authenticatedFan, async (request, response) => {
    response.json({ predictions: await matches.predictions.own(request.params.id, response.locals.user!.id) });
  });

  router.post<{ id: string }>('/:id/predictions', ...authenticatedFan, json({ limit: '8kb' }), async (request, response) => {
    const result = submitPredictionSchema.safeParse(request.body);
    if (!result.success) throw new HttpError(400, 'Invalid prediction details');
    const prediction = await matches.predictions.submit(request.params.id, response.locals.user!.id, result.data);
    response.status(201).json({ prediction });
  });

  return router;
}
