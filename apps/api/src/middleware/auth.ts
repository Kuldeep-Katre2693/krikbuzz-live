import type { PublicUser, Role } from '@krikbuzz/shared';
import type { RequestHandler } from 'express';
import { HttpError } from '../lib/http-error.ts';
import type { AuthService } from '../services/auth.ts';

declare module 'express-serve-static-core' {
  interface Locals {
    user?: PublicUser;
  }
}

export function requireAuthentication(auth: AuthService): RequestHandler {
  return async (request, response, next) => {
    const token = /^Bearer ([^\s,]+)$/i.exec(request.get('authorization') ?? '')?.[1];
    if (!token) {
      throw new HttpError(401, 'Bearer token required');
    }
    response.locals.user = await auth.authenticate(token);
    next();
  };
}

export function requireRole(role: Role): RequestHandler {
  return (_request, response, next) => {
    if (!response.locals.user) {
      throw new HttpError(401, 'Bearer token required');
    }
    if (response.locals.user.role !== role) {
      throw new HttpError(403, 'Insufficient role');
    }
    next();
  };
}
