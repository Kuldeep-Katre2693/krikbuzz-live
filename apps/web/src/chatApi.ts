import { chatHistorySchema, chatResponseSchema, maxChatHistoryLimit, type ChatMessage } from '@krikbuzz/shared';
import { api, matchPath, postJson } from './api';

export async function readChat(matchId: string, signal?: AbortSignal, before?: string) {
  const query = new URLSearchParams({ limit: '30' });
  if (before) query.set('before', before);
  return chatHistorySchema.parse(await api(`${matchPath(matchId)}/chat?${query}`, { signal }));
}

export async function sendChat(matchId: string, token: string, text: string) {
  return chatResponseSchema.parse(await postJson(`${matchPath(matchId)}/chat`, { text }, token));
}

export function mergeChatMessages(...groups: ChatMessage[][]) {
  const unique = new Map(groups.flat().map(message => [message.id, message]));
  return [...unique.values()].sort((a, b) => (
    a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : Number(a.id > b.id))
  )).slice(-maxChatHistoryLimit);
}
