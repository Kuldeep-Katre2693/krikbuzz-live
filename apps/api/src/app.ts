import express, { type Router } from 'express';
import helmet from 'helmet';
import { handleError } from './middleware/error.ts';
import { authRouter } from './routes/auth.ts';
import { chatRouter } from './routes/chat.ts';
import { healthRouter } from './routes/health.ts';
import { matchRouter } from './routes/matches.ts';
import type { AuthService } from './services/auth.ts';
import type { ChatService } from './services/chat.ts';
import type { MatchService } from './services/matches.ts';

export function createApp(auth?: AuthService, matches?: MatchService, chat?: ChatService, matchAi?: Router) {
  const app = express();
  app.use(helmet());
  app.use(healthRouter);
  if (auth) app.use('/api/auth', authRouter(auth));
  if (auth && chat) app.use('/api/matches', chatRouter(auth, chat));
  if (matchAi) app.use('/api/matches', matchAi);
  if (auth && matches) app.use('/api/matches', matchRouter(matches, auth));
  app.use(handleError);

  return app;
}
