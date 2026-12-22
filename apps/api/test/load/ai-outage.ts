import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { createMatchAi } from '../../src/ai/grounding.ts';
import { createAiWorker, startAiWorker } from '../../src/ai/jobs.ts';
import { AiProviderError } from '../../src/ai/provider.ts';
import { defaultSimulatorIntervalMs } from '../../src/config/env.ts';
import { createPrismaClient } from '../../src/lib/prisma.ts';
import { bootstrapDemo } from '../../src/services/demo.ts';
import { createMatchService } from '../../src/services/matches.ts';
import { startSimulator } from '../../src/services/simulator.ts';
import { fixtureAiProvider } from '../fixtures/match-ai.ts';

const url = process.env.WS_LOAD_DATABASE_URL;
if (!url || !new URL(url).searchParams.get('schema')?.startsWith('phase7_outage_')) {
  throw new Error('Set WS_LOAD_DATABASE_URL to a fresh migrated phase7_outage_ schema');
}
const db = createPrismaClient(url);
let unavailable = true;
let attemptsDuringOutage = 0;
const published: { seq: number; at: number }[] = [];
const recovered = new Set<number>();
const ai = createMatchAi({
  async completeJson(request) {
    await wait(150);
    if (unavailable) {
      attemptsDuringOutage++;
      throw new AiProviderError('http', 503);
    }
    return fixtureAiProvider.completeJson(request);
  },
}, 'outage-fixture');
await bootstrapDemo(db);
assert.equal(await db.ball.count(), 0);
const matches = createMatchService(db, () => ({ kind: 'legal', runs: 1 }), ball => {
  published.push({ seq: ball.seq, at: performance.now() });
});
const worker = createAiWorker(db, ai, {
  retryBaseMs: 300,
  publish: event => { if (event.type === 'commentary') recovered.add(event.ballSeq); },
});
const outageStarted = performance.now();
const active = startAiWorker(worker);
const simulator = startSimulator(matches, defaultSimulatorIntervalMs);
try {
  while (published.length < 6 && performance.now() - outageStarted < 30_000) await wait(50);
  assert.equal(published.length, 6);
  assert.equal(recovered.size, 0);
  const before = await worker.snapshot();
  assert.equal(before.pending, 6);
  const stalled = published.map(event => event.seq);
  assert.deepEqual(stalled, [1, 2, 3, 4, 5, 6]);
  const recoveredAt = performance.now();
  unavailable = false;
  while (!stalled.every(seq => recovered.has(seq)) && performance.now() - recoveredAt < 30_000) await wait(50);
  assert(stalled.every(seq => recovered.has(seq)));
  assert(published.length > stalled.length);
  console.log(JSON.stringify({
    outageMs: Math.round(recoveredAt - outageStarted), ballsDuringOutage: stalled.length,
    attemptsDuringOutage, backlogAtRecovery: before.pending, recovered: stalled.length,
    recoveryMs: Math.round(performance.now() - recoveredAt), totalBalls: published.length,
    maxIntervalMs: Math.round(Math.max(...published.slice(1).map((event, index) => event.at - published[index]!.at))),
    queueAfter: await worker.snapshot(),
  }));
} finally {
  await Promise.all([active.stop(), simulator.stop()]);
  await db.$disconnect();
}
