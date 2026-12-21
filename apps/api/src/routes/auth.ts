import { loginSchema, signupSchema } from '@krikbuzz/shared';
import { json, Router } from 'express';
import { HttpError } from '../lib/http-error.ts';
import { requireAuthentication } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';

export function authRouter(auth: AuthService) {
  const router = Router();
  router.use(json({ limit: '8kb' }));
  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/signup', async (request, response) => {
    const result = signupSchema.safeParse(request.body);
    if (!result.success) {
      throw new HttpError(400, 'Invalid signup details');
    }
    response.status(201).json(await auth.signup(result.data));
  });

  router.post('/login', async (request, response) => {
    const result = loginSchema.safeParse(request.body);
    if (!result.success) {
      throw new HttpError(400, 'Invalid login details');
    }
    response.json(await auth.login(result.data));
  });

  router.get('/me', requireAuthentication(auth), (_request, response) => {
    response.json(response.locals.user);
  });

  return router;
}
