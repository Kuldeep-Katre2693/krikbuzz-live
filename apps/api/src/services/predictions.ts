import {
  oversPerInnings, type Leaderboard, type Prediction, type PredictionBucket,
  type PredictionWindow, type SubmitPrediction,
} from '@krikbuzz/shared';
import { Prisma, type Ball, type PrismaClient, type RunsBucket } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { sqlSchema } from '../lib/prisma.ts';
import { predictionPoints, runsBucket } from './prediction-scoring.ts';
import { ballsPerOver } from './scoring.ts';

const storedBuckets = { '0-5': 'LOW', '6-10': 'MEDIUM', '11+': 'HIGH' } as const;
const publicBuckets = { LOW: '0-5', MEDIUM: '6-10', HIGH: '11+' } satisfies Record<RunsBucket, PredictionBucket>;

function publicPrediction(row: Prisma.PredictionGetPayload<object>): Prediction {
  return {
    id: row.id, cycleId: row.matchCycleId, innings: row.innings, over: row.over,
    bucket: publicBuckets[row.bucket], status: row.status, actualRuns: row.actualRuns,
    actualBucket: row.actualBucket ? publicBuckets[row.actualBucket] : null, points: row.points,
    createdAt: row.createdAt.toISOString(), settledAt: row.settledAt?.toISOString() ?? null,
  };
}

interface WindowState {
  matchId: string;
  asOfBallSeq: number;
  cycleId: string;
  cycleCompleted: boolean;
  innings: number;
  inningsCompleted: boolean;
  legalBalls: number;
  lastOver: number | null;
  upcomingCycleId: string | null;
}

export function predictionWindow(state: WindowState): PredictionWindow {
  const { matchId, asOfBallSeq, cycleId, innings, inningsCompleted, cycleCompleted, legalBalls, lastOver } = state;
  let target: PredictionWindow['target'] = null;
  if (!cycleCompleted) {
    if (inningsCompleted) {
      if (innings === 1) target = { innings: 2, over: 1 };
    } else {
      const currentOver = Math.floor(legalBalls / ballsPerOver) + 1;
      const over = lastOver === currentOver ? currentOver + 1 : currentOver;
      if (over <= oversPerInnings) target = { innings, over };
    }
  }
  const upcomingCycle = state.upcomingCycleId
    ? { cycleId: state.upcomingCycleId, target: { innings: 1 as const, over: 1 as const } }
    : null;
  return { matchId, asOfBallSeq, cycleId, target, upcomingCycle };
}

