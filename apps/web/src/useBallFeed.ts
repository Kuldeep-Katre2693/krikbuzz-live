import {
  ballEventSchema, chatEventSchema, matchAiEventSchema, predictionEventSchema,
  type BallEvent, type ChatMessage, type Leaderboard, type MatchAiEvent, type PredictionWindow,
} from '@krikbuzz/shared';
import { useEffect, useState } from 'react';
import { mergeChatMessages } from './chatApi';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';

export function useBallFeed(matchId: string | null) {
  const [state, setState] = useState<ConnectionState>('disconnected');
  const [recentBalls, setRecentBalls] = useState<BallEvent[]>([]);
  const [aiUpdates, setAiUpdates] = useState<MatchAiEvent[]>([]);
  const [leaderboard, setLeaderboard] = useState<Leaderboard | null>(null);
  const [windowUpdate, setWindowUpdate] = useState<PredictionWindow | null>(null);
  const [connections, setConnections] = useState(0);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    let active = true;
    let cursor = 0;
    let attempts = 0;
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let stable: ReturnType<typeof setTimeout>;

    function connect() {
      if (!active || !matchId) return;
      setState(attempts === 0 ? 'connecting' : 'reconnecting');
      const url = new URL('/ws', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({ matchId, since: String(cursor) }).toString();
      const connection = new WebSocket(url);
      socket = connection;

      connection.onopen = () => {
        if (!active) return;
        setState('connected');
        setConnections(count => count + 1);
        stable = setTimeout(() => { attempts = 0; }, 5000);
      };
      connection.onmessage = ({ data }) => {
        if (!active) return;
        try {
          const message: unknown = JSON.parse(String(data));
          if (message && typeof message === 'object' && 'type' in message
            && typeof message.type === 'string' && message.type !== 'ball') {
            if (message.type === 'commentary' || message.type === 'innings-summary') {
              const event = matchAiEventSchema.safeParse(message);
              if (event.success && event.data.matchId === matchId) {
                setAiUpdates(previous => [...previous, event.data].slice(-40));
              }
              return;
            }
            if (message.type === 'chat') {
              const event = chatEventSchema.safeParse(message);
              if (event.success && event.data.matchId === matchId) {
                const chat = { ...event.data.message, matchId };
                setChatMessages(previous => mergeChatMessages(previous, [chat]));
              }
              return;
            }
            const event = predictionEventSchema.safeParse(message);
            if (event.success && event.data.matchId === matchId) {
              if (event.data.type === 'leaderboard') setLeaderboard(event.data);
              if (event.data.type === 'prediction-window') setWindowUpdate(event.data);
            }
            return;
          }
          const ball = ballEventSchema.parse(message);
          if (ball.matchId !== matchId) throw new Error('Unexpected match');
          if (ball.seq <= cursor) return;
          if (ball.seq !== cursor + 1) throw new Error('Missing delivery');
          setRecentBalls(previous => [...previous, ball].slice(-12));
          cursor = ball.seq;
        } catch {
          setState('error');
          connection.close(4000, 'Replay required');
        }
      };
      connection.onerror = () => { if (active) setState('error'); };
      connection.onclose = () => {
        clearTimeout(stable);
        if (!active) return;
        setState(current => current === 'error' ? current : 'disconnected');
        const backoff = Math.min(15_000, 500 * 2 ** Math.min(attempts, 5));
        attempts++;
        retry = setTimeout(connect, backoff * (0.5 + Math.random() * 0.5));
      };
    }

    // Deferring the first connection lets StrictMode's setup/cleanup probe cancel it.
    setRecentBalls([]);
    setAiUpdates([]);
    setLeaderboard(null);
    setWindowUpdate(null);
    setChatMessages([]);
    setState(matchId ? 'connecting' : 'disconnected');
    retry = setTimeout(connect, 0);
    return () => {
      active = false;
      clearTimeout(retry);
      clearTimeout(stable);
      socket?.close();
    };
  }, [matchId]);

  return { state, lastBall: recentBalls.at(-1), recentBalls, aiUpdates, leaderboard, windowUpdate, connections, chatMessages };
}
