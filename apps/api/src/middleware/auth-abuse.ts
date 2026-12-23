import type { RequestHandler } from 'express';
import { HttpError } from '../lib/http-error.ts';

export function createAuthAbuseProtection(now = Date.now) {
  const attempts = new Map<string, { count: number; expires: number }>();
  const windowMs = 60_000;
  let sweepAt = 0;
  let active = 0;

  const reserve: RequestHandler = (request, _response, next) => {
    const time = now();
    if (time >= sweepAt) {
      for (const [ip, entry] of attempts) if (entry.expires <= time) attempts.delete(ip);
      sweepAt = time + windowMs;
    }
    const ip = request.ip ?? 'unknown';
    const entry = attempts.get(ip);
    if (entry && entry.expires > time) {
      if (entry.count >= 12) throw new HttpError(429, 'Too many authentication attempts. Try again shortly.', Math.ceil((entry.expires - time) / 1000));
      entry.count++;
    } else {
      if (!entry && attempts.size >= 2048) throw new HttpError(429, 'Authentication is busy. Try again shortly.', 60);
      attempts.set(ip, { count: 1, expires: time + windowMs });
    }
    next();
  };

  return {
    reserve,
    async run<T>(work: () => Promise<T>) {
      if (active >= 2) throw new HttpError(429, 'Authentication is busy. Try again shortly.', 2);
      active++;
      try { return await work(); }
      finally { active--; }
    },
  };
}
