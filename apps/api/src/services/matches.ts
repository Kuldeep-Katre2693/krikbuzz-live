import { demoMatchId, type BallEvent, type MatchSummary, type PredictionWindow } from '@krikbuzz/shared';
import { commentaryAvailability, commentaryResult } from '../ai/jobs.ts';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { clockTime } from '../lib/server-clock.ts';
import { sqlSchema } from '../lib/prisma.ts';
import { wicketAlertTtlMs } from '../push/transport.ts';
import { latestInnings, readCycles, reserveNextCycle } from './cycles.ts';
import { createCricketStats } from './cricket-stats.ts';
import { createPredictionService, predictionWindow, settleOver } from './predictions.ts';
import { ballsPerOver, cricketScore, randomOutcome, scoreDelivery } from './scoring.ts';

const named = { id: true, name: true } as const;
const ballRelations = {
  batter: { select: named },
  bowler: { select: named },
  dismissedPlayer: { select: named },
  innings: { select: { cycleId: true, number: true } },
} satisfies Prisma.BallInclude;
const latestCycle = {
  ...latestInnings, where: { innings: { some: {} } }, include: { innings: { ...latestInnings, take: 2 } },
} as const;

export interface MatchCommitUpdates {
  window?: PredictionWindow;
  leaderboardChanged: boolean;
  settlementMs?: number;
  allocationMs?: number;
  transactionStartMs?: number;
  transactionMs?: number;
  committedAt?: number;
}

function ballEvent(ball: Prisma.BallGetPayload<{ include: typeof ballRelations }>): BallEvent {
  return {
    type: 'ball',
    matchId: ball.matchId,
    cycleId: ball.innings.cycleId,
    seq: ball.seq,
    createdAt: ball.createdAt.toISOString(),
    innings: ball.innings.number,
    over: ball.over,
    ballInOver: ball.ballInOver,
    batter: ball.batter,
    bowler: ball.bowler,
    dismissedPlayer: ball.dismissedPlayer,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRuns: ball.runsOffBat + ball.extras,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    score: cricketScore(ball.scoreRuns, ball.scoreWickets, ball.scoreLegalBalls),
  };
}

