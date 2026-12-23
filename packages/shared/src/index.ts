import { z } from 'zod';
export * from './auth.js';
export * from './matches.js';
export * from './predictions.js';
export * from './chat.js';
export * from './match-ai.js';

export const healthPath = '/api/health';

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
export { offlineMatchSchema, offlineScorecardSchema } from './offline.js';
