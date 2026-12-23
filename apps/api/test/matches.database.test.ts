import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { BallEvent } from '@krikbuzz/shared';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { defaultSimulatorIntervalMs, loadEnvironment } from '../src/config/env.ts';
import type { Ball } from '../src/generated/prisma/client.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { createAuthService } from '../src/services/auth.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import { hashPassword } from '../src/services/passwords.ts';
import type { Outcome } from '../src/services/scoring.ts';
import { prismaUsers } from '../src/services/users.ts';

loadEnvironment();
const databaseUrl = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_URL_UNPOOLED || databaseUrl;
const apiDirectory = fileURLToPath(new URL('../', import.meta.url));
const migrations = new URL('../prisma/migrations/', import.meta.url);
const serverPath = fileURLToPath(new URL('../src/server.ts', import.meta.url));
const ballsPath = '/api/matches/demo/balls';
const simulatePath = '/api/matches/demo/simulate';
const dot = { kind: 'legal', runs: 0 } as const;

describe.skipIf(!databaseUrl)('PostgreSQL matches integration', () => {
  const schema = `match_test_${randomUUID().replaceAll('-', '')}`;
  const secret = randomBytes(32).toString('base64');
  let fixtureUrl: string;
  let setup: ReturnType<typeof createPrismaClient> | undefined;
  let prisma: ReturnType<typeof createPrismaClient>;
  let schemaCreated = false;
  let client: ReturnType<typeof request>;
  let matches: ReturnType<typeof createMatchService>;
  let outcome: Outcome = dot;
  let fanToken: string;
  let adminToken: string;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    fixtureUrl = url.toString();
    setup = createPrismaClient(migrationUrl!);
    const migrator = new Client({ connectionString: migrationUrl, connectionTimeoutMillis: 15_000 });
    try {
      await migrator.connect();
      // Use a UUID-named schema and apply the checked-in SQL on this direct session only.
      await migrator.query(`CREATE SCHEMA "${schema}"`);
      schemaCreated = true;
      await migrator.query(`SET search_path TO "${schema}"`);
      const entries = await readdir(migrations, { withFileTypes: true });
      for (const name of entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
        await migrator.query(await readFile(new URL(`${name}/migration.sql`, migrations), 'utf8'));
      }
    } finally {
      await migrator.end();
    }

    prisma = createPrismaClient(fixtureUrl);
    await bootstrapDemo(prisma);
    await bootstrapDemo(prisma);
    matches = createMatchService(prisma, () => outcome);
    const auth = createAuthService(prismaUsers(prisma), secret);
    client = request(createApp(auth, matches));
    const password = 'fixture-match-password';
    const passwordHash = await hashPassword(password);
    await prisma.user.createMany({ data: [
      { email: 'fan@example.test', name: 'Fan Fixture', passwordHash },
      { email: 'admin@example.test', name: 'Admin Fixture', passwordHash, role: 'admin' },
    ] });
    ({ token: fanToken } = await auth.login({ email: 'fan@example.test', password }));
    ({ token: adminToken } = await auth.login({ email: 'admin@example.test', password }));
  }, 60_000);

  afterAll(async () => {
    try {
      await prisma?.$disconnect();
      if (schemaCreated) await setup?.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await setup?.$disconnect();
    }
  }, 30_000);

  test('bootstraps one demo, two fixed rosters and a public zero scoreboard', async () => {
    const response = await client.get('/api/matches').expect(200);
    expect(response.body.matches).toEqual([expect.objectContaining({
      id: 'demo', status: 'live', latestSeq: 0, innings: 1, target: null,
      teams: { home: { id: 'nagpur-strikers', name: 'Nagpur Strikers' }, away: { id: 'mumbai-blazers', name: 'Mumbai Blazers' } },
      score: { runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 },
    })]);
    expect(await prisma.player.count()).toBe(22);
    expect(await prisma.matchCycle.count()).toBe(1);
    expect((await client.get(ballsPath).expect(200)).body).toEqual({ balls: [] });
  }, 15_000);

  test('requires a bearer token and denies fans without changing sequence', async () => {
    const before = (await matches.list())[0]!.latestSeq;
    await client.post(simulatePath).expect(401);
    await client.post(simulatePath).auth(fanToken, { type: 'bearer' }).expect(403);
    expect((await matches.list())[0]!.latestSeq).toBe(before);
  }, 15_000);

  test('creates exactly one ball per admin request with increasing sequences and server scoring', async () => {
    const simulate = () => client.post(simulatePath).auth(adminToken, { type: 'bearer' })
      .send({ runsOffBat: 999, seq: 999 }).expect(201);
    const first = (await simulate()).body.ball as BallEvent;
    const second = (await simulate()).body.ball as BallEvent;
    expect(first).toMatchObject({ type: 'ball', matchId: 'demo', seq: 1, runsOffBat: 0, over: 1, ballInOver: 1 });
    expect(second).toMatchObject({ seq: 2, ballInOver: 2 });
    expect(await prisma.ball.count()).toBe(2);
  }, 20_000);

  test('PostgreSQL rejects a duplicate match sequence', async () => {
    const { id, ...ball } = await prisma.ball.findFirstOrThrow();
    await expect(prisma.ball.create({ data: { ...ball, id: `${id}-duplicate` } }))
      .rejects.toMatchObject({ code: 'P2002' });
  }, 15_000);

  test('serializes concurrent admin requests and matches replay to score and state', async () => {
    outcome = { kind: 'legal', runs: 1 };
    const before = (await matches.list())[0]!.latestSeq;
    const responses = await Promise.all(Array.from({ length: 4 }, () =>
      client.post(simulatePath).auth(adminToken, { type: 'bearer' }).expect(201)));
    expect(responses.map(response => response.body.ball.seq).sort((a, b) => a - b))
      .toEqual([before + 1, before + 2, before + 3, before + 4]);
    const replay = (await client.get(ballsPath).query({ since: before }).expect(200)).body.balls as BallEvent[];
    expect(replay.map(ball => ball.batter.id)).toEqual([
      'nagpur-strikers-1', 'nagpur-strikers-2', 'nagpur-strikers-1', 'nagpur-strikers-2',
    ]);
    expect(new Set(replay.map(ball => ball.bowler.id)).size).toBe(1);
    const summary = (await matches.list())[0]!;
    expect(summary.score).toEqual(replay.at(-1)!.score);
    expect(summary.score).toMatchObject({ runs: 4, wickets: 0, legalBalls: 6, overs: '1.0' });
  }, 30_000);

  test('replays all balls in order with a default cursor, later-only filtering, and an empty tail', async () => {
    const requests = await Promise.all([
      client.get(ballsPath).query({ since: 0 }).expect(200),
      client.get(ballsPath).expect(200),
      client.get(ballsPath).query({ since: 3 }).expect(200),
      client.get(ballsPath).query({ since: 6 }).expect(200),
      client.get(ballsPath).query({ since: 3_000_000_000 }).expect(200),
    ]);
    const all = requests[0]!.body.balls as BallEvent[];
    expect(all.map(ball => ball.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(requests.slice(1).map(response => response.body)).toEqual([
      { balls: all }, { balls: all.slice(3) }, { balls: [] }, { balls: [] },
    ]);
  }, 35_000);

  test.each(['x', '-1', '1.5', '1e3', '', '9007199254740992', '1&since=2'])(
    'rejects invalid cursor %s', async value => {
      await client.get(`${ballsPath}?since=${value}`).expect(400);
    },
  );

  test('returns bounded recent history in ascending order with exclusive paging', async () => {
    const recent = await client.get(`${ballsPath}?limit=2`).expect(200);
    expect(recent.body.balls.map((ball: BallEvent) => ball.seq)).toEqual([5, 6]);
    expect(recent.body.balls[0].commentaryState).toBe('pending');
    const previous = await client.get(`${ballsPath}?since=1&before=5&limit=2`).expect(200);
    expect(previous.body.balls.map((ball: BallEvent) => ball.seq)).toEqual([3, 4]);
    await client.get(`${ballsPath}?before=6`).expect(400);
    await client.get(`${ballsPath}?limit=101`).expect(400);
    await client.get('/api/matches/unknown/balls?limit=2').expect(404);
  });

  test('scorecard counts batting and bowling facts through one snapshot revision', async () => {
    const { body } = await client.get('/api/matches/demo/scorecard').expect(200);
    expect(body.asOfBallSeq).toBe(6);
    expect(body.innings).toEqual([expect.objectContaining({
      number: 1, completed: false, battingTeam: { id: 'nagpur-strikers', name: 'Nagpur Strikers' },
      batting: [expect.objectContaining({ name: 'Arin Deshmane', runs: 2, faced: 4, fours: 0, sixes: 0, out: false }),
        expect.objectContaining({ name: 'Kavi Nerulkar', runs: 2, faced: 2, fours: 0, sixes: 0, out: false })],
      bowling: [expect.objectContaining({ legalBalls: 6, runs: 4, wickets: 0 })],
    })]);
    await client.get('/api/matches/unknown/scorecard').expect(404);
  });

  test('returns 404 for an unknown match on replay and authorized simulation', async () => {
    await client.get('/api/matches/unknown/balls').expect(404);
    await client.post('/api/matches/unknown/simulate').auth(adminToken, { type: 'bearer' }).expect(404);
  }, 15_000);

  test('rolls into innings two and the next cycle while preserving all committed scores and seq', async () => {
    outcome = { kind: 'wicket' };
    let finalFirst: BallEvent | undefined;
    for (let wicket = 0; wicket < 10; wicket++) finalFirst = await matches.simulate('demo');
    expect(finalFirst!.score.wickets).toBe(10);
    expect(finalFirst!.dismissedPlayer).toEqual(finalFirst!.batter);

    outcome = { kind: 'legal', runs: 6 };
    const chase = await matches.simulate('demo');
    expect(chase).toMatchObject({ innings: 2, cycleId: finalFirst!.cycleId, seq: finalFirst!.seq + 1 });
    expect((await matches.list())[0]).toMatchObject({ target: finalFirst!.score.runs + 1, status: 'completed', firstInningsScore: finalFirst!.score });
    const card = await client.get('/api/matches/demo/scorecard').expect(200);
    expect(card.body.innings.map((inning: { number: number }) => inning.number)).toEqual([1, 2]);
    expect(card.body.innings[0].batting.filter((entry: { out: boolean }) => entry.out)).toHaveLength(10);

    outcome = { kind: 'wide' };
    const next = await matches.simulate('demo');
    expect(next.cycleId).not.toBe(chase.cycleId);
    expect(next).toMatchObject({ innings: 1, seq: chase.seq + 1, score: { runs: 1, wickets: 0, legalBalls: 0 } });
    expect((await matches.list())[0]).toMatchObject({ cycle: { number: 2 }, target: null, status: 'live' });
    expect(await matches.balls('demo', finalFirst!.seq - 1)).toEqual([finalFirst, chase, next]);
  }, 60_000);

  test('reconstructs every innings aggregate and every score snapshot from its balls', async () => {
    const innings = await prisma.innings.findMany({ include: { balls: { orderBy: { seq: 'asc' } } } });
    expect(innings).toHaveLength(3);
    for (const entry of innings) {
      let runs = 0;
      let wickets = 0;
      let legalBalls = 0;
      for (const ball of entry.balls) {
        runs += ball.runsOffBat + ball.extras;
        wickets += Number(ball.isWicket);
        legalBalls += Number(ball.extraType === null);
        expect(ball).toMatchObject({ scoreRuns: runs, scoreWickets: wickets, scoreLegalBalls: legalBalls });
      }
      expect(entry).toMatchObject({ runs, wickets, legalBalls });
    }
  }, 15_000);

  test('rolls back failed scoring and serializes manual and competing automatic deliveries', async () => {
    const before = (await matches.list())[0]!;
    const broken = createMatchService(prisma, () => { throw new Error('fixture failure'); });
    await expect(broken.simulateAutomatically(defaultSimulatorIntervalMs)).rejects.toThrow('fixture failure');
    expect((await matches.list())[0]).toEqual(before);
    outcome = { kind: 'wide' };
    const [manual, firstAuto, secondAuto] = await Promise.all([
      client.post(simulatePath).auth(adminToken, { type: 'bearer' }).expect(201),
      matches.simulateAutomatically(defaultSimulatorIntervalMs),
      matches.simulateAutomatically(defaultSimulatorIntervalMs),
    ]);
    const automatic = [firstAuto, secondAuto].filter(ball => ball !== null);
    expect(automatic).toHaveLength(1);
    const deliveries = [manual.body.ball as BallEvent, ...automatic].sort((a, b) => a.seq - b.seq);
    expect(deliveries).toEqual(await matches.balls('demo', before.latestSeq));
    for (const [index, ball] of deliveries.entries()) {
      expect(ball).toMatchObject({
        seq: before.latestSeq + index + 1,
        extras: 1, extraType: 'wide', isLegal: false,
        score: { ...before.score, runs: before.score.runs + index + 1 },
      });
    }
    expect((await matches.list())[0]).toMatchObject({
      latestSeq: before.latestSeq + 2, score: deliveries[1]!.score,
    });
  }, 30_000);

  test('maintains automatic delivery intervals and resumes scoring after an API process restart', async () => {
    const reserve = createServer();
    reserve.listen(0, '127.0.0.1');
    await once(reserve, 'listening');
    const address = reserve.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate a test port');
    await new Promise<void>((resolve, reject) => reserve.close(error => error ? reject(error) : resolve()));
    const { port } = address;
    async function startApi() {
      const processHandle = spawn(process.execPath, [serverPath], {
        cwd: apiDirectory,
        env: {
          ...process.env, DATABASE_URL: fixtureUrl, JWT_SECRET: secret, PORT: String(port),
          SIMULATOR_ENABLED: 'true', SIMULATOR_INTERVAL_MS: String(defaultSimulatorIntervalMs), AI_WORKER_ENABLED: 'false',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const closed = once(processHandle, 'exit');
      const stop = async () => { processHandle.kill(); await closed; };
      try {
        await Promise.race([
          (async () => {
            for await (const chunk of processHandle.stdout) {
              if (String(chunk).includes('Krikbuzz Live API listening')) return;
            }
            throw new Error('API process exited before listening');
          })(),
          wait(15_000, undefined, { ref: false }).then(() => { throw new Error('API process startup timed out'); }),
        ]);
        return stop;
      } catch (error) {
        await stop();
        throw error;
      }
    }

    async function nextBall(observer: Client, since: number) {
      const startedAt = performance.now();
      while (performance.now() - startedAt < 15_000) {
        const { rows: [ball] } = await observer.query<Ball>(
          'SELECT * FROM "Ball" WHERE "matchId" = $1 AND seq = $2', ['demo', since + 1],
        );
        if (ball) return { ball, observedAt: performance.now() };
        await wait(50);
      }
      throw new Error('No automatic ball observed within 15 seconds');
    }

    const observer = new Client({ connectionString: migrationUrl, connectionTimeoutMillis: 15_000, query_timeout: 10_000 });
    const intervals: number[] = [];
    try {
      await observer.connect();
      await observer.query(`SET search_path TO "${schema}"`);
      // Clear the fixture-only due time so the production timer can take its first slot.
      const { rows: [original] } = await observer.query<{ latestSeq: number }>(
        'UPDATE "Match" SET "nextAutoAt" = NULL WHERE id = $1 RETURNING "latestSeq"', ['demo'],
      );
      let stop = await startApi();
      try {
        const readyAt = performance.now();
        const first = await nextBall(observer, original.latestSeq);
        expect(first.observedAt - readyAt).toBeLessThanOrEqual(3000);
        let previous = await nextBall(observer, first.ball.seq);
        // Measure steady-state gaps after startup. The first delivery may predate readiness.
        for (let index = 0; index < 5; index++) {
          const current = await nextBall(observer, previous.ball.seq);
          intervals.push(Math.round(current.observedAt - previous.observedAt));
          previous = current;
        }
      } finally {
        await stop();
      }

      const { rows: [saved] } = await observer.query<{
        seq: number; inningsId: string; runs: number; wickets: number; legalBalls: number;
      }>(`
        SELECT b.seq, b."inningsId", i.runs, i.wickets, i."legalBalls"
        FROM "Match" m
        JOIN "Ball" b ON b."matchId" = m.id AND b.seq = m."latestSeq"
        JOIN "Innings" i ON i.id = b."inningsId"
        WHERE m.id = $1
      `, ['demo']);
      stop = await startApi();
      try {
        const readyAt = performance.now();
        const { ball: resumed, observedAt } = await nextBall(observer, saved.seq);
        expect(observedAt - readyAt).toBeLessThanOrEqual(3000);
        expect(resumed).toMatchObject({
          seq: saved.seq + 1,
          inningsId: saved.inningsId,
          scoreRuns: saved.runs + resumed.runsOffBat + resumed.extras,
          scoreWickets: saved.wickets + Number(resumed.isWicket),
          scoreLegalBalls: saved.legalBalls + Number(resumed.isLegal),
        });
        const { rows: stored } = await observer.query<{ seq: number }>(
          'SELECT seq FROM "Ball" WHERE "matchId" = $1 AND seq <= $2 ORDER BY seq', ['demo', resumed.seq],
        );
        expect(stored.map(ball => ball.seq)).toEqual(Array.from({ length: resumed.seq }, (_, index) => index + 1));
      } finally {
        await stop();
      }
    } finally {
      await observer.end();
    }
    console.info(`Observed automatic delivery intervals (ms): ${intervals.join(', ')}`);
    expect(Math.max(...intervals)).toBeLessThanOrEqual(3000);
  }, 90_000);

  test('streams legacy history over multiple database pages with the original response shape', async () => {
    const prismaMatch = await prisma.match.findUniqueOrThrow({ where: { id: 'demo' } });
    outcome = dot;
    for (let index = 0; index < 130; index++) await matches.simulate('demo');
    const { body } = await client.get(ballsPath).query({ since: prismaMatch.latestSeq }).expect(200);
    const expected = Array.from({ length: 130 }, (_, index) => prismaMatch.latestSeq + index + 1);
    expect(Object.keys(body)).toEqual(['balls']);
    expect(body.balls.map((ball: BallEvent) => ball.seq)).toEqual(expected);
  }, 30_000);
});
