import express, { type Router } from 'express';
import helmet from 'helmet';
import { extname, join } from 'node:path';
import { handleError } from './middleware/error.ts';
import { authRouter } from './routes/auth.ts';
import { chatRouter } from './routes/chat.ts';
import { healthRouter } from './routes/health.ts';
import { matchRouter } from './routes/matches.ts';
import type { AuthService } from './services/auth.ts';
import type { ChatService } from './services/chat.ts';
import type { MatchService } from './services/matches.ts';

export function createApp(auth?: AuthService, matches?: MatchService, chat?: ChatService, matchAi?: Router, {
  webDist, trustProxyHops = 0, protectAuth = false, realtimeStatus, wicketPush,
}: { webDist?: string; trustProxyHops?: number; protectAuth?: boolean;
  realtimeStatus?: () => { transport: 'local' | 'redis'; status: 'ready' | 'degraded' }; wicketPush?: Router } = {}) {
  const app = express();
  app.set('trust proxy', trustProxyHops || false);
  app.use(helmet({ contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  app.use(healthRouter);
  if (realtimeStatus) app.get('/api/realtime', (_request, response) => {
    const state = realtimeStatus();
    response.set('Cache-Control', 'no-store').status(state.status === 'ready' ? 200 : 503).json(state);
  });
  if (auth) app.use('/api/auth', authRouter(auth, protectAuth));
  if (auth && chat) app.use('/api/matches', chatRouter(auth, chat));
  if (matchAi) app.use('/api/matches', matchAi);
  if (wicketPush) app.use('/api/matches', wicketPush);
  if (auth && matches) app.use('/api/matches', matchRouter(matches, auth));
  app.use('/api', (_request, response) => { response.status(404).json({ error: 'API route not found' }); });
  app.use('/ws', (_request, response) => { response.status(426).set('Upgrade', 'websocket').end(); });
  if (webDist) {
    app.get(['/sw.js', '/manifest.webmanifest'], (request, response) => {
      const worker = request.path === '/sw.js';
      response.type(worker ? 'text/javascript' : 'application/manifest+json').set('Cache-Control', 'no-cache')
        .sendFile(join(webDist, worker ? 'sw.js' : 'manifest.webmanifest'), { cacheControl: false });
    });
    app.use('/assets', express.static(join(webDist, 'assets'), { immutable: true, maxAge: '1y', index: false, redirect: false }));
    app.use('/assets', (_request, response) => { response.sendStatus(404); });
    app.use(express.static(webDist, { index: false, redirect: false }));
    app.get('/{*path}', (request, response, next) => {
      const path = decodeURIComponent(request.path);
      if (request.get('Upgrade') || extname(path) || path.split('/').some(segment => segment.startsWith('.'))
        || !request.accepts('html')) { next(); return; }
      response.set('Cache-Control', 'no-cache').sendFile(join(webDist, 'index.html'));
    });
  }
  app.use(handleError);

  return app;
}
