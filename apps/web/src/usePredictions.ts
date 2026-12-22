import type { Leaderboard, Prediction, PredictionWindow, SubmitPrediction } from '@krikbuzz/shared';
import { useEffect, useState } from 'react';
import { readLeaderboard, readOwnPredictions, readPredictionWindow, submitPrediction } from './predictionApi';

function newer<T extends { asOfBallSeq: number }>(previous: T | null, incoming: T): T {
  return previous && previous.asOfBallSeq > incoming.asOfBallSeq ? previous : incoming;
}

export function usePredictions(matchId: string, token: string | undefined, feed: {
  connections: number;
  leaderboard: Leaderboard | null;
  windowUpdate: PredictionWindow | null;
}) {
  const { connections, leaderboard, windowUpdate } = feed;
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [window, setWindow] = useState<PredictionWindow | null>(null);
  const [own, setOwn] = useState<{ token: string; predictions: Prediction[] } | null>(null);
  const [publicError, setPublicError] = useState('');
  const [privateError, setPrivateError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [refreshOwn, setRefreshOwn] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setPublicError('');
    void Promise.all([
      readLeaderboard(matchId, controller.signal).then(data => {
        if (!controller.signal.aborted) setBoard(previous => newer(previous?.matchId === matchId ? previous : null, data));
      }),
      readPredictionWindow(matchId, controller.signal).then(data => {
        if (!controller.signal.aborted) setWindow(previous => newer(previous?.matchId === matchId ? previous : null, data));
      }),
    ]).catch(() => {
      if (!controller.signal.aborted) setPublicError('Unable to load the prediction window or leaderboard.');
    });
    return () => controller.abort();
  }, [matchId, connections, refresh]);

  useEffect(() => {
    if (leaderboard?.matchId === matchId) setBoard(previous => newer(previous, leaderboard));
  }, [leaderboard, matchId]);

  useEffect(() => {
    if (windowUpdate?.matchId === matchId) setWindow(previous => newer(previous, windowUpdate));
  }, [windowUpdate, matchId]);

  useEffect(() => {
    setPrivateError('');
    if (!token) {
      setOwn(null);
      return;
    }
    const controller = new AbortController();
    void readOwnPredictions(matchId, token, controller.signal).then(({ predictions }) => {
      if (!controller.signal.aborted) setOwn({ token, predictions });
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setPrivateError(error.message);
    });
    return () => controller.abort();
  }, [matchId, token, connections, windowUpdate, refresh, refreshOwn]);

  return {
    board: board?.matchId === matchId ? board : null,
    window: window?.matchId === matchId ? window : null,
    own: own?.token === token ? own?.predictions : undefined,
    publicError,
    privateError,
    refresh: () => setRefresh(count => count + 1),
    async submit(input: SubmitPrediction) {
      if (!token) throw new Error('Sign in to predict.');
      try {
        return await submitPrediction(matchId, token, input);
      } catch (error) {
        void readPredictionWindow(matchId).then(data => {
          setWindow(previous => newer(previous, data));
        }).catch(() => setPublicError('Unable to refresh the prediction window.'));
        throw error;
      } finally {
        setRefreshOwn(count => count + 1);
      }
    },
  };
}
