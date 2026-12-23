import { randomUUID } from 'node:crypto';
import { commentaryEventSchema, summaryEventSchema, type MatchAiEvent, type MatchAiSnapshot } from '@krikbuzz/shared';
import type { AiJob, PrismaClient } from '../generated/prisma/client.ts';
import { HttpError } from '../lib/http-error.ts';
import { sqlSchema } from '../lib/prisma.ts';
import { createCricketStats } from '../services/cricket-stats.ts';
import type { MatchAi } from './grounding.ts';
import { AiProviderError } from './provider.ts';

const pendingStatuses = ['PENDING', 'PROCESSING', 'RETRY'] as const;
const jobOutput = { status: true, generatedAt: true, lines: true } as const;
type JobOutput = Pick<AiJob, keyof typeof jobOutput>;

export function commentaryAvailability(job: JobOutput | null): MatchAiSnapshot['commentary'][number]['state'] {
  if (job?.status === 'COMPLETED') return 'complete';
  return job?.status === 'UNAVAILABLE' || job?.status === 'RETRY' ? 'unavailable' : 'pending';
}

export function commentaryResult(matchId: string, ballSeq: number, job: JobOutput | null) {
  if (job?.status !== 'COMPLETED' || !job.generatedAt) return null;
  return commentaryEventSchema.parse({
    type: 'commentary', matchId, ballSeq, text: job.lines[0], generatedAt: job.generatedAt.toISOString(),
  });
}

function summaryResult(labels: {
  matchId: string; cycleId: string; cycleNumber: number; innings: number;
}, job: JobOutput | null) {
  if (job?.status !== 'COMPLETED' || !job.generatedAt) return null;
  return summaryEventSchema.parse({
    type: 'innings-summary', ...labels, highlights: job.lines, generatedAt: job.generatedAt.toISOString(),
  });
}

export function createAiHistory(prisma: PrismaClient) {
  return async (matchId: string, cycleNumber?: number): Promise<MatchAiSnapshot> => {
    const match = await prisma.match.findUnique({ where: { id: matchId }, select: { id: true } });
    if (!match) throw new HttpError(404, 'Match not found');
    const [balls, innings] = await Promise.all([
      prisma.ball.findMany({
        where: { matchId }, orderBy: { seq: 'desc' }, take: 20,
        select: { seq: true, commentaryJob: { select: jobOutput } },
      }),
      prisma.innings.findMany({
        where: { completed: true, cycle: { matchId, number: cycleNumber } },
        orderBy: [{ cycle: { number: 'desc' } }, { number: 'desc' }], take: 10,
        select: { number: true, cycle: { select: { id: true, number: true } }, summaryJob: { select: jobOutput } },
      }),
    ]);
    return {
      commentary: balls.map(ball => ({
        ballSeq: ball.seq, state: commentaryAvailability(ball.commentaryJob), result: commentaryResult(matchId, ball.seq, ball.commentaryJob),
      })),
      summaries: innings.map(entry => {
        const labels = { matchId, cycleId: entry.cycle.id, cycleNumber: entry.cycle.number, innings: entry.number };
        return { ...labels, state: commentaryAvailability(entry.summaryJob), result: summaryResult(labels, entry.summaryJob) };
      }),
    };
  };
}

