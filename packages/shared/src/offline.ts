import { z } from 'zod';
import { ballEventSchema, demoMatchId } from './matches.js';

const count = z.int().nonnegative();
const named = z.object({ id: z.string().min(1).max(128), name: z.string().min(1).max(120) });
const score = ballEventSchema.shape.score;
export const offlineScorecardSchema = z.object({
  cycleId: z.string().min(1).max(128), asOfBallSeq: count,
  innings: z.array(z.object({
    number: z.int().min(1).max(2), battingTeam: named, completed: z.boolean(),
    batting: z.array(named.extend({ runs: count, faced: count, fours: count, sixes: count, out: z.boolean() })).max(11),
    bowling: z.array(named.extend({ runs: count, legalBalls: count, wickets: count })).max(11),
  })).max(2),
});
export const offlineMatchSchema = z.object({
  version: z.literal(1), updatedAt: z.iso.datetime(),
  match: z.object({
    id: z.literal(demoMatchId), latestSeq: count, teams: z.object({ home: named, away: named }),
    status: z.enum(['live', 'completed']), cycle: z.object({ id: z.string().min(1).max(128), number: z.int().positive() }),
    innings: z.int().min(1).max(2), battingTeamId: z.string().min(1).max(128),
    score, target: count.nullable(), firstInningsScore: score.optional(),
  }),
  balls: z.array(ballEventSchema.omit({ deliveryTiming: true, commentary: true, commentaryState: true })).max(60),
  scorecard: offlineScorecardSchema.optional(),
}).refine(({ match, balls, updatedAt }) => Date.parse(updatedAt) <= Date.now() + 60_000
  && (balls.at(-1)?.seq ?? 0) === match.latestSeq
  && balls.every((ball, index) => ball.matchId === match.id && (!index || ball.seq === balls[index - 1]!.seq + 1))
  && (!balls.length || balls.at(-1)?.cycleId === match.cycle.id));
