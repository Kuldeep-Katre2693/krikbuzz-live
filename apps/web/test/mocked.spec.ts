import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { offlineMatchSchema } from '@krikbuzz/shared';

const createdAt = '2026-12-23T12:00:00.000Z';
const score = { runs: 4, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 24 };
const home = { id: 'home', name: 'Nagpur Strikers' };
const away = { id: 'away', name: 'Mumbai Blazers' };
const user = { id: 'fan-1', name: 'Test Fan', email: 'fan@example.test', role: 'fan' };
const fanSession = { token: 'test-browser-token', user };
const ball = {
  type: 'ball', matchId: 'demo', cycleId: 'cycle-1', seq: 1, innings: 1, over: 1, ballInOver: 1,
  batter: { id: 'batter', name: 'Arin Deshmane' }, bowler: { id: 'bowler', name: 'Iraaj Sawant' },
  createdAt, dismissedPlayer: null, runsOffBat: 4, extras: 0, extraType: null, totalRuns: 4,
  isLegal: true, isWicket: false, score,
};
const nextBall = { ...ball, seq: 2, ballInOver: 2, runsOffBat: 6, totalRuns: 6,
  score: { ...score, runs: 10, legalBalls: 2, overs: '0.2', runRate: 30 } };
const match = {
  id: 'demo', teams: { home, away }, status: 'live', cycle: { id: 'cycle-1', number: 1 },
  innings: 1, battingTeamId: home.id, score, target: null, latestSeq: 1,
};
const window = { matchId: 'demo', asOfBallSeq: 1, cycleId: 'cycle-1', target: { innings: 1, over: 2 },
  upcomingCycle: { cycleId: 'cycle-2', target: { innings: 1, over: 1 } } };
const pendingPick = {
  id: 'pick', cycleId: 'cycle-2', innings: 1, over: 1, bucket: '6-10', status: 'PENDING',
  actualBucket: null, actualRuns: null, points: 0, createdAt, settledAt: null,
};
const summary = { type: 'innings-summary', matchId: 'demo', cycleId: 'cycle-1', cycleNumber: 1, innings: 1,
  highlights: ['First highlight', 'Second highlight', 'Third highlight'], generatedAt: createdAt };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function start(page: Page, options: { holdMatch?: Promise<void>; staleBoard?: Promise<void>; manualReplay?: boolean } = {}) {
  const sockets: WebSocketRoute[] = [];
  const requestBodies: { path: string; body: unknown }[] = [];
  const replies = { predict: 201, chat: 201, ask: 200, login: 200 };
  const saved: typeof pendingPick[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (method === 'POST') requestBodies.push({ path, body: route.request().postDataJSON() });
    const json = (body: unknown, status = 200, retry?: number) => route.fulfill({
      status, json: body, ...(retry && { headers: { 'Retry-After': String(retry) } }),
    });
    if (path === '/api/matches') {
      await options.holdMatch;
      return json({ matches: [match] });
    }
    if (path.endsWith('/balls')) return json({ balls: [ball] });
    if (path.endsWith('/prediction-window')) return json(window);
    if (path.endsWith('/leaderboard')) {
      await options.staleBoard;
      return json({ matchId: 'demo', asOfBallSeq: 1, leaderboard: [] });
    }
    if (path.endsWith('/predictions/me')) return json({ predictions: saved });
    if (path.endsWith('/predictions')) {
      if (replies.predict === 409) return json({ error: 'Over locked' }, 409);
      saved.push(pendingPick);
      return json({ prediction: pendingPick }, 201);
    }
    if (path.endsWith('/ai')) return json({ commentary: [], summaries: [] });
    if (path.endsWith('/chat')) {
      if (method === 'GET') return json({ messages: [], nextBefore: null });
      if (replies.chat === 422) return json({ error: 'Fixture moderation details' }, 422);
      if (replies.chat === 429) return json({ error: 'Fixture rate details' }, 429, 7);
      if (replies.chat === 503) return json({ error: 'Fixture provider details' }, 503, 45);
      return json({ message: { id: 'message-1', user, text: route.request().postDataJSON().text, matchId: 'demo', createdAt } }, 201);
    }
    if (path.endsWith('/ask')) {
      if (replies.ask === 429) return json({ error: 'Fixture rate details' }, 429, 8);
      if (replies.ask === 503) return json({ error: 'Fixture provider details' }, 503, 86_090);
      return json({ answer: route.request().postDataJSON().question === 'Who is the top scorer?'
        ? 'Top scorer: Arin Deshmane with 4 runs.' : "I can't answer that from the stored match data." });
    }
    if (path.startsWith('/api/auth/')) return replies.login === 401 ? json({ error: 'Invalid credentials' }, 401) : json(fanSession);
    return route.fulfill({ status: 404 });
  });
  await page.routeWebSocket('**/ws?*', socket => {
    sockets.push(socket);
    if (!options.manualReplay || sockets.length === 1) {
      socket.send(JSON.stringify({ type: 'ready', matchId: 'demo', seq: Number(new URL(socket.url()).searchParams.get('since')) }));
    }
  });
  await page.goto('/');
  return { sockets, replies, requestBodies, push: (data: unknown, index = 0) => sockets[index].send(JSON.stringify(data)) };
}

