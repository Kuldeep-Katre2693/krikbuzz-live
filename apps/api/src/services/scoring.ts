import { oversPerInnings, type CricketScore, type ExtraType } from '@krikbuzz/shared';

export const ballsPerOver = 6;
const maxLegalBalls = oversPerInnings * ballsPerOver;
const maxWickets = 10;

const batRuns = [0, 1, 2, 3, 4, 6] as const;

export type Outcome =
  | { kind: 'legal'; runs: typeof batRuns[number] }
  | { kind: 'wicket' }
  | { kind: 'wide' }
  | { kind: 'no_ball'; runs: typeof batRuns[number] };

interface InningsState {
  runs: number;
  wickets: number;
  legalBalls: number;
  striker: number;
  nonStriker: number;
  target: number | null;
  completed: boolean;
  freeHit: boolean;
}

export function cricketScore(runs: number, wickets: number, legalBalls: number): CricketScore {
  return {
    runs, wickets, legalBalls,
    overs: `${Math.floor(legalBalls / ballsPerOver)}.${legalBalls % ballsPerOver}`,
    runRate: legalBalls === 0 ? 0 : Math.round(runs * 600 / legalBalls) / 100,
  };
}

export function scoreDelivery(state: InningsState, outcome: Outcome) {
  if (state.completed) throw new Error('Innings is complete');
  if ('runs' in outcome && !batRuns.includes(outcome.runs)) throw new Error('Invalid bat runs');
  if (state.freeHit && outcome.kind === 'wicket') throw new Error('Bowled is invalid on a free hit');

  const extraType: ExtraType | null = outcome.kind === 'wide' || outcome.kind === 'no_ball'
    ? outcome.kind : null;
  const runsOffBat = 'runs' in outcome ? outcome.runs : 0;
  const extras = extraType ? 1 : 0;
  const isLegal = extraType === null;
  const isWicket = outcome.kind === 'wicket';
  const runs = state.runs + runsOffBat + extras;
  const wickets = state.wickets + Number(isWicket);
  const legalBalls = state.legalBalls + Number(isLegal);
  const completed = wickets === maxWickets || legalBalls === maxLegalBalls
    || (state.target !== null && runs >= state.target);
  let { striker, nonStriker } = state;

  if (runsOffBat % 2 === 1) [striker, nonStriker] = [nonStriker, striker];
  if (isWicket && wickets < maxWickets) striker = wickets + 2;
  if (isLegal && legalBalls % ballsPerOver === 0 && !completed) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  return {
    innings: {
      runs, wickets, legalBalls, striker, nonStriker, completed,
      freeHit: extraType === 'no_ball' || (!isLegal && state.freeHit),
    },
    delivery: {
      over: Math.floor(state.legalBalls / ballsPerOver) + 1,
      ballInOver: state.legalBalls % ballsPerOver + 1,
      runsOffBat, extras, extraType, isLegal, isWicket,
      scoreRuns: runs, scoreWickets: wickets, scoreLegalBalls: legalBalls,
    },
  };
}

export function randomOutcome(freeHit: boolean): Outcome {
  const roll = Math.random() * 100;
  if (roll < 4) return { kind: 'wide' };
  if (roll < 6) return { kind: 'no_ball', runs: 0 };
  if (roll < 12 && !freeHit) return { kind: 'wicket' };
  if (roll < 38) return { kind: 'legal', runs: 0 };
  if (roll < 69) return { kind: 'legal', runs: 1 };
  if (roll < 82) return { kind: 'legal', runs: 2 };
  if (roll < 85) return { kind: 'legal', runs: 3 };
  if (roll < 96) return { kind: 'legal', runs: 4 };
  return { kind: 'legal', runs: 6 };
}
