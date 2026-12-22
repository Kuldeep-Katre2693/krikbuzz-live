import { chatHistorySchema, chatResponseSchema, maxChatHistoryLimit, type ChatMessage } from '@krikbuzz/shared';
import { api, authorization, matchPath } from './api';

export async function readChat(matchId: string, signal: AbortSignal) {
  return chatHistorySchema.parse(await api(`${matchPath(matchId)}/chat?limit=${maxChatHistoryLimit}`, { signal }));
}

export async function sendChat(matchId: string, token: string, text: string) {
  return chatResponseSchema.parse(await api(`${matchPath(matchId)}/chat`, {
    method: 'POST',
    headers: { ...authorization(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  }));
}

export function mergeChatMessages(...groups: ChatMessage[][]) {
  const unique = new Map(groups.flat().map(message => [message.id, message]));
  return [...unique.values()].sort((a, b) => (
    a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : Number(a.id > b.id))
  )).slice(-maxChatHistoryLimit);
}
