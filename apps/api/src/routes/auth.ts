import { loginSchema, signupSchema } from '@krikbuzz/shared';
import { json, Router } from 'express';
import { HttpError } from '../lib/http-error.ts';
import { createAuthAbuseProtection } from '../middleware/auth-abuse.ts';
import { requireAuthentication } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';

export function authRouter(auth: AuthService, protect = false) {
  const router = Router();
  const guard = protect ? createAuthAbuseProtection() : undefined;
  const body = json({ limit: '8kb' });
  const publicWrite = guard ? [guard.reserve, body] : [body];
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/signup', ...publicWrite, async (request, response) => {
    const result = signupSchema.safeParse(request.body);
    if (!result.success) {
      throw new HttpError(400, 'Invalid signup details');
    }
    const signup = () => auth.signup(result.data);
    response.status(201).json(await (guard ? guard.run(signup) : signup()));
  });

  router.post('/login', ...publicWrite, async (request, response) => {
    const result = loginSchema.safeParse(request.body);
    if (!result.success) {
      throw new HttpError(400, 'Invalid login details');
    }
    const login = () => auth.login(result.data);
    response.json(await (guard ? guard.run(login) : login()));
  });

  router.get('/me', requireAuthentication(auth), (_request, response) => {
    response.json(response.locals.user);
  });

  return router;
}
