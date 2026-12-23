import { z } from 'zod';

export const askQuestionSchema = z.strictObject({ question: z.string().trim().min(1).max(300) });
export const askAnswerSchema = z.strictObject({ answer: z.string() });
export const aiAvailabilitySchema = z.enum(['pending', 'unavailable', 'complete']);

const addressed = z.object({ matchId: z.string() });
export const commentaryEventSchema = addressed.extend({
  type: z.literal('commentary'), ballSeq: z.int().positive(),
  text: z.string().min(1).max(240), generatedAt: z.iso.datetime(),
});
export const summaryEventSchema = addressed.extend({
  type: z.literal('innings-summary'), cycleId: z.string(), cycleNumber: z.int().positive(),
  innings: z.int().positive(), highlights: z.tuple([z.string(), z.string(), z.string()]),
  generatedAt: z.iso.datetime(),
});
export const matchAiEventSchema = z.discriminatedUnion('type', [commentaryEventSchema, summaryEventSchema,
  addressed.extend({ type: z.literal('commentary-unavailable'), ballSeq: z.int().positive() }),
  addressed.extend({ type: z.literal('innings-summary-unavailable'), cycleId: z.string(),
    cycleNumber: z.int().positive(), innings: z.int().positive() }),
]);
export const matchAiSnapshotSchema = z.object({
  backgroundAvailable: z.boolean().optional(),
  commentary: z.array(z.object({
    ballSeq: z.int().positive(), state: aiAvailabilitySchema, result: commentaryEventSchema.nullable(),
  })),
  summaries: z.array(z.object({
    cycleId: z.string(), cycleNumber: z.int().positive(), innings: z.int().positive(),
    state: aiAvailabilitySchema, result: summaryEventSchema.nullable(),
  })),
});
export type MatchAiEvent = z.infer<typeof matchAiEventSchema>;
export type MatchAiSnapshot = z.infer<typeof matchAiSnapshotSchema>;
