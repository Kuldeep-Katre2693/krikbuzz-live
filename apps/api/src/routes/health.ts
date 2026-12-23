import { healthPath, type HealthResponse } from '@krikbuzz/shared';
import { Router } from 'express';
import { clockTime, serverClockId } from '../lib/server-clock.ts';

export const healthRouter = Router();

healthRouter.get(healthPath, (_request, response) => {
  const body: HealthResponse = { status: 'ok' };
  response.status(200).json(body);
});

healthRouter.get('/api/clock', (_request, response) => {
  const receivedAt = clockTime();
  response.set('Cache-Control', 'no-store');
  response.json({ clockId: serverClockId, receivedAt, sentAt: clockTime() });
});
