import {
  askAnswerSchema, matchAiSnapshotSchema, type MatchAiEvent, type MatchAiSnapshot,
} from '@krikbuzz/shared';
import { ChevronLeft, ChevronRight, Mic, Sparkles, Square, WandSparkles } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { api, ApiError, matchPath, postJson, retryHint } from './api';
import { Loading, Notice, PanelHeading, SignInPrompt } from './ui';
import { useSpeechRecognition } from './useSpeechRecognition';

const examples = ['Who is the top scorer?', 'What is the current run rate?', 'Who has taken the most wickets?'];
const questionLimit = 300;

export function useMatchAi(matchId: string, connections: number, updates: MatchAiEvent[], completedInnings: string) {
  const [snapshot, setSnapshot] = useState<MatchAiSnapshot>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void readAi(matchId, controller.signal).then(data => {
      if (!controller.signal.aborted) { setSnapshot(data); setError(false); }
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [matchId, connections, completedInnings, retry]);

  const data = useMemo(() => {
    const commentary = new Map(snapshot?.commentary.map(item => [item.ballSeq, item]));
    const summaries = new Map(snapshot?.summaries.map(item => [`${item.cycleId}/${item.innings}`, item]));
    for (const update of updates) {
      if (update.type === 'commentary' || update.type === 'commentary-unavailable') {
        if (update.type === 'commentary') commentary.set(update.ballSeq, { ballSeq: update.ballSeq, state: 'complete', result: update });
        else if (!commentary.get(update.ballSeq)?.result) commentary.set(update.ballSeq, { ballSeq: update.ballSeq, state: 'unavailable', result: null });
      } else {
        const key = `${update.cycleId}/${update.innings}`;
        if (update.type === 'innings-summary') summaries.set(key, { ...update, state: 'complete', result: update });
        else if (!summaries.get(key)?.result) summaries.set(key, { ...update, state: 'unavailable', result: null });
      }
    }
    return { commentary, summaries: [...summaries.values()].sort((a, b) => b.cycleNumber - a.cycleNumber || b.innings - a.innings).slice(0, 10) };
  }, [snapshot, updates]);
  return { ...data, backgroundAvailable: snapshot?.backgroundAvailable, loading: !snapshot && !error, error, retry: () => setRetry(value => value + 1) };
}

async function readAi(matchId: string, signal: AbortSignal, cycle?: number) {
  return matchAiSnapshotSchema.parse(await api(`${matchPath(matchId)}/ai${cycle === undefined ? '' : `?cycle=${cycle}`}`, { signal }));
}

export const AskPanel = memo(function AskPanel({ matchId, token, onSignIn, chase, canSubmit, active, question, setQuestion }: {
  matchId: string; token?: string; onSignIn?: () => void; chase: boolean; canSubmit: boolean; active: boolean;
  question: string; setQuestion: Dispatch<SetStateAction<string>>;
}) {
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const request = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const voice = useSpeechRecognition(Boolean(token && active && canSubmit && !asking), questionLimit, transcript => {
    setQuestion(previous => {
      const separator = previous && !/\s$/.test(previous) ? ' ' : '';
      if (previous.length + separator.length >= questionLimit) return previous;
      return (previous + separator + transcript).slice(0, questionLimit).replace(/[\uD800-\uDBFF]$/, '');
    });
  });
  const speaking = voice.stage !== 'idle';
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || !navigator.onLine || !token || request.current || speaking || !question.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    setAsking(true);
    setAnswer('');
    setError('');
    try {
      const result = askAnswerSchema.parse(await postJson(`${matchPath(matchId)}/ask`, { question }, token, controller.signal));
      if (!controller.signal.aborted) setAnswer(result.answer);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 429) setError(`Question limit reached. ${retryHint(failure)}`);
      else if (failure instanceof ApiError && failure.status === 503) setError(`Ask the Match is temporarily unavailable. ${retryHint(failure)}`.trim());
      else if (failure instanceof ApiError && failure.status === 401) setError('Your session expired. Sign in again to ask.');
      else setError('Could not answer your question. Try again.');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setAsking(false);
    }
  }

  return <section className="panel" aria-labelledby="ask-title">
    <PanelHeading id="ask-title" icon={<Sparkles size={20} />} title="Ask the Match" detail="Answers use stored match data. AI has a limited daily allowance." />
    <div className="panel-body">
      <div className="chips" aria-label="Suggested questions">
        {(chase ? [...examples, 'How many runs are needed?'] : examples).map(example => <button type="button" key={example}
          onClick={() => { setQuestion(example); if (token) input.current?.focus(); else onSignIn?.(); }}
          disabled={asking || (!token && !onSignIn)}>{example}</button>)}
      </div>
      {token ? <form className="message-form" onSubmit={submit}>
        <label htmlFor="match-question">Your question</label>
        <div className="input-and-action">
          <input ref={input} id="match-question" value={question} maxLength={questionLimit} readOnly={asking} required
            placeholder="Ask about a player, score or innings…" onChange={event => setQuestion(event.target.value)} />
          {voice.supported && <button type="button" className={`icon-button voice-button${speaking ? ' voice-active' : ''}`}
            aria-label={speaking ? 'Stop listening' : 'Start voice input'} aria-describedby="voice-help"
            disabled={!canSubmit || asking || voice.stage === 'starting' || voice.stage === 'stopping' || (!speaking && question.length >= questionLimit)}
            onClick={speaking ? voice.stop : voice.start}>
            {speaking ? <Square size={17} aria-hidden="true" /> : <Mic size={19} aria-hidden="true" />}
          </button>}
          <button className="button button-primary" disabled={!canSubmit || asking || speaking || !question.trim()}>{asking ? 'Checking…' : 'Ask'} <Sparkles size={16} aria-hidden="true" /></button>
        </div>
        <small id="voice-help">{voice.supported
          ? 'Voice input is available when live. Your browser may send audio to an online speech service.'
          : 'Voice input is unavailable in this browser. You can still type your question.'}</small>
        <div className="voice-status">
          <p role="status">{voice.stage === 'starting' ? 'Starting microphone…' : voice.stage === 'listening' ? 'Listening…'
            : voice.stage === 'stopping' ? 'Finishing voice input…' : voice.message}</p>
          {speaking && <button type="button" className="text-button" onClick={() => voice.cancel()}>Cancel voice input</button>}
        </div>
      </form> : <SignInPrompt onSignIn={onSignIn} action="Sign in to ask a question." />}
      {asking && <p role="status" className="muted">Checking the stored match data…</p>}
      {answer && <blockquote className="match-answer" role="status">{answer}</blockquote>}
      {error && <Notice error>{error}</Notice>}
    </div>
  </section>;
});

