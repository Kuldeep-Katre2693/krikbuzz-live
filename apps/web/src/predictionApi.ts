import {
  authResponseSchema, leaderboardSchema, ownPredictionsSchema, predictionResponseSchema, predictionWindowSchema,
  type Login, type SubmitPrediction,
} from '@krikbuzz/shared';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function api(path: string, options: RequestInit = {}): Promise<unknown> {
  const response = await fetch(path, { ...options, cache: 'no-store' });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(response.status, typeof body?.error === 'string' ? body.error : 'Request failed');
  }
  return response.json();
}

const matchPath = (id: string) => `/api/matches/${encodeURIComponent(id)}`;
const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });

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
