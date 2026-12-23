import { ballEventSchema, demoMatchId, type MatchSummary, type Scorecard } from '@krikbuzz/shared';
import { api, matchPath } from './api';

export async function readMatch(signal: AbortSignal) {
  const { matches } = await api('/api/matches', { signal }) as { matches: MatchSummary[] };
  const match = matches.find(entry => entry.id === demoMatchId);
  if (!match) throw new Error('Demo match unavailable');
  return match;
}

export async function readBalls(matchId: string, before: number, limit: number, signal?: AbortSignal) {
  const data = await api(`${matchPath(matchId)}/balls?before=${before}&limit=${limit}`, { signal }) as { balls: unknown[] };
  return data.balls.map(ball => ballEventSchema.parse(ball));
}

export async function readScorecard(matchId: string, signal: AbortSignal) {
  return await api(`${matchPath(matchId)}/scorecard`, { signal }) as Scorecard;
}
