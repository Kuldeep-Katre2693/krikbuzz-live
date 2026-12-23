import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Client } from 'pg';
import { createMatchAi } from '../src/ai/grounding.ts';
import { createAiWorker } from '../src/ai/jobs.ts';
import { AiProviderError, type AiProvider } from '../src/ai/provider.ts';
import { createApp } from '../src/app.ts';
import { createPrismaClient } from '../src/lib/prisma.ts';
import { attachBallHub } from '../src/realtime/hub.ts';
import { createMatchAiRouter } from '../src/routes/match-ai.ts';
import { createAuthService } from '../src/services/auth.ts';
import { createChatService } from '../src/services/chat.ts';
import { bootstrapDemo } from '../src/services/demo.ts';
import { createMatchService } from '../src/services/matches.ts';
import { hashPassword } from '../src/services/passwords.ts';
import type { Outcome } from '../src/services/scoring.ts';
import { prismaUsers } from '../src/services/users.ts';
import { fixtureAiProvider } from './fixtures/match-ai.ts';

export async function startBrowserApi(port: number) {
  const databaseUrl = process.env.WEB_E2E_DATABASE_URL;
  if (!databaseUrl) throw new Error('Set WEB_E2E_DATABASE_URL to an isolated, disposable PostgreSQL database');
  const schema = `browser_test_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(databaseUrl);
  url.searchParams.set('schema', schema);
  const migrations = new URL('../prisma/migrations/', import.meta.url);
  const migrator = new Client({ connectionString: databaseUrl });
  await migrator.connect();
  try {
    await migrator.query(`CREATE SCHEMA "${schema}"`);
    await migrator.query(`SET search_path TO "${schema}"`);
    for (const entry of (await readdir(migrations, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()) {
      await migrator.query(await readFile(new URL(`${entry}/migration.sql`, migrations), 'utf8'));
    }
  } finally { await migrator.end(); }

  const db = createPrismaClient(url.toString());
  await bootstrapDemo(db);
  const auth = createAuthService(prismaUsers(db), randomBytes(32).toString('hex'));
  const provider: AiProvider = {
    async completeJson(request) {
      if (request.schemaName === 'match_intent' && String(JSON.parse(request.input).question).includes('fixture outage')) {
        throw new AiProviderError('capacity', 503, 5_000);
      }
      return fixtureAiProvider.completeJson(request);
    },
  };
  const ai = createMatchAi(provider, 'browser-fixture');
  const chat = createChatService(db, async text => {
    if (text === 'fixture moderation outage') throw new AiProviderError('capacity', 503, 10_000);
    return text === 'fixture blocked message' ? { allowed: false, category: 'harassment' } : { allowed: true, category: 'safe' };
  }, event => hub.publishChat(event));

  const deliveries: Outcome[] = [
    { kind: 'legal', runs: 4 }, { kind: 'wide' }, { kind: 'no_ball', runs: 2 }, { kind: 'legal', runs: 1 },
    { kind: 'legal', runs: 0 }, { kind: 'wicket' }, { kind: 'legal', runs: 6 }, { kind: 'legal', runs: 0 },
    { kind: 'legal', runs: 4 }, ...Array.from({ length: 5 }, () => ({ kind: 'legal', runs: 1 } as const)),
    ...Array.from({ length: 9 }, () => ({ kind: 'wicket' } as const)),
    ...Array.from({ length: 5 }, () => ({ kind: 'legal', runs: 6 } as const)),
  ];
  const matches = createMatchService(db, () => deliveries.shift() ?? { kind: 'legal', runs: 0 }, (ball, updates) => {
    hub.publish(ball);
    hub.publishPredictions(ball.matchId, updates);
  });
  const server = createServer(createApp(auth, matches, chat, createMatchAiRouter(db, ai, auth)));
  const hub = attachBallHub(server, matches, { readLeaderboard: matches.predictions.leaderboard });
  const worker = createAiWorker(db, ai, { publish: hub.publishAi });
  await db.user.create({ data: { name: 'Fixture Steward', email: 'steward@example.test', role: 'admin',
    passwordHash: await hashPassword('fixture-steward-password') } });
  const fan = await auth.signup({ name: 'Mira Shah', email: 'mira@example.test', password: 'fixture-mira-password' });
  const rival = await auth.signup({ name: 'Ishan Patil', email: 'ishan@example.test', password: 'fixture-ishan-password' });
  await matches.predictions.submit('demo', fan.user.id, { innings: 1, over: 1, bucket: '11+' });
  await chat.submit('demo', fan.user.id, 'That was a clean strike down the ground.');
  await chat.submit('demo', rival.user.id, 'The bowlers can still turn this around.');
  for (let ball = 0; ball < 8; ball++) {
    await matches.simulate('demo');
    await worker.runOnce();
  }

  let work: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    work ??= worker.runOnce().catch(() => console.error('Fixture AI worker failed')).finally(() => { work = undefined; });
  }, 30);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  console.log('Browser fixture API ready');

  async function stop() {
    clearInterval(timer);
    await Promise.all([work, hub.close(), new Promise<void>(resolve => { server.close(() => resolve()); })]);
    await db.$disconnect();
    const cleanup = new Client({ connectionString: databaseUrl });
    await cleanup.connect();
    try { await cleanup.query(`DROP SCHEMA "${schema}" CASCADE`); }
    finally { await cleanup.end(); }
  }
  return stop;
}
