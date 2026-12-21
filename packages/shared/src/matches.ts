export const demoMatchId = 'demo';

export interface CricketScore {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

interface NamedEntity {
  id: string;
  name: string;
}

export type ExtraType = 'wide' | 'no_ball';

export interface BallEvent {
  type: 'ball';
  matchId: string;
  cycleId: string;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  batter: NamedEntity;
  bowler: NamedEntity;
  dismissedPlayer: NamedEntity | null;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isLegal: boolean;
  isWicket: boolean;
  score: CricketScore;
}

export interface MatchSummary {
  id: string;
  teams: { home: NamedEntity; away: NamedEntity };
  status: 'live' | 'completed';
  cycle: { id: string; number: number };
  innings: number;
  battingTeamId: string;
  score: CricketScore;
  target: number | null;
  latestSeq: number;
}
