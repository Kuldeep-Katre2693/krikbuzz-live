import { maxChatHistoryLimit, maxChatLength, type ChatMessage } from '@krikbuzz/shared';
import { History, MessageCircle, Send } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError, retryHint } from './api';
import { mergeChatMessages, readChat, sendChat } from './chatApi';
import { Loading, Notice, PanelHeading, SignInPrompt } from './ui';

const chatTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
type ChatPage = Awaited<ReturnType<typeof readChat>>;

export const ChatPanel = memo(function ChatPanel({ matchId, token, live, connections, onSignIn, active, canSubmit }: {
  matchId: string; token?: string; live: ChatMessage[]; connections: number; onSignIn?: () => void; active: boolean; canSubmit: boolean;
}) {
  const [saved, setSaved] = useState<ChatMessage[]>([]);
  const [page, setPage] = useState<ChatPage>();
  const [archive, setArchive] = useState<ChatPage>();
  const [loading, setLoading] = useState(true);
  const [olderLoading, setOlderLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const messages = useMemo(() => mergeChatMessages(saved, live), [saved, live]);
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const canPageLatest = Boolean(page?.nextBefore) || messages.length === maxChatHistoryLimit;
  const next = archive ? archive.nextBefore : canPageLatest ? messages[0]?.id : undefined;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setLoading(true);
    void readChat(matchId, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setPage(data);
      setSaved(previous => mergeChatMessages(previous, data.messages));
      setLoadError('');
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError('Could not load chat history.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [matchId, connections, retry, active]);

  useLayoutEffect(() => {
    if (active && !archive && pinned.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages, archive, active]);

  useLayoutEffect(() => {
    if (active && archive && scroll.current) scroll.current.scrollTop = 0;
  }, [archive, active]);

  async function older() {
    if (!next || olderLoading) return;
    setOlderLoading(true);
    setLoadError('');
    try { setArchive(await readChat(matchId, undefined, next)); }
    catch { setLoadError('Could not load older messages. Try again.'); }
    finally { setOlderLoading(false); }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || !navigator.onLine || !token || !text.trim() || pending.current) return;
    pending.current = true;
    setSending(true);
    setError('');
    try {
      const { message } = await sendChat(matchId, token, text);
      setSaved(previous => mergeChatMessages(previous, [message]));
      setText('');
    } catch (failure) {
      if (!(failure instanceof ApiError)) setError('Could not send your message. Try again.');
      else if (failure.status === 422) setError('Moderation blocked this message. Edit it and try again.');
      else if (failure.status === 429) setError(`Chat limit reached. ${retryHint(failure)}`);
      else if (failure.status === 503) setError(`Moderation is temporarily unavailable. ${retryHint(failure)}`.trim());
      else if (failure.status === 401) setError('Your session expired. Sign in again to chat.');
      else setError('Could not send your message. Try again.');
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  const shown = archive?.messages ?? messages;
  return <section className="panel" aria-labelledby="chat-title">
    <PanelHeading id="chat-title" icon={<MessageCircle size={20} />} title="Fan chat" detail="AI moderation has a limited daily allowance." />
    <div className="panel-body">
      {(next || archive) && <div className="archive-controls">
        {next && <button className="text-button" disabled={olderLoading} onClick={older}><History size={16} /> {olderLoading ? 'Loading…' : 'Older messages'}</button>}
        {archive && <button className="text-button" onClick={() => { pinned.current = true; setArchive(undefined); }}>Back to live chat</button>}
      </div>}
      {loadError && <Notice error retry={archive ? older : () => setRetry(value => value + 1)}>{loadError}</Notice>}
      {loading && !shown.length && <Loading label="Loading fan chat" />}
      {!loading && !loadError && !shown.length && <Notice>There are no messages yet. Start the conversation.</Notice>}
      {shown.length > 0 && <div className="chat-history" ref={scroll} tabIndex={0} aria-label={archive ? 'Older messages' : 'Recent messages'}
        onScroll={() => {
          const element = scroll.current!;
          if (!archive) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 56;
        }}>
        <ol className="chat-list">
          {shown.map(message => <li key={message.id}>
            <span className="avatar" aria-hidden="true">{message.user.name.slice(0, 2).toUpperCase()}</span>
            <div><div className="chat-byline"><strong>{message.user.name}</strong>
              <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{chatTime.format(new Date(message.createdAt))}</time></div>
              <p>{message.text}</p>
            </div>
          </li>)}
        </ol>
      </div>}
      {token ? <form className="message-form" onSubmit={send}>
        <label htmlFor="chat-message">Message</label>
        <div className="input-and-action">
          <input id="chat-message" placeholder="Talk about the match…" value={text} onChange={event => setText(event.target.value)}
            maxLength={maxChatLength} readOnly={sending} aria-describedby="chat-length" required />
          <button className="button button-primary" disabled={!canSubmit || sending || !text.trim()}>{sending ? 'Sending…' : 'Send'} <Send size={16} aria-hidden="true" /></button>
        </div>
        <small id="chat-length">{text.length}/{maxChatLength} characters</small>
      </form> : <SignInPrompt onSignIn={onSignIn} action="Sign in to join the conversation." />}
      {error && <Notice error>{error}</Notice>}
    </div>
  </section>;
});
