import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Browser } from '@playwright/test';

const storageKey = 'krikbuzz.public-match.v1';
const dist = new URL('../dist/', import.meta.url);

export async function verifyOffline(browser: Browser, origin: string, fan: { email: string; password: string },
  rollover: () => Promise<void>) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const manifestResponse = await context.request.get(origin + '/manifest.webmanifest');
  assert.match(manifestResponse.headers()['content-type']!, /application\/manifest\+json/);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, 'Krikbuzz Live');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    const response = await context.request.get(origin + icon.src);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-type']!, /image\/png/);
    const body = await response.body();
    assert.equal(`${body.readUInt32BE(16)}x${body.readUInt32BE(20)}`, icon.sizes);
  }
  assert(manifest.icons.some((icon: { purpose: string }) => icon.purpose === 'maskable'));
  const workerResponse = await context.request.get(origin + '/sw.js');
  assert.match(workerResponse.headers()['cache-control']!, /no-cache/);
  assert.match(workerResponse.headers()['content-type']!, /javascript/);

  const page = await context.newPage();
  const received: number[] = [];
  const cursors: number[] = [];
  page.on('websocket', socket => {
    cursors.push(Number(new URL(socket.url()).searchParams.get('since')));
    socket.on('framereceived', ({ payload }) => {
      const event = JSON.parse(String(payload));
      if (event.type === 'ball') received.push(event.seq);
    });
  });
  await page.goto(origin);
  await expect(page.locator('.connection')).toHaveText('Live');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const install = page.getByText('Install Krikbuzz', { exact: true });
  await expect(install).toBeVisible();
  const screenshots = process.env.PWA_SCREENSHOTS_DIR;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await install.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshots, 'install-affordance.png') });
  }
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Email').fill(fan.email);
  await page.getByLabel('Password', { exact: true }).fill(fan.password);
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  const token = (await (await context.request.post(origin + '/api/auth/login', { data: fan })).json()).token as string;
  assert(token);
  await page.waitForFunction(key => Boolean(JSON.parse(localStorage.getItem(key) ?? '{}').scorecard), storageKey);
  const cache = await page.evaluate(async () => {
    const names = (await caches.keys()).filter(key => key.startsWith('krikbuzz-shell-'));
    const entries = await (await caches.open(names[0]!)).keys();
    const contents = await Promise.all(entries.map(async request => (await caches.match(request))?.text()));
    return { names, paths: entries.map(e => new URL(e.url).pathname), contents, storage: JSON.stringify(localStorage) };
  });
  assert.equal(cache.names.length, 1);
  assert(cache.paths.includes('/index.html') && cache.paths.some(path => /\/assets\/.*\.js$/.test(path))
    && cache.paths.some(path => /\/assets\/.*\.css$/.test(path)) && cache.paths.includes('/manifest.webmanifest'));
  assert(cache.paths.every(path => !path.startsWith('/api/')));
  assert(![cache.storage, ...cache.contents].some(value => value?.includes(token) || value?.includes(fan.password) || value?.includes(fan.email)));

  await context.setOffline(true);
  await expect(page.locator('.connection')).toHaveText('Offline');
  await page.getByRole('link', { name: 'Chat', exact: true }).first().click();
  await page.getByLabel('Message', { exact: true }).fill('Offline fixture');
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await page.getByRole('link', { name: 'Match AI', exact: true }).click();
  await page.getByLabel('Your question').fill('What is the score?');
  await expect(page.getByRole('button', { name: 'Ask', exact: true })).toBeDisabled();
  await page.getByRole('link', { name: 'Predict', exact: true }).click();
  await expect(page.getByRole('button', { name: /Submit prediction/ }).first()).toBeDisabled();
  await page.getByRole('link', { name: 'Match', exact: true }).click();
  const seq = Number(await page.locator('[data-seq]').getAttribute('data-seq'));
  const score = await page.locator('.team-active .team-score').textContent();
  const saved = await page.evaluate(key => localStorage.getItem(key)!, storageKey);
  const offlineReload = await page.reload();
  assert(offlineReload?.fromServiceWorker());
  await expect(page.locator('[data-seq]')).toHaveAttribute('data-seq', String(seq));
  await expect(page.locator('.team-active .team-score')).toHaveText(score!);
  await expect(page.locator('.offline-notice time')).toHaveAttribute('datetime', JSON.parse(saved).updatedAt);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled();
  assert.equal(await page.evaluate(() => fetch('/api/health').then(() => true, () => false)), false);
  if (screenshots) await page.screenshot({ path: join(screenshots, 'offline-mobile.png') });
  await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
  await expect(page.getByText(/Saved through delivery #/)).toBeVisible();
  await page.evaluate(key => localStorage.removeItem(key), storageKey);
  await page.reload();
  await expect(page.getByText(/No match data has been saved/)).toBeVisible();
  await page.evaluate(({ key, saved }) => localStorage.setItem(key, saved), { key: storageKey, saved });
  await page.reload();
  await expect(page.locator('[data-seq]')).toHaveAttribute('data-seq', String(seq));

  await rollover();
  const observed = received.length;
  await context.setOffline(false);
  await expect(page.locator('.connection')).toHaveText('Live', { timeout: 20_000 });
  assert.equal(cursors.at(-1), seq);
  assert(received.length - observed >= 65);
  received.slice(observed).forEach((value, index) => assert.equal(value, seq + index + 1));
  await expect.poll(async () => Number(await page.locator('[data-seq]').getAttribute('data-seq'))).toBeGreaterThan(seq);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).match.cycle.number, storageKey))
    .toBeGreaterThan(JSON.parse(saved).match.cycle.number);
  await page.getByRole('link', { name: 'Match', exact: true }).click();
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).balls.length, storageKey), 60);
  const displayed = await page.locator('[data-ball-seq]').evaluateAll(balls => balls.map(ball => ball.getAttribute('data-ball-seq')));
  assert.equal(new Set(displayed).size, displayed.length);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => window.scrollTo(0, 0));
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (screenshots) await page.screenshot({ path: join(screenshots, 'recovered-desktop.png') });

  const workerFile = new URL('sw.js', dist);
  const indexFile = new URL('index.html', dist);
  const [originalWorker, originalIndex] = await Promise.all([readFile(workerFile, 'utf8'), readFile(indexFile, 'utf8')]);
  const version = 'krikbuzz-shell-test-update';
  try {
    await writeFile(indexFile, originalIndex.replace('</head>', '<meta name="pwa-fixture-update" content="ready"></head>'));
    await writeFile(workerFile, originalWorker.replace(cache.names[0]!, version));
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await expect(page.getByText(/An update is ready/)).toBeVisible();
    await expect(page.locator('.connection')).toHaveText('Live');
    await expect(page.locator('meta[name="pwa-fixture-update"]')).toHaveCount(0);
    assert((await page.evaluate(() => caches.keys())).includes(cache.names[0]!));
    await page.close();
    const updated = await context.newPage();
    await updated.goto(origin);
    await updated.waitForFunction(async expected => (await caches.keys()).filter(name => name.startsWith('krikbuzz-shell-')).join() === expected, version);
    await updated.reload();
    await expect(updated.locator('meta[name="pwa-fixture-update"]')).toHaveAttribute('content', 'ready');
  } finally {
    await context.close();
    await Promise.all([writeFile(indexFile, originalIndex), writeFile(workerFile, originalWorker)]);
  }
  console.log('Compiled PWA smoke passed (offline reload, public snapshot, ordered cycle replay, cache privacy and worker update).');
}