export function createMatchService(
  prisma: PrismaClient,
  chooseOutcome = randomOutcome,
  onCommitted?: (ball: BallEvent, updates: MatchCommitUpdates) => void,
  wicketPushEnabled = false,
) {
  const schema = sqlSchema(prisma);
  async function generate(id: string, intervalMs?: number): Promise<BallEvent | null> {
    if (id !== demoMatchId) throw new HttpError(404, 'Match not found');
    const started = performance.now();
    const committed = await prisma.$transaction(async (tx) => {
      // The UPDATE takes the match row lock. A waiting writer sees the preceding commit.
      const allocating = performance.now();
      const [match] = intervalMs === undefined
        ? await tx.match.updateManyAndReturn({ where: { id }, data: { latestSeq: { increment: 1 } } })
        : await tx.$queryRaw<{ latestSeq: number; homeTeamId: string; awayTeamId: string }[]>`
          UPDATE ${schema}."Match"
          SET "latestSeq" = "latestSeq" + 1,
              "nextAutoAt" = statement_timestamp()::timestamp + ${intervalMs}::int * interval '1 millisecond'
          WHERE id = ${id} AND ("nextAutoAt" IS NULL OR "nextAutoAt" <= statement_timestamp()::timestamp)
          RETURNING "latestSeq", "homeTeamId", "awayTeamId"
        `;
      const allocationMs = performance.now() - allocating;
      if (!match) {
        if (intervalMs !== undefined) return null;
        throw new HttpError(404, 'Match not found');
      }

      let { cycle, innings, upcoming } = await readCycles(tx, id);
      if (cycle.completedAt) {
        cycle = upcoming ?? await reserveNextCycle(tx, cycle);
        upcoming = null;
        innings = await tx.innings.create({
          data: { cycleId: cycle.id, number: 1, battingTeamId: match.homeTeamId },
        });
      } else if (innings.completed) {
        innings = await tx.innings.create({
          data: { cycleId: cycle.id, number: 2, battingTeamId: match.awayTeamId, target: innings.runs + 1 },
        });
      }

      const result = scoreDelivery(innings, chooseOutcome(innings.freeHit));
      const bowlingTeamId = innings.battingTeamId === match.homeTeamId ? match.awayTeamId : match.homeTeamId;
      // The last five players bowl four overs each in a fixed rotation.
      const players = await tx.player.findMany({
        where: { OR: [
          { teamId: innings.battingTeamId, battingOrder: innings.striker },
          { teamId: bowlingTeamId, battingOrder: 7 + (result.delivery.over - 1) % 5 },
        ] },
        select: { ...named, teamId: true },
      });
      const batter = players.find(player => player.teamId === innings.battingTeamId);
      const bowler = players.find(player => player.teamId === bowlingTeamId);
      if (!batter || !bowler) throw new Error('Demo roster is incomplete');
      const dismissedPlayerId = result.delivery.isWicket ? batter.id : null;

      await tx.innings.update({ where: { id: innings.id }, data: result.innings });
      const cycleCompleted = result.innings.completed && innings.number === 2;
      const reserve = !upcoming && (innings.number === 2 || result.innings.completed);
      if (reserve) {
        upcoming = await reserveNextCycle(tx, cycle);
      }
      if (cycleCompleted) {
        await tx.matchCycle.update({ where: { id: cycle.id }, data: { completedAt: new Date() } });
      }
      const ball = await tx.ball.create({
        data: {
          ...result.delivery, matchId: id, inningsId: innings.id, seq: match.latestSeq,
          batterId: batter.id, bowlerId: bowler.id, dismissedPlayerId,
        },
      });
      if (ball.isWicket && wicketPushEnabled) {
        await tx.wicketPush.create({ data: { ballId: ball.id, expiresAt: new Date(ball.createdAt.getTime() + wicketAlertTtlMs) } });
      }
      const overFinished = ball.isLegal && ball.ballInOver === ballsPerOver;
      const inningsFinished = result.innings.completed;
      const updates: MatchCommitUpdates = { leaderboardChanged: false, allocationMs, transactionStartMs: allocating - started };
      if (overFinished || inningsFinished) {
        const started = performance.now();
        updates.leaderboardChanged = await settleOver(tx, schema, ball, {
          cycleId: cycle.id, number: innings.number, completed: inningsFinished,
        });
        if (updates.leaderboardChanged) updates.settlementMs = performance.now() - started;
      }
      if (ball.ballInOver === 1 || overFinished || inningsFinished || reserve) {
        updates.window = predictionWindow({
          matchId: id, asOfBallSeq: ball.seq, cycleId: cycle.id, cycleCompleted,
          innings: innings.number, inningsCompleted: inningsFinished,
          legalBalls: ball.scoreLegalBalls, lastOver: ball.over, upcomingCycleId: upcoming?.id ?? null,
        });
      }
      const event = ballEvent({
        ...ball,
        batter: { id: batter.id, name: batter.name },
        bowler: { id: bowler.id, name: bowler.name },
        dismissedPlayer: dismissedPlayerId ? { id: batter.id, name: batter.name } : null,
        innings,
      });
      return { ball: event, updates };
    }, { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 15_000 });
    if (committed && onCommitted) {
      try {
        committed.updates.committedAt = clockTime();
        committed.updates.transactionMs = performance.now() - started;
        onCommitted(committed.ball, committed.updates);
      } catch {
        console.error('Unable to publish committed delivery');
      }
    }
    return committed?.ball ?? null;
  }

  async function readBalls(id: string, since: number, through?: number, take?: number, historical = false, newest = false) {
    const balls = await prisma.ball.findMany({
      where: { matchId: id, seq: { gt: since, lte: through } },
      orderBy: { seq: newest ? 'desc' : 'asc' }, take, include: {
        ...ballRelations,
        commentaryJob: historical ? { select: { status: true, lines: true, generatedAt: true } } : undefined,
      },
    });
    return (newest ? balls.reverse() : balls).map(ball => {
      const event = ballEvent(ball);
      const commentary = ball.commentaryJob && commentaryResult(id, ball.seq, ball.commentaryJob);
      if (newest) return { ...event, commentary: commentary ?? undefined, commentaryState: commentaryAvailability(ball.commentaryJob) };
      return commentary ? { ...event, commentary } : event;
    });
  }

  return {
    predictions: createPredictionService(prisma),
    scorecard: createCricketStats(prisma).scorecard,
    async latestSeq(id: string) {
      const match = await prisma.match.findUnique({ where: { id }, select: { latestSeq: true } });
      return match?.latestSeq ?? null;
    },
    ballBatch: (id: string, since: number, through: number, take: number) => readBalls(id, since, through, take),

    async *ballHistory(id: string, since: number, signal: AbortSignal) {
      const match = await prisma.match.findUnique({ where: { id }, select: { latestSeq: true } });
      if (!match) throw new HttpError(404, 'Match not found');
      let cursor = since;
      while (!signal.aborted && cursor < match.latestSeq) {
        const page = await readBalls(id, cursor, match.latestSeq, 128, true);
        if (!page.length || signal.aborted) return;
        cursor = page.at(-1)!.seq;
        yield page;
      }
    },

    async list(): Promise<MatchSummary[]> {
      // Prisma loads relations in separate queries, so use one snapshot for the summary.
      const matches = await prisma.$transaction(tx => tx.match.findMany({
        where: { id: demoMatchId },
        include: { homeTeam: { select: named }, awayTeam: { select: named }, cycles: latestCycle },
      }), { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 15_000 });

      return matches.map(match => {
        const cycle = match.cycles[0]!;
        const innings = cycle.innings[0]!;
        const first = cycle.innings[1];
        return {
          id: match.id, latestSeq: match.latestSeq,
          teams: { home: match.homeTeam, away: match.awayTeam },
          status: cycle.completedAt ? 'completed' : 'live',
          cycle: { id: cycle.id, number: cycle.number },
          innings: innings.number, battingTeamId: innings.battingTeamId, target: innings.target,
          score: cricketScore(innings.runs, innings.wickets, innings.legalBalls),
          ...(first && { firstInningsScore: cricketScore(first.runs, first.wickets, first.legalBalls) }),
        };
      });
    },

    async balls(id: string, since: number, page?: { through?: number; limit: number }): Promise<BallEvent[]> {
      const balls = await readBalls(id, since, page?.through, page?.limit, true, Boolean(page));
      if (balls.length === 0 && !await prisma.match.findUnique({ where: { id }, select: { id: true } })) {
        throw new HttpError(404, 'Match not found');
      }
      return balls;
    },

    async simulate(id: string): Promise<BallEvent> {
      const ball = await generate(id);
      if (!ball) throw new Error('Manual simulation did not allocate a delivery');
      return ball;
    },
    simulateAutomatically: (intervalMs: number) => generate(demoMatchId, intervalMs),
  };
}

export type MatchService = ReturnType<typeof createMatchService>;
