import {
  leaderboardSchema, ownPredictionsSchema, predictionResponseSchema, predictionWindowSchema,
  type SubmitPrediction,
} from '@krikbuzz/shared';
import { api, authorization, matchPath, postJson } from './api';

export async function readLeaderboard(id: string, signal?: AbortSignal) {
  return leaderboardSchema.parse(await api(`${matchPath(id)}/leaderboard`, { signal }));
}

export async function readPredictionWindow(id: string, signal?: AbortSignal) {
  return predictionWindowSchema.parse(await api(`${matchPath(id)}/prediction-window`, { signal }));
}

export async function readOwnPredictions(id: string, token: string, signal?: AbortSignal) {
  return ownPredictionsSchema.parse(await api(`${matchPath(id)}/predictions/me`, {
    signal, headers: authorization(token),
  }));
}

export async function submitPrediction(id: string, token: string, input: SubmitPrediction) {
  return predictionResponseSchema.parse(await postJson(`${matchPath(id)}/predictions`, input, token));
}
