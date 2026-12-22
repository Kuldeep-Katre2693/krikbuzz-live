import { maxChatLength, type ChatMessage } from '@krikbuzz/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from './api';
import { mergeChatMessages, readChat, sendChat } from './chatApi';

const chatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

export function ChatPanel({ matchId, token, live, connections }: {
  matchId: string;
  token?: string;
  live: ChatMessage[];
  connections: number;
}) {
  const [saved, setSaved] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const messages = mergeChatMessages(saved, live);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void readChat(matchId, controller.signal).then(({ messages }) => {
      if (!controller.signal.aborted) setSaved(previous => mergeChatMessages(previous, messages));
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError('Unable to load chat history.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [matchId, connections, retry]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !text.trim() || sending) return;
    setSending(true);
    setError('');
    try {
      const { message } = await sendChat(matchId, token, text);
      setSaved(previous => mergeChatMessages(previous, [message]));
      setText('');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 429 && failure.retryAfterSeconds !== undefined) {
        setError(`Chat limit reached. Try again in ${failure.retryAfterSeconds} seconds.`);
      } else if (failure instanceof ApiError && failure.status === 401) {
        setError('Sign in again to send a message.');
      } else {
        setError(failure instanceof ApiError ? failure.message : 'Unable to send your message.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="chat-heading">
      <h2 id="chat-heading">Fan chat</h2>
      {loading && <p aria-live="polite">Loading chat history…</p>}
      {loadError && <p>{loadError} <button onClick={() => setRetry(value => value + 1)}>Retry</button></p>}
      {!loading && !loadError && messages.length === 0 && <p>No messages yet.</p>}
      {messages.length > 0 && (
        <ol aria-label="Recent chat messages">
          {messages.map(message => (
            <li key={message.id}>
              <strong>{message.user.name}</strong>{' '}
              <time dateTime={message.createdAt}>{chatTime.format(new Date(message.createdAt))}</time>
              <p>{message.text}</p>
            </li>
          ))}
        </ol>
      )}
      {token ? (
        <form onSubmit={send}>
          <label htmlFor="chat-message">Message</label>
          <input id="chat-message" value={text} onChange={event => setText(event.target.value)}
            maxLength={maxChatLength} disabled={sending} aria-describedby="chat-length" required />
          <span id="chat-length">{text.length}/{maxChatLength}</span>
          <button disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send'}</button>
        </form>
      ) : <p>Sign in with a fan account above to chat.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
