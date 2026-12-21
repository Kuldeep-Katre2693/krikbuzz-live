import request from 'supertest';
import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

test('GET /api/health returns HTTP 200 and the exact health response', async () => {
  const response = await request(createApp()).get('/api/health');

  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toMatch(/^application\/json\b/);
  expect(response.body).toStrictEqual({ status: 'ok' });
});