async function login(page: Page) {
  await page.getByRole('banner').getByRole('button', { name: 'Sign in' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email').fill(user.email);
  await dialog.getByLabel('Password', { exact: true }).fill('example-password');
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test('loads public score, applies live balls once and attaches AI to the correct delivery', async ({ page }) => {
  const snapshot = deferred();
  const app = await start(page, { holdMatch: snapshot.promise });
  await expect(page.getByRole('status', { name: '' }).filter({ hasText: 'Loading scoreboard' })).toBeAttached();
  snapshot.resolve();
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '1');
  await expect(page.locator('.connection')).toHaveText('Live');
  expect(new URL(app.sockets[0].url()).searchParams.get('since')).toBe('1');
  app.push(nextBall);
  app.push(nextBall);
  app.push({ type: 'commentary', matchId: 'demo', ballSeq: 1, text: 'Arin strikes four through cover.', generatedAt: createdAt });
  app.push({ type: 'commentary-unavailable', matchId: 'demo', ballSeq: 2 });
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '2');
  await expect(page.locator('.team-active .team-score')).toContainText('10/0');
  await expect(page.locator('[data-ball-seq="2"]')).toHaveCount(1);
  await expect(page.locator('[data-ball-seq="1"]')).toContainText('Arin strikes four through cover.');
  await expect(page.locator('[data-ball-seq="2"]')).toContainText('AI temporarily unavailable');
});

test('keeps the score on disconnect and waits for replay before showing Live', async ({ page }) => {
  const app = await start(page, { manualReplay: true });
  await expect(page.locator('.connection')).toHaveText('Live');
  await app.sockets[0].close();
  await expect(page.locator('.connection')).toHaveText('Reconnecting');
  await expect(page.getByText('Last known score').filter({ visible: true })).toBeVisible();
  await expect.poll(() => app.sockets.length).toBe(2);
  expect(new URL(app.sockets[1].url()).searchParams.get('since')).toBe('1');
  app.push(nextBall, 1);
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '2');
  await expect(page.locator('.connection')).toHaveText('Reconnecting');
  app.push({ type: 'ready', matchId: 'demo', seq: 2 }, 1);
  await expect(page.locator('.connection')).toHaveText('Live');
  await expect(page.locator('[data-ball-seq="2"]')).toHaveCount(1);
});

test('uses realtime ranking and ignores an older REST or WebSocket snapshot', async ({ page }) => {
  const stale = deferred();
  const app = await start(page, { staleBoard: stale.promise });
  await expect(page.locator('.connection')).toHaveText('Live');
  await page.getByRole('navigation').getByRole('link', { name: 'Standings' }).click();
  const row = { userId: user.id, name: user.name, rank: 1, totalPoints: 10, settledPredictions: 1, exactPredictions: 1 };
  app.push({ type: 'leaderboard', matchId: 'demo', asOfBallSeq: 7, leaderboard: [row] });
  const ranked = page.getByRole('row', { name: /Test Fan/ });
  await expect(ranked).toContainText('10');
  app.push({ type: 'leaderboard', matchId: 'demo', asOfBallSeq: 5, leaderboard: [] });
  const response = page.waitForResponse(response => response.url().endsWith('/leaderboard'));
  stale.resolve();
  await response;
  await expect(ranked).toBeVisible();
});

