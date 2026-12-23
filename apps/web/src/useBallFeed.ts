import {
  ballEventSchema, chatEventSchema, demoMatchId, matchAiEventSchema, predictionEventSchema,
  type BallEvent, type ChatMessage, type Leaderboard, type MatchAiEvent, type MatchSummary, type PredictionWindow,
} from '@krikbuzz/shared';
import { useCallback, useEffect, useState } from 'react';
import { mergeChatMessages } from './chatApi';
import { readBalls, readMatch } from './matchApi';
import { applyBall } from './matchState';
import { restoreMatch, saveMatch } from './offlineMatch';

export type ConnectionState = 'Connecting' | 'Live' | 'Reconnecting' | 'Offline';
const historySize = 60;

export function newer<T extends { asOfBallSeq: number }>(current: T | null, incoming: T): T {
  return current && current.asOfBallSeq >= incoming.asOfBallSeq ? current : incoming;
}

export function useBallFeed() {
  const [state, setState] = useState<ConnectionState>('Connecting');
  const [match, setMatch] = useState<MatchSummary>();
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [aiUpdates, setAiUpdates] = useState<MatchAiEvent[]>([]);
  const [leaderboard, setLeaderboard] = useState<Leaderboard | null>(null);
  const [windowUpdate, setWindowUpdate] = useState<PredictionWindow | null>(null);
  const [connections, setConnections] = useState(0);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [retryCount, setRetryCount] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<string>();
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const retryFeed = useCallback(() => setRetryCount(count => count + 1), []);

  useEffect(() => {
    const lifecycle = new AbortController();
    const { signal } = lifecycle;
    const cached = restoreMatch();
    let snapshot: MatchSummary | undefined = cached?.match;
    let recent: BallEvent[] = cached?.balls ?? [];
    let recoveringSnapshot = Boolean(cached);
    let socket: WebSocket | undefined;
    let starting = false;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout>;
    let deadline: ReturnType<typeof setTimeout>;

    function record() {
      if (!snapshot) return;
      const now = new Date().toISOString();
      setUpdatedAt(now);
      saveMatch(snapshot, recent, now);
    }

    function schedule() {
      if (signal.aborted) return;
      setState(!navigator.onLine || attempts >= 3 ? 'Offline' : 'Reconnecting');
      clearTimeout(retry);
      if (!navigator.onLine) return;
      const delay = Math.min(15_000, 500 * 2 ** Math.min(attempts++, 5));
      retry = setTimeout(start, delay * (0.75 + Math.random() * 0.25));
    }

    async function start() {
      if (signal.aborted || !navigator.onLine || socket || starting) return;
      starting = true;
      setState(attempts ? 'Reconnecting' : 'Connecting');
      try {
        if (!snapshot || attempts >= 3) {
          const request = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
          const initial = await readMatch(request);
          const history = initial.latestSeq ? await readBalls(demoMatchId, initial.latestSeq + 1, historySize, request) : [];
          if (signal.aborted) return;
          if (initial.latestSeq && history.at(-1)?.seq !== initial.latestSeq) throw new Error('Incomplete match snapshot');
          snapshot = initial;
          recent = history;
          setMatch(initial);
          setBalls(history);
          record();
          if (!navigator.onLine) return;
        }
        const url = new URL('/ws', location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.search = new URLSearchParams({ matchId: demoMatchId, since: String(snapshot.latestSeq), ready: '1' }).toString();
        const connection = new WebSocket(url);
        socket = connection;
        let replayReady = false;
        const reconnect = attempts > 0 || recoveringSnapshot;
        deadline = setTimeout(() => connection.close(), 20_000);
        connection.onmessage = ({ data }) => {
          if (!snapshot || signal.aborted || socket !== connection) return;
          try {
            const message = JSON.parse(String(data));
            if (message.matchId !== demoMatchId) return;
            if (message.type === 'ready') {
              if (message.seq !== snapshot.latestSeq) throw new Error('Replay incomplete');
              clearTimeout(deadline);
              if (!replayReady) {
                replayReady = true;
                setState('Live');
                setConnections(count => count + 1);
                attempts = 0;
                recoveringSnapshot = false;
                record();
                if (reconnect) {
                  void readMatch(AbortSignal.any([signal, AbortSignal.timeout(8000)])).then(confirmed => {
                    if (signal.aborted || socket !== connection || confirmed.latestSeq !== snapshot?.latestSeq) return;
                    snapshot = confirmed;
                    setMatch(confirmed);
                    record();
                  }).catch(() => { /* The acknowledged ordered replay still applies. */ });
                }
                if (reconnect && snapshot.latestSeq) {
                  const through = snapshot.latestSeq;
                  void readBalls(demoMatchId, through + 1, historySize, AbortSignal.any([signal, AbortSignal.timeout(8_000)]))
                    .then(history => {
                      if (signal.aborted || socket !== connection) return;
                      const saved = new Map(history.map(ball => [ball.seq, ball]));
                      setBalls(current => current.map(ball => {
                        const updated = saved.get(ball.seq);
                        return updated ? { ...ball, commentary: updated.commentary ?? ball.commentary,
                          commentaryState: updated.commentaryState ?? ball.commentaryState } : ball;
                      }));
                    }).catch(() => { /* Live events and the last saved commentary remain visible. */ });
                }
              }
              return;
            }
            if (message.type === 'ball') {
              const ball = ballEventSchema.parse(message);
              if (ball.seq <= snapshot.latestSeq) return;
              if (ball.seq !== snapshot.latestSeq + 1) throw new Error('Missing delivery');
              snapshot = applyBall(snapshot, ball);
              recent = [...recent, ball].slice(-historySize);
              setMatch(snapshot);
              setBalls(current => [...current, ball].slice(-historySize));
              record();
              return;
            }
            const ai = matchAiEventSchema.safeParse(message);
            if (ai.success) {
              const event = ai.data;
              setAiUpdates(current => [...current, event].slice(-150));
              return;
            }
            const chat = chatEventSchema.safeParse(message);
            if (chat.success) {
              const entry = { ...chat.data.message, matchId: demoMatchId };
              setChatMessages(current => mergeChatMessages(current, [entry]));
              return;
            }
            const prediction = predictionEventSchema.safeParse(message);
            if (prediction.success) {
              const event = prediction.data;
              if (event.type === 'leaderboard') setLeaderboard(current => newer(current, event));
              else setWindowUpdate(current => newer(current, event));
            }
          } catch {
            setState('Reconnecting');
            connection.close(4000, 'Replay required');
          }
        };
        connection.onerror = () => { if (!signal.aborted) setState('Reconnecting'); };
        connection.onclose = () => {
          clearTimeout(deadline);
          if (socket === connection) socket = undefined;
          schedule();
        };
      } catch {
        schedule();
      } finally {
        starting = false;
      }
    }

    function online() {
      setBrowserOnline(navigator.onLine);
      if (!socket) { clearTimeout(retry); retry = setTimeout(start, 0); }
    }
    function offline() { setBrowserOnline(false); setState('Offline'); clearTimeout(retry); socket?.close(); }
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    setMatch(cached?.match);
    setBalls(recent);
    setUpdatedAt(cached?.updatedAt);
    setAiUpdates([]);
    setState(navigator.onLine ? 'Connecting' : 'Offline');
    online();
    return () => {
      lifecycle.abort();
      clearTimeout(retry);
      clearTimeout(deadline);
      socket?.close();
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  }, [retryCount]);

  return {
    state, match, balls, aiUpdates, leaderboard, windowUpdate, connections, chatMessages, updatedAt, browserOnline,
    retry: retryFeed,
  };
}
