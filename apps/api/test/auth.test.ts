import { randomBytes, randomUUID } from 'node:crypto';
import { authResponseSchema, type PublicUser } from '@krikbuzz/shared';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeAll, describe, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { HttpError } from '../src/lib/http-error.ts';
import { requireAuthentication, requireRole } from '../src/middleware/auth.ts';
import { handleError } from '../src/middleware/error.ts';
import { createAuthService } from '../src/services/auth.ts';
import { hashPassword } from '../src/services/passwords.ts';
import type { Users } from '../src/services/users.ts';

const secret = randomBytes(32).toString('base64');
const password = 'test-fixture-password';
const email = 'fan@example.test';
const adminEmail = 'admin@example.test';
const users = new Map<string, PublicUser & { passwordHash: string }>();

const store: Users = {
  async createFan(data) {
    if (users.has(data.email)) throw new HttpError(409, 'Email is already registered');
    const user = { id: randomUUID(), email: data.email, name: data.name, role: 'fan' as const };
    users.set(user.email, { ...user, passwordHash: data.passwordHash });
    return user;
  },
  async findLogin(email) {
    return users.get(email) ?? null;
  },
  async findPublic(id) {
    for (const user of users.values()) {
      if (user.id === id) {
        return { id, email: user.email, name: user.name, role: user.role };
      }
    }
    return null;
  },
};

const auth = createAuthService(store, secret);
const testApp = express();
testApp.get('/test/admin', requireAuthentication(auth), requireRole('admin'), (_req, res) => {
  res.sendStatus(204);
});
testApp.use(createApp(auth));
testApp.use(handleError);
const client = request(testApp);
let fan: PublicUser;
let fanToken: string;
let adminToken: string;

beforeAll(async () => {
  users.set(adminEmail, {
    id: randomUUID(), email: adminEmail, name: 'Admin Fixture', role: 'admin',
    passwordHash: await hashPassword(password),
  });

  const signup = await client.post('/api/auth/signup').send({
    email: ' FAN@EXAMPLE.TEST ', password, name: ' Fan Fixture ',
  });
  expect(signup.status).toBe(201);
  ({ user: fan, token: fanToken } = authResponseSchema.parse(signup.body));

  const login = await client.post('/api/auth/login').send({ email: adminEmail, password });
  expect(login.status).toBe(200);
  ({ token: adminToken } = authResponseSchema.parse(login.body));
});

describe('signup', () => {
  test('returns a token and only the normalized fan profile, storing a bcrypt digest', () => {
    expect(fan).toEqual({ id: expect.any(String), email, name: 'Fan Fixture', role: 'fan' });
    expect(fanToken).toEqual(expect.any(String));
    expect(users.get(email)?.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(users.get(email)?.passwordHash).not.toBe(password);
  });

  test.each([
    ['invalid email', { email: 'invalid' }],
    ['short password', { password: 'short' }],
    ['oversized UTF-8 password', { password: 'é'.repeat(37) }],
    ['missing name', { name: undefined }],
  ])('rejects %s', async (_label, changes) => {
    const response = await client.post('/api/auth/signup').send({
      email: 'unused@example.test', password, name: 'Fan', ...changes,
    });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Invalid signup details' });
  });

  test('rejects duplicate normalized email', async () => {
    const response = await client.post('/api/auth/signup').send({
      email: ' FAN@EXAMPLE.TEST ', password, name: 'Duplicate',
    });
    expect(response.status).toBe(409);
  });

  test('rejects role input without creating a user', async () => {
    const email = 'escalation@example.test';
    const response = await client.post('/api/auth/signup').send({ email, password, name: 'Fan', role: 'admin' });
    expect(response.status).toBe(400);
    expect(users.has(email)).toBe(false);
  });

  test('returns a generic JSON error for a malformed body', async () => {
    const response = await client.post('/api/auth/signup').type('application/json').send('{');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Invalid JSON body' });
  });
});

describe('login', () => {
  test('normalizes email and returns a token and sanitized profile', async () => {
    const response = await client.post('/api/auth/login').send({ email: ' FAn@example.test ', password });
    expect(response.status).toBe(200);
    expect(authResponseSchema.parse(response.body).user).toStrictEqual(fan);
  });

  test.each([
    ['wrong password', { email, password: 'wrong-test-password' }],
    ['unknown email', { email: 'unknown@example.test', password }],
  ])('returns the same 401 for %s', async (_label, input) => {
    const response = await client.post('/api/auth/login').send(input);
    expect(response.status).toBe(401);
    expect(response.body).toStrictEqual({ error: 'Invalid email or password' });
  });
});

describe('bearer authentication and roles', () => {
  const options = {
    issuer: 'krikbuzz-live', audience: 'krikbuzz-live-api', algorithm: 'HS256',
  } as const;

  test('authenticates a valid token and returns the current sanitized user', async () => {
    const response = await client.get('/api/auth/me').auth(fanToken, { type: 'bearer' });
    expect(response.status).toBe(200);
    expect(response.body).toStrictEqual(fan);
  });

  test('rejects a missing token', async () => {
    expect((await client.get('/api/auth/me')).status).toBe(401);
  });

  test.each([
    ['malformed', () => 'not-a-token'],
    ['wrong signature', () => jwt.sign({ role: 'fan' }, randomBytes(32), { ...options, subject: fan.id, expiresIn: '1h' })],
    ['expired', () => jwt.sign({ role: 'fan' }, secret, { ...options, subject: fan.id, expiresIn: -1 })],
    ['no expiry', () => jwt.sign({ role: 'fan' }, secret, { ...options, subject: fan.id })],
  ])('rejects a %s token', async (_label, makeToken) => {
    expect((await client.get('/api/auth/me').auth(makeToken(), { type: 'bearer' })).status).toBe(401);
  });

  test('denies a fan access to an admin route', async () => {
    expect((await client.get('/test/admin').auth(fanToken, { type: 'bearer' })).status).toBe(403);
  });

  test('allows an admin to access an admin route', async () => {
    expect((await client.get('/test/admin').auth(adminToken, { type: 'bearer' })).status).toBe(204);
  });

  test('rejects a token carrying a stale admin claim', async () => {
    const token = jwt.sign({ role: 'admin' }, secret, { ...options, subject: fan.id, expiresIn: '1h' });
    expect((await client.get('/test/admin').auth(token, { type: 'bearer' })).status).toBe(401);
  });

  test('does not elevate an existing fan token after the account is promoted', async () => {
    const record = users.get(email)!;
    users.set(email, { ...record, role: 'admin' });
    try {
      expect((await client.get('/test/admin').auth(fanToken, { type: 'bearer' })).status).toBe(401);
    } finally {
      users.set(email, record);
    }
  });
});
