import { healthPath, type HealthResponse } from '@krikbuzz/shared';
import { Router } from 'express';

export const healthRouter = Router();

healthRouter.get(healthPath, (_request, response) => {
  const body: HealthResponse = { status: 'ok' };
  response.status(200).json(body);
});
