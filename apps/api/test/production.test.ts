import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { expect, test, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { readDatabaseUrl, readEnv, readJwtSecret } from '../src/config/env.ts';
import { createAuthAbuseProtection } from '../src/middleware/auth-abuse.ts';
import type { AuthService } from '../src/services/auth.ts';

test('serves built assets and SPA routes while reserving API and WebSocket paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'krikbuzz-static-'));
  const index = join(root, 'index.html');
  const assets = join(root, 'assets');
  const bundle = join(assets, 'index-fixture.js');
  await mkdir(assets);
  await writeFile(index, '<!doctype html><title>Krikbuzz Fixture</title>');
  await writeFile(bundle, 'export const fixture = true;');
  try {
    const client = request(createApp(undefined, undefined, undefined, undefined, { webDist: root }));
    const page = await client.get('/scores/current').set('Accept', 'text/html').expect(200, /Krikbuzz Fixture/);
    expect(page.headers['cache-control']).toBe('no-cache');
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    const asset = await client.get('/assets/index-fixture.js').expect(200);
    expect(asset.headers['cache-control']).toContain('immutable');
    await client.get('/assets/missing.js').set('Accept', 'text/html').expect(404);
    await client.get('/.env').expect(404);
    await client.get('/api/missing').set('Accept', 'text/html').expect(404, { error: 'API route not found' });
    await client.get('/ws').set('Accept', 'text/html').expect(426);
    await client.get('/api/health').expect(200, { status: 'ok' });
  } finally {
    await Promise.all([unlink(index), unlink(bundle)]);
    await rmdir(assets);
    await rmdir(root);
  }
});

test('limits production auth attempts before password work and preserves role validation', async () => {
  const login = vi.fn<AuthService['login']>();
  const auth = { login, signup: vi.fn<AuthService['signup']>(), authenticate: vi.fn<AuthService['authenticate']>() };
  const client = request(createApp(auth, undefined, undefined, undefined, { protectAuth: true }));
  await client.post('/api/auth/signup').send({ role: 'admin' }).expect(400);
  for (let attempt = 0; attempt < 11; attempt++) await client.post('/api/auth/login').send({}).expect(400);
  const limited = await client.post('/api/auth/login').send({}).expect(429);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  expect(login).not.toHaveBeenCalled();
  expect(auth.signup).not.toHaveBeenCalled();
});

test('bounds concurrent password work and releases capacity when it finishes', async () => {
  const protection = createAuthAbuseProtection();
  let release!: () => void;
  const work = new Promise<void>(resolve => { release = resolve; });
  const active = [protection.run(() => work), protection.run(() => work)];
  await expect(protection.run(async () => 'excess')).rejects.toMatchObject({ status: 429 });
  release();
  await Promise.all(active);
  await expect(protection.run(async () => 'ready')).resolves.toBe('ready');
});

test('rejects a production placeholder signing secret and safely reports a malformed database URL', () => {
  vi.stubEnv('NODE_ENV', 'production');
  try {
    vi.stubEnv('JWT_SECRET', 'change-me-to-a-random-secret-with-length');
    expect(() => readJwtSecret()).toThrow('randomly generated production secret');
    const generated = randomBytes(32).toString('hex');
    vi.stubEnv('JWT_SECRET', generated);
    expect(readJwtSecret()).toBe(generated);
    vi.stubEnv('DATABASE_URL', 'invalid-private-database-string');
    expect(() => readDatabaseUrl()).toThrow(/^DATABASE_URL must be a valid PostgreSQL connection URL\.$/);
  } finally { vi.unstubAllEnvs(); }
});

test('validates an optional Redis URL without putting its secret in errors', () => {
  vi.stubEnv('NODE_ENV', 'production');
  try {
    vi.stubEnv('REDIS_URL', '');
    expect(readEnv().REDIS_URL).toBeUndefined();
    vi.stubEnv('REDIS_URL', 'rediss://:fixture@redis.example.test:6380/0');
    expect(readEnv().REDIS_URL).toMatch(/^rediss:/);
    vi.stubEnv('REDIS_URL', 'https://:fixture@redis.example.test');
    expect(readEnv).toThrow(/^Invalid environment settings: REDIS_URL$/);
  } finally { vi.unstubAllEnvs(); }
});

test('keeps liveness available while realtime distribution reports degradation', async () => {
  const client = request(createApp(undefined, undefined, undefined, undefined, {
    realtimeStatus: () => ({ transport: 'redis', status: 'degraded' }),
  }));
  await client.get('/api/health').expect(200, { status: 'ok' });
  await client.get('/api/realtime').expect(503, { transport: 'redis', status: 'degraded' });
});