export function createAiWorker(prisma: PrismaClient, ai: MatchAi, options: {
  publish?: (event: MatchAiEvent) => void;
  availableIn?: (feature: 'commentary' | 'summary') => number;
  retryBaseMs?: number;
  leaseMs?: number;
  clock?: () => number;
  random?: () => number;
  prioritizeLive?: boolean;
  idleWaitMs?: number;
} = {}) {
  const schema = sqlSchema(prisma);
  const stats = createCricketStats(prisma);
  const clock = options.clock ?? Date.now;
  const random = options.random ?? Math.random;
  const metrics = { completed: 0, commentary: 0, summaries: 0, failed: 0, deferred: 0, generationMs: 0, maxGenerationMs: 0 };
  let claims = 0;

  async function runOnce() {
    const commentaryWait = options.availableIn?.('commentary') ?? 0;
    const summaryWait = options.availableIn?.('summary') ?? 0;
    const wait = Math.min(commentaryWait, summaryWait);
    if (wait > 0) return { processed: false, waitMs: wait };
    const leaseToken = randomUUID();
    const leaseMs = options.leaseMs ?? 60_000;
    // Give live commentary and recent summaries three turns out of four. Keep a
    // FIFO turn so historical jobs and expired leases still have a path to run.
    const preferLive = Boolean(options.prioritizeLive && claims % 4 !== 3);
    const [job] = await prisma.$queryRaw<Pick<AiJob, 'id' | 'ballId' | 'inningsId' | 'attempts'>[]>`
      WITH candidate AS (
        SELECT id FROM ${schema}."AiJob"
        WHERE status IN ('PENDING', 'RETRY', 'PROCESSING')
          AND "availableAt" <= (statement_timestamp() AT TIME ZONE 'UTC')
          AND (("ballId" IS NOT NULL AND ${commentaryWait === 0}::boolean)
            OR ("inningsId" IS NOT NULL AND ${summaryWait === 0}::boolean))
        ORDER BY CASE
          WHEN NOT ${preferLive}::boolean THEN 2
          WHEN "inningsId" IS NOT NULL AND "createdAt" >= (statement_timestamp() AT TIME ZONE 'UTC') - interval '1 hour' THEN 0
          WHEN "ballId" IS NOT NULL AND "createdAt" >= (statement_timestamp() AT TIME ZONE 'UTC') - interval '45 seconds' THEN 1
          ELSE 2 END,
          CASE WHEN ${preferLive}::boolean AND "ballId" IS NOT NULL
            AND "createdAt" >= (statement_timestamp() AT TIME ZONE 'UTC') - interval '45 seconds' THEN "createdAt" END DESC NULLS LAST,
          "availableAt", "createdAt", id
        FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE ${schema}."AiJob" j
      SET status = 'PROCESSING', attempts = j.attempts + 1, "leaseToken" = ${leaseToken},
          "availableAt" = (statement_timestamp() AT TIME ZONE 'UTC') + ${leaseMs}::int * interval '1 millisecond'
      FROM candidate WHERE j.id = candidate.id
      RETURNING j.id, j."ballId", j."inningsId", j.attempts
    `;
    if (!job) return { processed: false, waitMs: options.idleWaitMs ?? 500 };
    claims++;
    const owned = { id: job.id, leaseToken, status: 'PROCESSING' as const };
    let event: MatchAiEvent | undefined;
    let delivery: { matchId: string; seq: number } | undefined;
    let innings: { matchId: string; cycleId: string; cycleNumber: number; innings: number } | undefined;
    const started = performance.now();
    try {
      let lines: string[];
      if (job.ballId) {
        const ball = await prisma.ball.findUniqueOrThrow({
          where: { id: job.ballId },
          select: {
            id: true, matchId: true, seq: true, runsOffBat: true, extras: true, extraType: true, isWicket: true,
            scoreRuns: true, scoreWickets: true, batter: { select: { name: true } }, bowler: { select: { name: true } },
          },
        });
        delivery = ball;
        lines = [await ai.commentary({ ...ball, batter: ball.batter.name, bowler: ball.bowler.name })];
      } else {
        const facts = await stats.summaryFacts(job.inningsId!);
        const cycle = facts.innings.cycle;
        innings = { matchId: cycle.matchId, cycleId: cycle.id, cycleNumber: cycle.number, innings: facts.innings.number };
        lines = await ai.summary({ total: facts.total, batting: facts.batting, bowling: facts.bowling });
      }
      const generatedAt = new Date(clock());
      const output = { status: 'COMPLETED' as const, generatedAt, lines };
      event = delivery ? commentaryResult(delivery.matchId, delivery.seq, output)! : summaryResult(innings!, output)!;
      const result = await prisma.aiJob.updateMany({
        where: owned, data: { ...output, leaseToken: null, lastError: null, provider: 'groq', model: ai.model },
      });
      if (!result.count) return { processed: true, waitMs: 0 };
      metrics.completed++;
      if (delivery) metrics.commentary++;
      else metrics.summaries++;
    } catch (error) {
      const failure = error instanceof AiProviderError ? error : undefined;
      const capacity = failure?.kind === 'capacity';
      if (capacity) metrics.deferred++;
      else metrics.failed++;
      const base = options.retryBaseMs ?? 1000;
      const backoff = Math.min(300_000, base * 2 ** Math.min(12, job.attempts - 1)) * (1 + random() * 0.25);
      const delay = Math.max(backoff, failure?.retryMs ?? (failure?.status === 429 ? 60_000 : 0));
      const errorCategory = failure?.status ? `http_${failure.status}` : failure?.kind ?? 'job_error';
      const terminal = failure?.kind === 'invalid_output' && job.attempts >= 4;
      const result = await prisma.aiJob.updateMany({
        where: owned,
        data: {
          status: terminal ? 'UNAVAILABLE' : 'RETRY', leaseToken: null, lastError: errorCategory,
          availableAt: new Date(clock() + delay),
          ...(capacity && { attempts: { decrement: 1 } }),
        },
      });
      event = !result.count ? undefined : delivery
        ? { type: 'commentary-unavailable', matchId: delivery.matchId, ballSeq: delivery.seq }
        : innings && { type: 'innings-summary-unavailable', ...innings };
    } finally {
      const elapsed = performance.now() - started;
      metrics.generationMs += elapsed;
      metrics.maxGenerationMs = Math.max(metrics.maxGenerationMs, elapsed);
    }
    if (event) {
      try {
        options.publish?.(event);
      } catch {
        console.error('Unable to publish committed AI event');
      }
    }
    return { processed: true, waitMs: 0 };
  }

  return {
    runOnce,
    async snapshot() {
      const { _min, _count } = await prisma.aiJob.aggregate({
        where: { status: { in: [...pendingStatuses] } }, _min: { createdAt: true }, _count: true,
      });
      return { ...metrics, pending: _count, oldestMs: _min.createdAt ? Math.max(0, clock() - _min.createdAt.getTime()) : 0 };
    },
  };
}

export function startAiWorker(worker: ReturnType<typeof createAiWorker>) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  async function tick() {
    let delay = 500;
    try {
      const result = await worker.runOnce();
      delay = Math.max(20, Math.min(60_000, result.waitMs));
    } catch {
      console.error('AI job worker tick failed');
      delay = 5000;
    }
    if (!stopped) timer = setTimeout(() => { inFlight = tick(); }, delay);
  }
  let inFlight = tick();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}
