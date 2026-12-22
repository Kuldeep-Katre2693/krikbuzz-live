import {
  authResponseSchema, leaderboardSchema, ownPredictionsSchema, predictionResponseSchema, predictionWindowSchema,
  type Login, type SubmitPrediction,
} from '@krikbuzz/shared';
import { api, authorization, matchPath } from './api';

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
  return predictionResponseSchema.parse(await api(`${matchPath(id)}/predictions`, {
    method: 'POST', headers: { ...authorization(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  }));
}

export async function loginFan(details: Login) {
  return authResponseSchema.parse(await api('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(details),
  }));
}