export function createPredictionService(prisma: PrismaClient) {
  const schema = sqlSchema(prisma);

  async function readState(db: Prisma.TransactionClient, matchId: string) {
    // One statement gives REST a consistent snapshot and uses the last persisted delivery
    // to distinguish an unstarted over from one opened by an illegal ball.
    const [state] = await db.$queryRaw<WindowState[]>`
      SELECT m.id AS "matchId", m."latestSeq" AS "asOfBallSeq", c.id AS "cycleId",
        c."completedAt" IS NOT NULL AS "cycleCompleted", c.innings,
        c.completed AS "inningsCompleted", c."legalBalls", b.over AS "lastOver", n.id AS "upcomingCycleId"
      FROM ${schema}."Match" m
      CROSS JOIN LATERAL (
        SELECT c.id, c.number, c."completedAt", i.id AS "inningsId",
          i.number AS innings, i.completed, i."legalBalls"
        FROM ${schema}."MatchCycle" c
        CROSS JOIN LATERAL (
          SELECT id, number, completed, "legalBalls" FROM ${schema}."Innings"
          WHERE "cycleId" = c.id ORDER BY number DESC LIMIT 1
        ) i
        WHERE c."matchId" = m.id ORDER BY c.number DESC LIMIT 1
      ) c
      LEFT JOIN ${schema}."MatchCycle" n ON n."matchId" = m.id AND n.number = c.number + 1
      LEFT JOIN LATERAL (
        SELECT over FROM ${schema}."Ball" WHERE "inningsId" = c."inningsId" ORDER BY seq DESC LIMIT 1
      ) b ON true
      WHERE m.id = ${matchId}
    `;
    if (!state) throw new HttpError(404, 'Match not found');
    return state;
  }

  return {
    async window(matchId: string) {
      return predictionWindow(await readState(prisma, matchId));
    },

    async submit(matchId: string, userId: string, input: SubmitPrediction) {
      try {
        return await prisma.$transaction(async tx => {
          // Share the row with other fans and conflict with delivery generation's UPDATE.
          // Read state separately so Read Committed sees whatever the generator committed.
          const [match] = await tx.$queryRaw<{ id: string }[]>`
            SELECT id FROM ${schema}."Match" WHERE id = ${matchId} FOR SHARE
          `;
          if (!match) throw new HttpError(404, 'Match not found');
          const state = await readState(tx, matchId);
          const window = predictionWindow(state);
          const cycleId = input.cycleId ?? state.cycleId;
          const upcoming = window.upcomingCycle && cycleId === window.upcomingCycle.cycleId
            ? window.upcomingCycle : null;
          if (!upcoming && cycleId !== state.cycleId) {
            throw new HttpError(409, 'Prediction window moved to a different match cycle');
          }
          if (!upcoming && (state.cycleCompleted || input.innings < state.innings
            || (input.innings === state.innings && (state.inningsCompleted || input.over <= (state.lastOver ?? 0))))) {
            throw new HttpError(409, 'Over is locked');
          }
          const target = upcoming?.target ?? window.target;
          if (target?.innings !== input.innings || target.over !== input.over) {
            throw new HttpError(400, 'Only the upcoming over is eligible');
          }
          return publicPrediction(await tx.prediction.create({
            data: {
              userId, matchCycleId: cycleId, innings: input.innings, over: input.over,
              bucket: storedBuckets[input.bucket],
            },
          }));
        }, { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 15_000 });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new HttpError(409, 'Prediction already submitted');
        }
        throw error;
      }
    },

    async own(matchId: string, userId: string) {
      if (!await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } })) {
        throw new HttpError(404, 'Match not found');
      }
      const rows = await prisma.prediction.findMany({
        where: { userId, cycle: { matchId } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 40,
      });
      return rows.map(publicPrediction);
    },

    async leaderboard(matchId: string): Promise<Leaderboard> {
      const [snapshot] = await prisma.$queryRaw<Leaderboard[]>`
        SELECT m.id AS "matchId", m."latestSeq" AS "asOfBallSeq",
          COALESCE((
            SELECT jsonb_agg(to_jsonb(ranked) ORDER BY ranked.rank)
            FROM (
              SELECT p."userId", u.name,
                row_number() OVER (ORDER BY sum(p.points) DESC,
                  count(*) FILTER (WHERE p.bucket = p."actualBucket") DESC, p."userId" COLLATE "C") AS rank,
                sum(p.points) AS "totalPoints", count(*) AS "settledPredictions",
                count(*) FILTER (WHERE p.bucket = p."actualBucket") AS "exactPredictions"
              FROM ${schema}."MatchCycle" c
              JOIN ${schema}."Prediction" p ON p."matchCycleId" = c.id AND p.status = 'SETTLED'
              JOIN ${schema}."User" u ON u.id = p."userId"
              WHERE c."matchId" = m.id
              GROUP BY p."userId", u.name
            ) ranked
          ), '[]'::jsonb) AS leaderboard
        FROM ${schema}."Match" m WHERE m.id = ${matchId}
      `;
      if (!snapshot) throw new HttpError(404, 'Match not found');
      return snapshot;
    },
  };
}

export async function settleOver(
  tx: Prisma.TransactionClient,
  schema: Prisma.Sql,
  ball: Ball,
  { cycleId, number: innings, completed }: { cycleId: string; number: number; completed: boolean },
) {
  const [played] = await tx.$queryRaw<{ runs: number }[]>`
    SELECT COALESCE(sum(b."runsOffBat" + b.extras), 0)::int AS runs
    FROM ${schema}."Ball" b
    WHERE b."inningsId" = ${ball.inningsId} AND b.over = ${ball.over}
      AND EXISTS (
        SELECT 1 FROM ${schema}."Prediction" p
        WHERE p."matchCycleId" = ${cycleId} AND p.status = 'PENDING'
          AND p.innings = ${innings} AND p.over = ${ball.over}
      )
    HAVING count(*) > 0
  `;
  let settled = 0;
  if (played) {
    const actual = runsBucket(played.runs);
    settled = await tx.$executeRaw`
      UPDATE ${schema}."Prediction"
      SET status = 'SETTLED', "actualBucket" = ${storedBuckets[actual]}::${schema}."RunsBucket",
        "actualRuns" = ${played.runs}, "settledAt" = ${ball.createdAt},
        points = CASE bucket
          WHEN 'LOW' THEN ${predictionPoints('0-5', actual)}::int
          WHEN 'MEDIUM' THEN ${predictionPoints('6-10', actual)}::int
          WHEN 'HIGH' THEN ${predictionPoints('11+', actual)}::int
        END
      WHERE "matchCycleId" = ${cycleId} AND status = 'PENDING' AND innings = ${innings} AND over = ${ball.over}
    `;
  }
  if (completed) {
    await tx.prediction.updateMany({
      where: { matchCycleId: cycleId, status: 'PENDING', ...(innings === 1 && { innings }) },
      data: { status: 'CANCELLED', settledAt: ball.createdAt },
    });
  }
  return settled > 0;
}