test('submits the reserved cycle pick and shows accepted and locked states', async ({ page }) => {
  const app = await start(page);
  await login(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Predict' }).click();
  const section = page.getByRole('region', { name: 'Predictions', exact: true });
  const reserved = section.locator('form').filter({ hasText: 'Next cycle opener' });
  await reserved.getByRole('radio', { name: '6–10 runs' }).check();
  await reserved.getByRole('button', { name: 'Submit prediction' }).click();
  await expect(reserved.getByText('Prediction accepted · Awaiting settlement')).toBeVisible();
  expect(app.requestBodies.find(request => request.path.endsWith('/predictions'))?.body)
    .toEqual({ cycleId: 'cycle-2', innings: 1, over: 1, bucket: '6-10' });
  app.replies.predict = 409;
  const current = section.locator('form').filter({ hasText: 'Next eligible over' });
  await current.getByRole('radio', { name: '11+ runs' }).check();
  await current.getByRole('button', { name: 'Submit prediction' }).click();
  await expect(section.getByRole('alert')).toContainText('This window just locked');
  await expect(current.getByRole('button', { name: 'Over locked' })).toBeDisabled();
});

test('shows approved chat once and protects drafts through moderation, rate limit and outage errors', async ({ page }) => {
  const app = await start(page);
  await login(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Chat' }).click();
  const panel = page.getByRole('region', { name: 'Fan chat' });
  const input = panel.getByLabel('Message', { exact: true });
  await input.fill('Come on Nagpur! <b>safe</b>');
  await input.press('Enter');
  await expect(panel.getByText('Come on Nagpur! <b>safe</b>')).toBeVisible();
  app.push({ type: 'chat', matchId: 'demo', message: { id: 'message-1', user, text: 'Come on Nagpur! <b>safe</b>', createdAt } });
  await expect(panel.getByText('Come on Nagpur! <b>safe</b>')).toHaveCount(1);
  await expect(panel.locator('.chat-list b')).toHaveCount(0);
  for (const [status, expected] of [
    [422, 'Moderation blocked'], [429, 'Try again in 7 seconds'],
    [503, 'Moderation is temporarily unavailable. AI capacity may become available in 45 seconds.'],
  ] as const) {
    app.replies.chat = status;
    await input.fill('Preserve this draft.');
    await input.press('Enter');
    await expect(panel.getByRole('alert')).toContainText(expected);
    await expect(input).toHaveValue('Preserve this draft.');
  }
});

test('answers supported questions, handles unsupported, rate limit and outages, and shows three highlights', async ({ page }) => {
  const app = await start(page);
  await login(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Match AI' }).click();
  const panel = page.getByRole('region', { name: 'Ask the Match' });
  await panel.getByRole('button', { name: 'Who is the top scorer?' }).click();
  const input = panel.getByLabel('Your question');
  await expect(input).toBeFocused();
  await input.press('Enter');
  await expect(panel.getByRole('status')).toContainText('Arin Deshmane with 4 runs.');
  await input.fill('What is the weather tomorrow?');
  await input.press('Enter');
  await expect(panel.getByRole('status')).toContainText("I can't answer that from the stored match data.");
  app.replies.ask = 429;
  await input.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('Try again in 8 seconds');
  app.replies.ask = 503;
  await input.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('AI capacity may become available in 23 hours 55 minutes.');
  app.push({ type: 'innings-summary-unavailable', matchId: 'demo', cycleId: 'cycle-1', cycleNumber: 1, innings: 1 });
  const highlights = page.getByRole('region', { name: 'Innings highlights' });
  await expect(highlights).toContainText('AI highlights temporarily unavailable.');
  app.push(summary);
  await expect(highlights.getByRole('listitem')).toHaveCount(3);
});

test('auth dialog works by keyboard, restores focus, handles bad credentials, and signs out', async ({ page }) => {
  const app = await start(page);
  const trigger = page.getByRole('banner').getByRole('button', { name: 'Sign in' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Email')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await dialog.getByLabel('Email').fill(user.email);
  await dialog.getByLabel('Password', { exact: true }).fill('example-password');
  await dialog.getByRole('button', { name: 'Show password' }).press('Enter');
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
  app.replies.login = 401;
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Email or password is incorrect');
  app.replies.login = 200;
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).press('Enter');
  await expect(trigger).toBeVisible();
  const stored = await page.evaluate(() => ({ keys: Object.keys(localStorage),
    snapshot: localStorage.getItem('krikbuzz.public-match.v1'), sessionEntries: sessionStorage.length }));
  expect(stored.keys).toEqual(['krikbuzz.public-match.v1']);
  expect(stored.sessionEntries).toBe(0);
  const snapshot = JSON.parse(stored.snapshot!);
  expect(snapshot).toEqual(offlineMatchSchema.parse(snapshot));
  for (const privateValue of [fanSession.token, user.email, user.name, 'example-password']) {
    expect(stored.snapshot).not.toContain(privateValue);
  }
});
