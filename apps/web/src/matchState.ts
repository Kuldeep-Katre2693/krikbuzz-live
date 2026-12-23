import { ballsPerOver, oversPerInnings, type BallEvent, type MatchSummary } from '@krikbuzz/shared';

export const inningsBallLimit = oversPerInnings * ballsPerOver;

export function inningsComplete(match: MatchSummary) {
  return match.status === 'completed' || match.score.legalBalls >= inningsBallLimit ||
    match.score.wickets >= 10 || (match.target !== null && match.score.runs >= match.target);
}

export function applyBall(match: MatchSummary, ball: BallEvent): MatchSummary {
  if (ball.seq <= match.latestSeq) return match;
  const newCycle = match.cycle.id !== ball.cycleId;
  const firstInningsScore = ball.innings === 1 ? undefined
    : match.innings === 1 ? match.score : match.firstInningsScore;
  const target = ball.innings === 1 ? null : firstInningsScore ? firstInningsScore.runs + 1 : match.target;
  const next: MatchSummary = {
    ...match, firstInningsScore, target, innings: ball.innings,
    battingTeamId: ball.innings === 1 ? match.teams.home.id : match.teams.away.id,
    cycle: newCycle ? { id: ball.cycleId, number: match.cycle.number + 1 } : match.cycle,
    score: ball.score, latestSeq: ball.seq, status: 'live',
  };
  return next.innings === 2 && inningsComplete(next) ? { ...next, status: 'completed' } : next;
}

export function deliveryOutcome(ball: BallEvent) {
  if (ball.isWicket) return { label: 'W', description: 'Wicket', tone: 'wicket' };
  if (ball.extraType === 'wide') return { label: 'WD', description: 'Wide', tone: 'extra' };
  if (ball.extraType === 'no_ball') return {
    label: ball.runsOffBat ? `NB+${ball.runsOffBat}` : 'NB', description: `No-ball, ${ball.totalRuns} total runs`, tone: 'extra',
  };
  return { label: String(ball.runsOffBat), description: ball.runsOffBat === 0 ? 'Dot ball' :
    `${ball.runsOffBat} ${ball.runsOffBat === 1 ? 'run' : 'runs'}`, tone: [4, 6].includes(ball.runsOffBat) ? 'boundary' : 'normal' };
}

export function deliveryText(ball: BallEvent) {
  if (ball.isWicket) return `${ball.bowler.name} bowls ${ball.dismissedPlayer?.name ?? ball.batter.name}.`;
  if (ball.extraType === 'wide') return `Wide from ${ball.bowler.name}. ${ball.extras} extra.`;
  if (ball.extraType === 'no_ball') return `No-ball from ${ball.bowler.name}. ${ball.runsOffBat} off the bat, ${ball.extras} extra.`;
  if (!ball.runsOffBat) return `${ball.batter.name} plays a dot ball.`;
  return `${ball.batter.name} scores ${deliveryOutcome(ball).description}.`;
}
