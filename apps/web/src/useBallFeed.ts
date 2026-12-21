import { ballEventSchema, type BallEvent } from '@krikbuzz/shared';
import { useEffect, useState } from 'react';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';

export function useBallFeed(matchId: string | null) {
  const [state, setState] = useState<ConnectionState>('disconnected');
  const [lastBall, setLastBall] = useState<BallEvent | null>(null);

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
        stable = setTimeout(() => { attempts = 0; }, 5000);
      };
      connection.onmessage = ({ data }) => {
        if (!active) return;
        try {
          const message: unknown = JSON.parse(String(data));
          if (message && typeof message === 'object' && 'type' in message
            && typeof message.type === 'string' && message.type !== 'ball') return;
          const ball = ballEventSchema.parse(message);
          if (ball.matchId !== matchId) throw new Error('Unexpected match');
          if (ball.seq <= cursor) return;
          if (ball.seq !== cursor + 1) throw new Error('Missing delivery');
          setLastBall(ball);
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
    setLastBall(null);
    setState(matchId ? 'connecting' : 'disconnected');
    retry = setTimeout(connect, 0);
    return () => {
      active = false;
      clearTimeout(retry);
      clearTimeout(stable);
      socket?.close();
    };
  }, [matchId]);

  return { state, lastBall };
}
