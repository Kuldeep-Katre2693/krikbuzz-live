import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { leaderboardSchema, predictionEventSchema, predictionResponseSchema, type BallEvent, type PredictionEvent } from '@krikbuzz/shared';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.ts';
import { defaultSimulatorIntervalMs, loadEnvironment } from '../src/config/env.ts';
import { createPrismaClient, sqlSchema } from '../src/lib/prisma.ts';
import { attachBallHub } from '../src/realtime/hub.ts';
import { createAuthService } from '../src/services/auth.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import { hashPassword } from '../src/services/passwords.ts';
import { settleOver } from '../src/services/predictions.ts';
import type { Outcome } from '../src/services/scoring.ts';
import { prismaUsers } from '../src/services/users.ts';

loadEnvironment();
const databaseUrl = process.env.TEST_DATABASE_URL;
const directUrl = process.env.TEST_DATABASE_URL_UNPOOLED || databaseUrl;
const migrations = new URL('../prisma/migrations/', import.meta.url);
const path = '/api/matches/demo';
const opening = { innings: 1, over: 1, bucket: '0-5' };
const dot = { kind: 'legal', runs: 0 } as const;

describe.skipIf(!databaseUrl)('PostgreSQL prediction integration', () => {
  const schema = `prediction_test_${randomUUID().replaceAll('-', '')}`;
  const secret = randomBytes(32).toString('base64');
  let sql: Client;
  let schemaCreated = false;
  let fixtureUrl: string;
  let prisma: ReturnType<typeof createPrismaClient>;
  let matches: ReturnType<typeof createMatchService>;
  let api: ReturnType<typeof request>;
  let tokens: string[];
  let cycleId: string;
  let firstInningsId: string;
  let outcome: Outcome;

  const submit = (payload: object = opening, fan = 0, matchPath = path) =>
    api.post(`${matchPath}/predictions`).auth(tokens[fan]!, { type: 'bearer' }).send(payload);
  const window = (status = 200) => api.get(`${path}/prediction-window`).expect(status);
  const own = (fan = 0) => api.get(`${path}/predictions/me`).auth(tokens[fan]!, { type: 'bearer' }).expect(200);
  const leaderboard = async () => {
    const { body } = await api.get(`${path}/leaderboard`).expect(200);
    const snapshot = leaderboardSchema.parse(body);
    expect(body).toEqual(snapshot);
    return snapshot;
  };
  const simulate = () => matches.simulate('demo');
  const notify = vi.fn<(ball: BallEvent, updates: Parameters<ReturnType<typeof attachBallHub>['publishPredictions']>[1]) => void>();

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    fixtureUrl = url.toString();
    sql = new Client({ connectionString: directUrl, connectionTimeoutMillis: 15_000 });
    await sql.connect();
    await sql.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    await sql.query(`SET search_path TO "${schema}"`);
    for (const entry of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      await sql.query(await readFile(new URL(`${entry.name}/migration.sql`, migrations), 'utf8'));
    }
    prisma = createPrismaClient(fixtureUrl);
    await bootstrapDemo(prisma);
    matches = createMatchService(prisma, () => outcome, notify);
    const auth = createAuthService(prismaUsers(prisma), secret);
    api = request(createApp(auth, matches));
    const password = 'fixture-prediction-password';
    const passwordHash = await hashPassword(password);
    const users = ['a', 'b', 'c', 'd', 'admin'].map(name => ({
      id: `user-${name}`, email: `${name}@example.test`, name: name.toUpperCase(), passwordHash,
      role: name === 'admin' ? 'admin' as const : 'fan' as const,
    }));
    await prisma.user.createMany({ data: users });
    tokens = await Promise.all(users.map(async ({ email }) => (await auth.login({ email, password })).token));
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma?.$disconnect();
      if (schemaCreated) await sql.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await sql?.end();
    }
  }, 30_000);

  beforeEach(async () => {
    outcome = dot;
    notify.mockReset();
    // Everything in this UUID-named schema belongs to this suite.
    await prisma.prediction.deleteMany();
    const previous = await prisma.matchCycle.findFirstOrThrow({ where: { matchId: 'demo' }, orderBy: { number: 'desc' } });
    const cycle = await prisma.matchCycle.create({
      data: {
        matchId: 'demo', number: previous.number + 1,
        innings: { create: { number: 1, battingTeamId: 'nagpur-strikers' } },
      },
    });
    cycleId = cycle.id;
    firstInningsId = (await prisma.innings.findFirstOrThrow({ where: { cycleId } })).id;
  }, 20_000);

  test('accepts authentic fans, keeps picks private, and rejects missing and invalid auth and the admin role', async () => {
    await api.post(`${path}/predictions`).send(opening).expect(401);
    await api.post(`${path}/predictions`).auth('invalid', { type: 'bearer' }).send(opening).expect(401);
    await submit(opening, 4).expect(403);
    await api.get(`${path}/predictions/me`).expect(401);
    expect((await window()).body).toMatchObject({ matchId: 'demo', cycleId, target: { innings: 1, over: 1 } });
    const { body } = await submit().expect(201);
    expect(body.prediction).toMatchObject({
      cycleId, innings: 1, over: 1, bucket: '0-5', status: 'PENDING',
      actualBucket: null, actualRuns: null, points: 0, settledAt: null,
    });
    expect(await prisma.prediction.findFirstOrThrow()).toMatchObject({ userId: 'user-a' });
    expect((await own()).body).toEqual({ predictions: [body.prediction] });
    expect((await own(1)).body).toEqual({ predictions: [] });
    expect((await leaderboard()).leaderboard).toEqual([]);
  }, 25_000);

  test('validates match, integer ranges, buckets, request fields and reachable targets', async () => {
    const unknown = '/api/matches/unknown';
    await submit(opening, 0, unknown).expect(404);
    await api.get(`${unknown}/prediction-window`).expect(404);
    await api.get(`${unknown}/leaderboard`).expect(404);
    await Promise.all([
      { bucket: '5-10' }, { innings: 0 }, { innings: 3 }, { innings: '1' }, { over: 0 },
      { over: 21 }, { over: 1.5 }, { over: 3 }, { innings: 2 }, { userId: 'user-d', points: 100 },
    ].map(fields => submit({ ...opening, ...fields }).expect(400)));
    expect(await prisma.prediction.count()).toBe(0);
  }, 25_000);

  test('rejects duplicate edits and accepts only one of concurrent submissions', async () => {
    await submit().expect(201);
    await submit({ ...opening, bucket: '11+' }).expect(409);
    const responses = await Promise.all(Array.from({ length: 4 }, () => submit(opening, 1)));
    expect(responses.map(response => response.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await prisma.prediction.count()).toBe(2);
    expect((await own()).body.predictions[0].bucket).toBe('0-5');
  }, 25_000);

  test.each<Outcome>([dot, { kind: 'wide' }, { kind: 'no_ball', runs: 0 }])(
    'locks the opening over after a $kind and opens the next over', async next => {
      await submit().expect(201);
      outcome = next;
      const ball = await simulate();
      expect(ball).toMatchObject({ over: 1, ballInOver: 1, score: { legalBalls: Number(next.kind === 'legal') } });
      await submit(opening, 1).expect(409);
      expect((await window()).body.target).toEqual({ innings: 1, over: 2 });
      await submit({ ...opening, over: 2 }, 1).expect(201);
    }, 25_000,
  );

  async function waitForLock(query: () => Promise<boolean>) {
    const end = performance.now() + 7000;
    while (performance.now() < end) {
      if (await query()) return;
      await wait(20);
    }
    throw new Error('Expected PostgreSQL lock waiter was not observed');
  }

  test.each(['Prediction', 'Ball'] as const)(
    'locks prediction versus delivery when %s reaches INSERT first', async table => {
      const key = randomInt(1_000_000, 2_000_000_000);
      const predictionsFirst = table === 'Prediction';
      const pause = predictionsFirst
        ? `IF NEW."userId" = 'user-a' THEN PERFORM pg_advisory_xact_lock(${key}); END IF;`
        : `PERFORM pg_advisory_xact_lock(${key});`;
      await sql.query(`CREATE FUNCTION pause_insert() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ${pause} RETURN NEW; END $$`);
      await sql.query(`CREATE TRIGGER pause_insert BEFORE INSERT ON "${table}"
        FOR EACH ROW EXECUTE FUNCTION pause_insert()`);
      await sql.query('SELECT pg_advisory_lock($1::bigint)', [key]);
      let delivery: ReturnType<typeof simulate> | undefined;
      const beginPrediction = async () => submit();
      let predictionResult: ReturnType<typeof beginPrediction> | undefined;
      try {
        if (predictionsFirst) predictionResult = beginPrediction();
        else delivery = simulate();
        let winnerPid = 0;
        await waitForLock(async () => {
          const { rows } = await sql.query<{ pid: number }>(
            "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND NOT granted", [key],
          );
          winnerPid = rows[0]?.pid ?? 0;
          return Boolean(winnerPid);
        });
        if (predictionsFirst) {
          await submit(opening, 1).expect(201);
          delivery = simulate();
        } else {
          predictionResult = beginPrediction();
        }
        await waitForLock(async () => {
          const { rowCount } = await sql.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [winnerPid]);
          return Boolean(rowCount);
        });
      } finally {
        await sql.query('SELECT pg_advisory_unlock($1::bigint)', [key]);
        await Promise.allSettled([predictionResult, delivery]);
        await sql.query(`DROP TRIGGER pause_insert ON "${table}"`);
        await sql.query('DROP FUNCTION pause_insert()');
      }
      expect((await predictionResult)?.status).toBe(predictionsFirst ? 201 : 409);
      expect((await delivery)?.over).toBe(1);
      expect(await prisma.prediction.count()).toBe(predictionsFirst ? 2 : 0);
    }, 30_000,
  );

  test('includes extras, waits for six legal balls, and ranks exact, adjacent and tied results', async () => {
    await Promise.all([
      submit().expect(201), submit({ ...opening, bucket: '6-10' }, 1).expect(201),
      submit({ ...opening, bucket: '11+' }, 2).expect(201),
    ]);
    outcome = { kind: 'wide' };
    await simulate();
    outcome = { kind: 'no_ball', runs: 2 };
    await simulate();
    outcome = { kind: 'legal', runs: 1 };
    for (let i = 0; i < 5; i++) await simulate();
    expect(await prisma.prediction.count({ where: { status: 'PENDING' } })).toBe(3);
    expect((await leaderboard()).leaderboard).toEqual([]);
    const end = await simulate();
    expect(end).toMatchObject({ over: 1, ballInOver: 6, score: { legalBalls: 6, runs: 10 } });
    expect((await own()).body.predictions[0]).toMatchObject({ status: 'SETTLED', actualRuns: 10, actualBucket: '6-10' });
    expect((await leaderboard()).leaderboard).toEqual([
      { userId: 'user-b', name: 'B', rank: 1, totalPoints: 10, settledPredictions: 1, exactPredictions: 1 },
      { userId: 'user-a', name: 'A', rank: 2, totalPoints: 3, settledPredictions: 1, exactPredictions: 0 },
      { userId: 'user-c', name: 'C', rank: 3, totalPoints: 3, settledPredictions: 1, exactPredictions: 0 },
    ]);
    expect((await window()).body.target).toEqual({ innings: 1, over: 2 });
    await submit(opening, 3).expect(409);
    const ball = await prisma.ball.findUniqueOrThrow({ where: { matchId_seq: { matchId: 'demo', seq: end.seq } } });
    const retry = () => prisma.$transaction(tx => settleOver(tx, sqlSchema(prisma), ball, {
      cycleId, number: 1, completed: false,
    }));
    expect(await Promise.all([retry(), retry()])).toEqual([false, false]);
    expect((await leaderboard()).leaderboard.map(row => row.totalPoints)).toEqual([10, 3, 3]);
  }, 40_000);

  test('settles an all-out partial over and cancels an unplayed over, then opens the chase', async () => {
    await submit({ ...opening, bucket: '11+' }).expect(201);
    await prisma.innings.update({ where: { id: firstInningsId }, data: { wickets: 9, striker: 11 } });
    outcome = { kind: 'legal', runs: 1 };
    await simulate();
    await submit({ ...opening, over: 2 }, 1).expect(201);
    outcome = { kind: 'wicket' };
    await simulate();
    expect((await own()).body.predictions[0]).toMatchObject({ status: 'SETTLED', actualRuns: 1, points: 0 });
    expect((await own(1)).body.predictions[0]).toMatchObject({ status: 'CANCELLED', actualRuns: null, points: 0 });
    expect((await leaderboard()).leaderboard).toEqual([
      { userId: 'user-a', name: 'A', rank: 1, totalPoints: 0, settledPredictions: 1, exactPredictions: 0 },
    ]);
    expect((await window()).body.target).toEqual({ innings: 2, over: 1 });
    await submit({ ...opening, innings: 2 }).expect(201);
    outcome = { kind: 'no_ball', runs: 1 };
    expect(await simulate()).toMatchObject({ innings: 2, over: 1, score: { legalBalls: 0, runs: 2 } });
    expect((await own()).body.predictions[0]).toMatchObject({ status: 'SETTLED', actualRuns: 2, points: 10 });
    expect((await window()).body.target).toBeNull();
    await submit({ ...opening, innings: 2, over: 2 }).expect(409);
  }, 40_000);

  test('accepts and settles the twentieth over and persists cumulative points after rollover', async () => {
    await submit(opening).expect(201);
    for (let i = 0; i < 6; i++) await simulate();
    await prisma.innings.update({ where: { id: firstInningsId }, data: { legalBalls: 114 } });
    expect((await window()).body.target).toEqual({ innings: 1, over: 20 });
    await submit({ ...opening, over: 20 }).expect(201);
    const first = await simulate();
    expect(first).toMatchObject({ over: 20, ballInOver: 1 });
    expect((await window()).body.target).toBeNull();
    await submit({ ...opening, over: 20 }, 1).expect(409);
    for (let i = 0; i < 5; i++) await simulate();
    expect((await own()).body.predictions[0]).toMatchObject({ over: 20, status: 'SETTLED', actualRuns: 0 });
    await submit({ ...opening, innings: 2 }).expect(201);
    outcome = { kind: 'legal', runs: 1 };
    const last = await simulate();
    expect(last.cycleId).toBe(cycleId);
    expect((await leaderboard()).leaderboard[0]).toMatchObject({ totalPoints: 30, settledPredictions: 3 });
    outcome = dot;
    const rollover = await simulate();
    expect(rollover).toMatchObject({ seq: last.seq + 1, innings: 1, over: 1 });
    expect(rollover.cycleId).not.toBe(cycleId);
    await submit({ ...opening, over: 2, cycleId }).expect(409);
    await submit({ ...opening, over: 2, cycleId: rollover.cycleId }).expect(201);
    const positions = (await own()).body.predictions;
    expect(positions).toHaveLength(4);
    expect(positions[0]).toMatchObject({ status: 'PENDING', cycleId: rollover.cycleId });
    expect((await leaderboard()).leaderboard[0]).toMatchObject({ totalPoints: 30, settledPredictions: 3 });
  }, 60_000);

  test('lets the same fan predict the same innings and over in consecutive cycles', async () => {
    await simulate();
    const secondOver = { ...opening, over: 2 };
    await submit(secondOver).expect(201);
    await prisma.innings.update({ where: { id: firstInningsId }, data: { wickets: 9, striker: 11 } });
    outcome = { kind: 'wicket' };
    await simulate();
    outcome = { kind: 'legal', runs: 1 };
    await simulate();
    const rollover = await simulate();
    await submit({ ...secondOver, cycleId }).expect(409);
    await submit({ ...secondOver, cycleId: rollover.cycleId }).expect(201);
    expect((await own()).body.predictions.map((row: { status: string }) => row.status)).toEqual(['PENDING', 'CANCELLED']);
  }, 40_000);

  test.each<Outcome>([{ kind: 'wide' }, { kind: 'no_ball', runs: 0 }])(
    'reserves the opener during the chase and locks it on a rollover $kind', async illegal => {
      await submit(opening).expect(201);
      for (let i = 0; i < 6; i++) await simulate();
      expect((await window()).body.upcomingCycle).toBeNull();
      await prisma.innings.update({ where: { id: firstInningsId }, data: { wickets: 9, striker: 11 } });
      outcome = { kind: 'wicket' };
      const endOfFirst = await simulate();
      const beforeChase = (await window()).body;
      const upcomingId = beforeChase.upcomingCycle.cycleId as string;
      expect(upcomingId).not.toBe(cycleId);
      expect(beforeChase).toEqual({
        matchId: 'demo', asOfBallSeq: endOfFirst.seq, cycleId, target: { innings: 2, over: 1 },
        upcomingCycle: { cycleId: upcomingId, target: { innings: 1, over: 1 } },
      });
      expect(notify.mock.lastCall?.[1].window).toEqual(beforeChase);
      expect((await matches.list())[0]).toMatchObject({ cycle: { id: cycleId }, latestSeq: endOfFirst.seq });
      expect(await prisma.innings.count({ where: { cycleId: upcomingId } })).toBe(0);
      await submit({ ...opening, cycleId: upcomingId, over: 2 }).expect(400);
      await submit(opening, 1).expect(409);
      const { body } = await submit({ ...opening, cycleId: upcomingId }).expect(201);
      expect(body.prediction).toMatchObject({ cycleId: upcomingId, status: 'PENDING' });
      expect(await prisma.prediction.findUniqueOrThrow({ where: { id: body.prediction.id } }))
        .toMatchObject({ matchCycleId: upcomingId });

      outcome = dot;
      await simulate();
      const chasing = (await window()).body;
      expect(chasing.target).toEqual({ innings: 2, over: 2 });
      expect(chasing.upcomingCycle).toEqual(beforeChase.upcomingCycle);
      await submit({ ...opening, innings: 2, over: 2 }, 1).expect(201);
      outcome = { kind: 'legal', runs: 1 };
      const last = await simulate();
      expect((await window()).body).toMatchObject({ cycleId, target: null, upcomingCycle: beforeChase.upcomingCycle });
      expect((await matches.list())[0]).toMatchObject({ status: 'completed', cycle: { id: cycleId } });
      expect((await own(1)).body.predictions[0]).toMatchObject({ cycleId, status: 'CANCELLED' });
      expect((await own()).body.predictions[0]).toMatchObject({ cycleId: upcomingId, status: 'PENDING' });
      expect((await leaderboard()).leaderboard[0]).toMatchObject({ totalPoints: 10, settledPredictions: 1 });

      outcome = illegal;
      const first = await matches.simulateAutomatically(defaultSimulatorIntervalMs);
      expect(first).toMatchObject({
        seq: last.seq + 1, cycleId: upcomingId, innings: 1, over: 1, ballInOver: 1,
        isLegal: false, score: { legalBalls: 0 },
      });
      expect((await window()).body).toMatchObject({ cycleId: upcomingId, target: { innings: 1, over: 2 }, upcomingCycle: null });
      await submit({ ...opening, cycleId: upcomingId }, 2).expect(409);
      await submit({ ...opening, over: 2, cycleId }, 2).expect(409);
      expect(await prisma.prediction.count({ where: { userId: 'user-c' } })).toBe(0);
      expect((await leaderboard()).leaderboard[0]).toMatchObject({ totalPoints: 10, settledPredictions: 1 });

      outcome = dot;
      for (let i = 0; i < 6; i++) await simulate();
      expect((await own()).body.predictions[0]).toMatchObject({ cycleId: upcomingId, status: 'SETTLED', actualRuns: 1 });
      expect((await leaderboard()).leaderboard[0]).toMatchObject({ totalPoints: 20, settledPredictions: 2 });
      // Make the automatic slot available for the other parameterized fixture.
      await prisma.match.update({ where: { id: 'demo' }, data: { nextAutoAt: null } });
    }, 45_000,
  );

  test('startup reserves a cycle for a pre-existing chase and preserves the reservation on restart', async () => {
    await prisma.innings.update({ where: { id: firstInningsId }, data: { completed: true } });
    await prisma.innings.create({
      data: { cycleId, number: 2, battingTeamId: 'mumbai-blazers', legalBalls: 7, target: 12 },
    });
    const prior = (await window()).body;
    expect(prior.upcomingCycle).toBeNull();
    await bootstrapDemo(prisma);
    const reserved = (await window()).body;
    expect(reserved.upcomingCycle).toMatchObject({ cycleId: expect.any(String), target: { innings: 1, over: 1 } });
    expect(reserved.asOfBallSeq).toBe(prior.asOfBallSeq);
    await submit({ ...opening, cycleId: reserved.upcomingCycle.cycleId }).expect(201);
    await bootstrapDemo(prisma);
    expect((await window()).body).toEqual(reserved);
    expect((await own()).body.predictions[0]).toMatchObject({ cycleId: reserved.upcomingCycle.cycleId, status: 'PENDING' });
  }, 25_000);

  async function startApi() {
    const db = createPrismaClient(fixtureUrl);
    const service = createMatchService(db, () => outcome, (ball, updates) => {
      notify(ball, updates);
      hub.publish(ball);
      hub.publishPredictions(ball.matchId, updates);
    });
    const server = createServer(createApp(createAuthService(prismaUsers(db), secret), service));
    const hub = attachBallHub(server, service, { readLeaderboard: service.predictions.leaderboard });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test address');
    const origin = `127.0.0.1:${address.port}`;
    return {
      service, origin, api: request(`http://${origin}`),
      async stop() {
        await hub.close();
        await new Promise<void>(resolve => server.close(() => resolve()));
        await db.$disconnect();
      },
    };
  }

  test('rolls back settlement without publishing, then emits committed snapshots without advancing the cursor', async () => {
    await submit().expect(201);
    for (let i = 0; i < 5; i++) await simulate();
    const running = await startApi();
    const before = (await window()).body.asOfBallSeq;
    const messages: (BallEvent | PredictionEvent)[] = [];
    const socket = new WebSocket(`ws://${running.origin}/ws?matchId=demo&since=${before}`);
    socket.on('message', raw => messages.push(JSON.parse(raw.toString())));
    try {
      await once(socket, 'open', { signal: AbortSignal.timeout(8000) });
      await sql.query(`CREATE FUNCTION fail_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'test settlement rollback'; END $$`);
      await sql.query(`CREATE TRIGGER fail_settlement AFTER UPDATE ON "Prediction"
        FOR EACH ROW EXECUTE FUNCTION fail_settlement()`);
      notify.mockClear();
      try {
        await expect(running.service.simulate('demo')).rejects.toThrow('test settlement rollback');
        expect(await running.service.latestSeq('demo')).toBe(before);
        expect((await own()).body.predictions[0]).toMatchObject({ status: 'PENDING', points: 0 });
        expect((await leaderboard()).leaderboard).toEqual([]);
        expect(notify).not.toHaveBeenCalled();
        expect(messages).toEqual([]);
      } finally {
        await sql.query('DROP TRIGGER fail_settlement ON "Prediction"');
        await sql.query('DROP FUNCTION fail_settlement()');
      }
      await running.service.simulate('demo');
      await vi.waitFor(() => expect(messages.some(event => event.type === 'leaderboard')).toBe(true), { timeout: 7000 });
      const updates = messages.filter(event => event.type !== 'ball');
      expect(updates).toEqual(updates.map(event => predictionEventSchema.parse(event)));
      expect(updates).toEqual(expect.arrayContaining([
        {
          type: 'prediction-window', matchId: 'demo', cycleId, asOfBallSeq: before + 1,
          target: { innings: 1, over: 2 }, upcomingCycle: null,
        },
        { type: 'leaderboard', ...await leaderboard() },
      ]));
      expect(updates).toHaveLength(2);
      expect(updates.every(event => !('seq' in event))).toBe(true);
      expect(await running.service.latestSeq('demo')).toBe(before + 1);
      await running.service.simulate('demo');
      await vi.waitFor(() => expect(messages.filter(event => event.type === 'ball').map(event => event.seq))
        .toEqual([before + 1, before + 2]), { timeout: 7000 });
    } finally {
      socket.terminate();
      await running.stop();
    }
  }, 45_000);

  test('recovers private state and the leaderboard after restarting the HTTP API and Prisma client', async () => {
    const first = await startApi();
    let saved: unknown;
    try {
      const result = await first.api.post(`${path}/predictions`).auth(tokens[0]!, { type: 'bearer' }).send(opening).expect(201);
      saved = predictionResponseSchema.parse(result.body).prediction;
    } finally {
      await first.stop();
    }
    const second = await startApi();
    try {
      const result = await second.api.get(`${path}/predictions/me`).auth(tokens[0]!, { type: 'bearer' }).expect(200);
      expect(result.body).toEqual({ predictions: [saved] });
      for (let i = 0; i < 6; i++) await second.service.simulate('demo');
    } finally {
      await second.stop();
    }
    const third = await startApi();
    try {
      const result = await third.api.get(`${path}/leaderboard`).expect(200);
      expect(leaderboardSchema.parse(result.body).leaderboard[0]).toMatchObject({ userId: 'user-a', totalPoints: 10 });
    } finally {
      await third.stop();
    }
  }, 45_000);
});
