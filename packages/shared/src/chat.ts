import { z } from 'zod';

export const maxChatLength = 500;
export const defaultChatHistoryLimit = 50;
export const maxChatHistoryLimit = 100;

export const submitChatSchema = z.strictObject({ text: z.string().trim().min(1).max(maxChatLength) });
export const chatHistoryQuerySchema = z.strictObject({
  limit: z.string().regex(/^\d{1,3}$/).transform(Number)
    .pipe(z.int().min(1).max(maxChatHistoryLimit)).optional(),
  before: z.string().min(1).max(128).optional(),
});
const chatContentSchema = z.object({
  id: z.string(),
  user: z.object({ id: z.string(), name: z.string() }),
  text: z.string(),
  createdAt: z.iso.datetime(),
});
export const chatMessageSchema = chatContentSchema.extend({ matchId: z.string() });
export const chatResponseSchema = z.object({ message: chatMessageSchema });
export const chatHistorySchema = z.object({
  messages: z.array(chatMessageSchema),
  nextBefore: z.string().nullable(),
});
export const chatEventSchema = z.object({
  type: z.literal('chat'), matchId: z.string(), message: chatContentSchema,
});

export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ChatEvent = z.infer<typeof chatEventSchema>;
