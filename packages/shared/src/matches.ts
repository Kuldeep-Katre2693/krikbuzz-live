import { z } from 'zod';
import { commentaryEventSchema } from './match-ai.js';

export const demoMatchId = 'demo';
export const oversPerInnings = 20;
export const ballsPerOver = 6;
export const maxBallHistoryPage = 100;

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

const namedEntity = z.object({ id: z.string(), name: z.string() });
const count = z.int().nonnegative();

export const ballEventSchema = z.object({
  type: z.literal('ball'),
  matchId: z.string(),
  cycleId: z.string(),
  seq: z.int().positive(),
  createdAt: z.iso.datetime(),
  deliveryTiming: z.object({ clockId: z.string().min(1), committedAt: z.number(), publishedAt: z.number() }).optional(),
  innings: z.int().min(1),
  over: z.int().min(1),
  ballInOver: z.int().min(1).max(6),
  batter: namedEntity,
  bowler: namedEntity,
  dismissedPlayer: namedEntity.nullable(),
  runsOffBat: count,
  extras: count,
  extraType: z.enum(['wide', 'no_ball']).nullable(),
  totalRuns: count,
  isLegal: z.boolean(),
  isWicket: z.boolean(),
  commentary: commentaryEventSchema.optional(),
  commentaryState: z.enum(['pending', 'unavailable', 'complete']).optional(),
  score: z.object({
    runs: count,
    wickets: count,
    legalBalls: count,
    overs: z.string(),
    runRate: z.number().nonnegative(),
  }),
});

export type BallEvent = z.infer<typeof ballEventSchema>;

export interface MatchSummary {
  id: string;
  teams: { home: NamedEntity; away: NamedEntity };
  status: 'live' | 'completed';
  cycle: { id: string; number: number };
  innings: number;
  battingTeamId: string;
  score: CricketScore;
  target: number | null;
  firstInningsScore?: CricketScore;
  latestSeq: number;
}

export function formatOvers(legalBalls: number) {
  return `${Math.floor(legalBalls / ballsPerOver)}.${legalBalls % ballsPerOver}`;
}

export interface ScorecardInnings {
  number: number;
  battingTeam: NamedEntity;
  completed: boolean;
  batting: (NamedEntity & { runs: number; faced: number; fours: number; sixes: number; out: boolean })[];
  bowling: (NamedEntity & { runs: number; legalBalls: number; wickets: number })[];
}

export interface Scorecard {
  cycleId: string;
  asOfBallSeq: number;
  innings: ScorecardInnings[];
}
