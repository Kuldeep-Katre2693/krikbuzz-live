import express from 'express';
import helmet from 'helmet';
import { handleError } from './middleware/error.ts';
import { authRouter } from './routes/auth.ts';
import { healthRouter } from './routes/health.ts';
import type { AuthService } from './services/auth.ts';

export function createApp(auth?: AuthService) {
  const app = express();
  app.use(helmet());
  app.use(healthRouter);
  if (auth) app.use('/api/auth', authRouter(auth));
  app.use(handleError);

  return app;
}
