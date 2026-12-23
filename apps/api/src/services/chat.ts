import type { ChatEvent, ChatMessage } from '@krikbuzz/shared';
import type { Moderator } from '../ai/moderation.ts';
import { AiProviderError } from '../ai/provider.ts';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { createChatRateLimit } from './chat-rate-limit.ts';

const publicMessageSelect = {
  id: true, matchId: true, text: true, createdAt: true, user: { select: { id: true, name: true } },
} satisfies Prisma.ChatMessageSelect;

function publicMessage(row: Prisma.ChatMessageGetPayload<{ select: typeof publicMessageSelect }>): ChatMessage {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export function createChatService(prisma: PrismaClient, moderate: Moderator, publish?: (event: ChatEvent) => void) {
  const limiter = createChatRateLimit(prisma);

  async function requireMatch(matchId: string) {
    if (!await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } })) {
      throw new HttpError(404, 'Match not found');
    }
  }

  return {
    pruneAttempts: limiter.prune,
    async submit(matchId: string, userId: string, text: string) {
      await requireMatch(matchId);
      await limiter.reserve(userId);
      const decision = await moderate(text).catch((error: unknown) => {
        const retry = error instanceof AiProviderError ? error.retryMs : undefined;
        throw new HttpError(503, 'Chat moderation is temporarily unavailable.', retry ? Math.ceil(retry / 1000) : undefined);
      });
      if (!decision.allowed) throw new HttpError(422, 'This message was blocked by chat moderation.');

      const saved = publicMessage(await prisma.chatMessage.create({
        data: { matchId, userId, text }, select: publicMessageSelect,
      }));
      const { matchId: channel, ...message } = saved;
      try {
        publish?.({ type: 'chat', matchId: channel, message });
      } catch {
        console.error('Unable to publish committed chat message');
      }
      return saved;
    },

    async history(matchId: string, limit: number, before?: string) {
      await requireMatch(matchId);
      const cursor = before ? await prisma.chatMessage.findUnique({
        where: { id: before, matchId }, select: { id: true, createdAt: true },
      }) : null;
      if (before && !cursor) throw new HttpError(400, 'Invalid chat history cursor');
      const rows = await prisma.chatMessage.findMany({
        where: {
          matchId,
          OR: cursor ? [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ] : undefined,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1, select: publicMessageSelect,
      });
      const page = rows.slice(0, limit);
      return { nextBefore: rows.length > limit ? page.at(-1)!.id : null, messages: page.reverse().map(publicMessage) };
    },
  };
}

export type ChatService = ReturnType<typeof createChatService>;
