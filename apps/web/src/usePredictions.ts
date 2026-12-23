import type { Leaderboard, Prediction, PredictionWindow, SubmitPrediction } from '@krikbuzz/shared';
import { useCallback, useEffect, useState } from 'react';
import { readLeaderboard, readOwnPredictions, readPredictionWindow, submitPrediction } from './predictionApi';
import { newer } from './useBallFeed';

export function usePredictions(matchId: string, token: string | undefined, feed: {
  connections: number; leaderboard: Leaderboard | null; windowUpdate: PredictionWindow | null;
}) {
  const { connections, leaderboard, windowUpdate } = feed;
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [window, setWindow] = useState<PredictionWindow | null>(null);
  const [own, setOwn] = useState<{ token: string; predictions: Prediction[] } | null>(null);
  const [boardError, setBoardError] = useState(false);
  const [windowError, setWindowError] = useState(false);
  const [privateError, setPrivateError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [refreshOwn, setRefreshOwn] = useState(0);
  const retry = useCallback(() => setRefresh(count => count + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readLeaderboard(matchId, signal).then(data => {
      if (!signal.aborted) { setBoard(previous => newer(previous, data)); setBoardError(false); }
    }).catch(() => { if (!signal.aborted) setBoardError(true); });
    void readPredictionWindow(matchId, signal).then(data => {
      if (!signal.aborted) { setWindow(previous => newer(previous, data)); setWindowError(false); }
    }).catch(() => { if (!signal.aborted) setWindowError(true); });
    return () => controller.abort();
  }, [matchId, connections, refresh]);

  useEffect(() => {
    if (leaderboard?.matchId === matchId) {
      setBoard(previous => newer(previous, leaderboard));
      setBoardError(false);
    }
  }, [leaderboard, matchId]);

  useEffect(() => {
    if (windowUpdate?.matchId === matchId) {
      setWindow(previous => newer(previous, windowUpdate));
      setWindowError(false);
    }
  }, [windowUpdate, matchId]);

  useEffect(() => {
    setPrivateError(false);
    if (!token) { setOwn(null); return; }
    const controller = new AbortController();
    void readOwnPredictions(matchId, token, controller.signal).then(({ predictions }) => {
      if (!controller.signal.aborted) setOwn({ token, predictions });
    }).catch(() => { if (!controller.signal.aborted) setPrivateError(true); });
    return () => controller.abort();
  }, [matchId, token, connections, windowUpdate, leaderboard, refresh, refreshOwn]);

  const submit = useCallback(async (input: SubmitPrediction) => {
    if (!token) throw new Error('Sign in to predict.');
    try {
      const { prediction } = await submitPrediction(matchId, token, input);
      setOwn(current => ({ token, predictions: [prediction, ...(current?.token === token ?
        current.predictions.filter(entry => entry.id !== prediction.id) : [])].slice(0, 40) }));
      return prediction;
    } catch (error) {
      retry();
      throw error;
    } finally {
      setRefreshOwn(count => count + 1);
    }
  }, [matchId, token, retry]);

  return { board, window, own: own?.token === token ? own?.predictions : undefined,
    boardError, windowError, privateError, retry, submit };
}
