import type { ErrorRequestHandler } from 'express';
import { HttpError } from '../lib/http-error.ts';

export const handleError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError) {
    if (error.retryAfterSeconds !== undefined) response.set('Retry-After', String(error.retryAfterSeconds));
    response.status(error.status).json({ error: error.message });
    return;
  }

  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large') {
    const malformed = error.type === 'entity.parse.failed';
    response.status(malformed ? 400 : 413).json({
      error: malformed ? 'Invalid JSON body' : 'Request body is too large',
    });
    return;
  }

  console.error('Unhandled API error', error instanceof Error ? error.name : 'Unknown error');
  response.status(500).json({ error: 'Internal server error' });
};
