import express from 'express';
import helmet from 'helmet';
import { handleError } from './middleware/error.ts';
import { authRouter } from './routes/auth.ts';
import { healthRouter } from './routes/health.ts';
import { matchRouter } from './routes/matches.ts';
import type { AuthService } from './services/auth.ts';
import type { MatchService } from './services/matches.ts';

export function createApp(auth?: AuthService, matches?: MatchService) {
  const app = express();
  app.use(helmet());
  app.use(healthRouter);
  if (auth) app.use('/api/auth', authRouter(auth));
  if (auth && matches) app.use('/api/matches', matchRouter(matches, auth));
  app.use(handleError);

  return app;
}