export function Highlights({ matchId, cycle, recent, loading, error, retry, pending, backgroundAvailable }: {
  matchId: string; cycle?: number; recent: MatchAiSnapshot['summaries']; loading: boolean;
  error: boolean; retry: () => void; pending?: { cycleId: string; innings: number }; backgroundAvailable?: boolean;
}) {
  const [selected, setSelected] = useState<number>();
  const [archive, setArchive] = useState<{ cycle: number; summaries: MatchAiSnapshot['summaries'] }>();
  const [archiveError, setArchiveError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (selected === undefined) return;
    const controller = new AbortController();
    setArchiveError(false);
    void readAi(matchId, controller.signal, selected).then(snapshot => {
      if (!controller.signal.aborted) setArchive({ cycle: selected, summaries: snapshot.summaries });
    }).catch(() => { if (!controller.signal.aborted) setArchiveError(true); });
    return () => controller.abort();
  }, [matchId, selected, revision]);

  const archived = archive?.cycle === selected ? archive?.summaries : undefined;
  const displayed = selected === undefined ? recent : archived?.map(item =>
    recent.find(entry => entry.cycleId === item.cycleId && entry.innings === item.innings && entry.result) ?? item);
  const isLoading = selected === undefined ? loading : !displayed && !archiveError;
  const awaiting = selected === undefined && pending && !recent.some(item => item.cycleId === pending.cycleId && item.innings === pending.innings);
  return <section className="panel" aria-labelledby="highlights-title">
    <PanelHeading id="highlights-title" icon={<WandSparkles size={20} />} title="Innings highlights" detail="Three saved highlights per completed innings when AI is available." />
    <div className="panel-body">
      {cycle !== undefined && (cycle > 1 || selected !== undefined) && <div className="archive-controls">
        <button className="text-button" disabled={(selected ?? cycle) <= 1}
          onClick={() => setSelected((selected ?? cycle) - 1)}><ChevronLeft size={16} /> Older cycle</button>
        <span>{selected === undefined ? 'Recent cycles' : `Cycle ${selected}`}</span>
        {selected !== undefined && <button className="text-button" onClick={() => setSelected(selected + 1 >= cycle ? undefined : selected + 1)}>
          Newer <ChevronRight size={16} /></button>}
      </div>}
      {(selected === undefined ? error : archiveError) && <Notice error retry={selected === undefined ? retry : () => setRevision(value => value + 1)}>
        Could not load saved innings highlights.
      </Notice>}
      {isLoading && <Loading label="Loading innings highlights" />}
      {awaiting && <Notice>Cycle {cycle} · Innings {pending.innings} highlights {backgroundAvailable === false ? 'unavailable' : 'pending'}.</Notice>}
      {!isLoading && !error && !archiveError && !awaiting && !displayed?.length && <Notice>No highlights yet for {selected ? `cycle ${selected}` : 'a completed innings'}.</Notice>}
      {displayed?.map(item => <article className="innings-summary" key={`${item.cycleId}/${item.innings}`}>
        <div><h3>Innings {item.innings}</h3><span>Cycle {item.cycleNumber}</span></div>
        {item.result ? <><span className="status-pill tone-positive"><Sparkles size={13} /> AI-generated</span>
          <ol>{item.result.highlights.map((line, index) => <li key={index}>{line}</li>)}</ol></>
          : <p className="muted">{item.state === 'unavailable' || backgroundAvailable === false ? 'AI highlights temporarily unavailable.' : 'AI highlights pending.'}</p>}
      </article>)}
    </div>
  </section>;
}
