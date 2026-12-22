import { chatHistoryQuerySchema, defaultChatHistoryLimit, submitChatSchema } from '@krikbuzz/shared';
import { json, Router } from 'express';
import { HttpError } from '../lib/http-error.ts';
import { requireAuthentication, requireRole } from '../middleware/auth.ts';
import type { AuthService } from '../services/auth.ts';
import type { ChatService } from '../services/chat.ts';

export function chatRouter(auth: AuthService, chat: ChatService) {
  const router = Router();
  router.get('/:id/chat', async (request, response) => {
    response.set('Cache-Control', 'no-store');
    const result = chatHistoryQuerySchema.safeParse(request.query);
    if (!result.success) throw new HttpError(400, 'Invalid chat history query');
    response.json(await chat.history(request.params.id, result.data.limit ?? defaultChatHistoryLimit, result.data.before));
  });
  router.post<{ id: string }>('/:id/chat', requireAuthentication(auth), requireRole('fan'), json({ limit: '8kb' }),
    async (request, response) => {
      response.set('Cache-Control', 'no-store');
      const result = submitChatSchema.safeParse(request.body);
      if (!result.success) throw new HttpError(400, 'Enter a chat message of up to 500 characters');
      const message = await chat.submit(request.params.id, response.locals.user!.id, result.data.text);
      response.status(201).json({ message });
    });
  return router;
}
