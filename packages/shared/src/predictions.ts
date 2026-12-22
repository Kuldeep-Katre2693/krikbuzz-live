import { z } from 'zod';
import { oversPerInnings } from './matches.js';

export const predictionBuckets = ['0-5', '6-10', '11+'] as const;
const bucketSchema = z.enum(predictionBuckets);
const targetSchema = z.object({
  innings: z.int().min(1).max(2),
  over: z.int().min(1).max(oversPerInnings),
});

export const submitPredictionSchema = z.strictObject({
  ...targetSchema.shape,
  bucket: bucketSchema,
  cycleId: z.string().min(1).max(128).optional(),
});

export const predictionSchema = targetSchema.extend({
  id: z.string(),
  cycleId: z.string(),
  bucket: bucketSchema,
  status: z.enum(['PENDING', 'SETTLED', 'CANCELLED']),
  actualBucket: bucketSchema.nullable(),
  actualRuns: z.int().nonnegative().nullable(),
  points: z.int().nonnegative(),
  createdAt: z.iso.datetime(),
  settledAt: z.iso.datetime().nullable(),
});

export const predictionResponseSchema = z.object({ prediction: predictionSchema });
export const ownPredictionsSchema = z.object({ predictions: z.array(predictionSchema) });

const matchSnapshot = z.object({ matchId: z.string(), asOfBallSeq: z.int().nonnegative() });
export const predictionWindowSchema = matchSnapshot.extend({
  cycleId: z.string(),
  target: targetSchema.nullable(),
  upcomingCycle: z.object({
    cycleId: z.string(),
    target: z.object({ innings: z.literal(1), over: z.literal(1) }),
  }).nullable(),
});

export const leaderboardSchema = matchSnapshot.extend({
  leaderboard: z.array(z.object({
    userId: z.string(),
    name: z.string(),
    rank: z.int().positive(),
    totalPoints: z.int().nonnegative(),
    settledPredictions: z.int().positive(),
    exactPredictions: z.int().nonnegative(),
  })),
});

export const predictionEventSchema = z.discriminatedUnion('type', [
  predictionWindowSchema.extend({ type: z.literal('prediction-window') }),
  leaderboardSchema.extend({ type: z.literal('leaderboard') }),
]);

export type PredictionBucket = z.infer<typeof bucketSchema>;
export type SubmitPrediction = z.infer<typeof submitPredictionSchema>;
export type Prediction = z.infer<typeof predictionSchema>;
export type PredictionWindow = z.infer<typeof predictionWindowSchema>;
export type Leaderboard = z.infer<typeof leaderboardSchema>;
export type PredictionEvent = z.infer<typeof predictionEventSchema>;
