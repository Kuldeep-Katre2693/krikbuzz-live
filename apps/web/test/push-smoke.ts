import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';

const path = '/api/matches/demo/notifications';
const registration = (page: Page) => page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

export async function verifyPush(browser: Browser, origin: string, fan: { email: string; password: string },
  token: string, publicKey: string, commitWicket: () => Promise<void>) {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const fixture = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/krikbuzz-browser-fixture',
    keys: { p256dh: key.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  // UI permissions and subscription creation are controlled. The requests
  // still go through the compiled Express router and real PostgreSQL database.
  const context = await browser.newContext({ permissions: ['notifications'] });
  await context.addInitScript(subscription => {
    const state = { permission: 'default', deny: true, prompts: 0 };
    Reflect.set(window, 'pushTest', state);
    Object.defineProperty(Notification, 'permission', { get: () => state.permission, configurable: true });
    Notification.requestPermission = async () => {
      state.prompts++;
      state.permission = state.deny ? 'denied' : 'granted';
      return state.permission as NotificationPermission;
    };
    let active = false;
    const fake = {
      endpoint: subscription.endpoint, toJSON: () => subscription,
      async unsubscribe() { active = false; return true; },
    } as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => active ? fake : null;
    PushManager.prototype.subscribe = async () => { active = true; return fake; };
  }, fixture);
  try {
    const page = await context.newPage();
    await page.goto(origin + '/#scorecard');
    await registration(page);
    await page.getByRole('banner').getByRole('button', { name: 'Sign in' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Email').fill(fan.email);
    await dialog.getByLabel('Password', { exact: true }).fill(fan.password);
    await dialog.getByRole('button', { name: 'Sign in' }).click();
    const details = page.locator('.wicket-alerts');
    await details.locator('summary').click();
    const enable = details.getByRole('button', { name: 'Enable wicket alerts' });
    await expect(enable).toBeVisible();
    assert.equal(await page.evaluate(() => Reflect.get(window, 'pushTest').prompts), 0);
    await enable.click();
    await expect(details.getByText('Browser permission is denied.')).toBeVisible();
    await expect(enable).toHaveCount(0);
    await page.evaluate(() => Object.assign(Reflect.get(window, 'pushTest'), { permission: 'default', deny: false }));
    await details.locator('summary').click();
    await details.locator('summary').click();
    await enable.click();
    await expect(details.getByText('Wicket alerts enabled for this browser.')).toBeVisible();
    await context.setOffline(true);
    await expect(details.getByText('Connect to manage wicket alerts.')).toBeVisible();
    await expect(details.getByRole('button', { name: 'Disable wicket alerts' })).toBeDisabled();
    await context.setOffline(false);
    await details.getByRole('button', { name: 'Disable wicket alerts' }).click();
    await expect(details.getByText('Wicket alerts disabled for this browser.')).toBeVisible();
    console.log('Compiled push preference smoke passed with controlled browser permission and subscription.');
  } finally { await context.close(); }

  const delivery = await browser.newContext({ permissions: ['notifications'] });
  try {
    let page = await delivery.newPage();
    await page.goto(origin + '/#scorecard');
    await registration(page);
    // Keep a separate DevTools target alive while closing the application page.
    const devtools = await delivery.newPage();
    await devtools.goto(origin + '/api/health');
    const cdp = await delivery.newCDPSession(devtools);
    let registrationId: string | undefined;
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      registrationId ??= registrations.find(entry => entry.scopeURL === origin + '/')?.registrationId;
    });
    await cdp.send('ServiceWorker.enable');
    await expect.poll(() => registrationId).toBeTruthy();
    const packet = (seq: number) => ({ type: 'wicket', matchId: 'demo', seq, battingTeam: 'Nagpur Strikers',
      dismissedPlayer: 'Arin Deshmane', scoreRuns: 42, scoreWickets: 2, over: 6, ballInOver: 3,
      expiresAt: Date.now() + 60_000 });
    const deliver = (data: object) => cdp.send('ServiceWorker.deliverPushMessage',
      { origin, registrationId: registrationId!, data: JSON.stringify(data) });
    const notifications = (target: Page) => target.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return (await reg.getNotifications()).map(item => ({ tag: item.tag, body: item.body }));
    });
    await deliver(packet(100));
    await expect.poll(() => notifications(page)).toContainEqual({
      tag: 'krikbuzz-wicket-demo-100', body: 'Arin Deshmane dismissed · 42/2 · 5.3 ov · Delivery #100',
    });
    await deliver({ ...packet(101), matchId: 'invalid' });
    await deliver({ ...packet(102), expiresAt: Date.now() - 1000 });

    const worker = delivery.serviceWorkers().find(candidate => candidate.url().endsWith('/sw.js'))!;
    const click = (tag: string, focusExisting: boolean) => worker.evaluate(async ({ tag, focusExisting }) => {
      // Dispatch notificationclick in Chromium's running service worker. The
      // focus shim replaces the user activation an OS notification click gives.
      type Client = { url: string; focus: () => Promise<Client>; postMessage: (message: object) => void };
      const scope = globalThis as unknown as {
        dispatchEvent(event: Event): void;
        clients: { matchAll(): Promise<Client[]>; openWindow(url: string): Promise<Client | null> };
        registration: ServiceWorkerRegistration;
      };
      const original = scope.clients.matchAll.bind(scope.clients);
      const originalOpen = scope.clients.openWindow.bind(scope.clients);
      const target = focusExisting ? (await original()).find(client => client.url.endsWith('#scorecard')) : undefined;
      const item = (await scope.registration.getNotifications({ tag }))[0]!;
      let pending: Promise<void> | undefined;
      let opened: string | undefined;
      let focusedApi = false;
      scope.clients.matchAll = async () => target
        ? [{ url: target.url, focus: async () => target, postMessage: target.postMessage.bind(target) }]
        : [{ url: globalThis.location.origin + '/api/health', focus: async () => {
          focusedApi = true;
          throw new Error('API window focused');
        }, postMessage: () => {} }];
      scope.clients.openWindow = async url => { opened = url; return null; };
      try {
        const EventClass = Reflect.get(globalThis, 'NotificationEvent') as new (type: string, init: { notification: Notification }) => Event;
        const event = new EventClass('notificationclick', { notification: item });
        Object.defineProperty(event, 'waitUntil', { value: (task: Promise<void>) => { pending = task; } });
        scope.dispatchEvent(event);
        if (!pending) throw new Error('Click handler failed to schedule same-origin navigation');
        await pending;
        if (focusedApi) throw new Error('Click handler selected an API window');
        return opened;
      } finally {
        scope.clients.matchAll = original;
        scope.clients.openWindow = originalOpen;
      }
    }, { tag, focusExisting });
    assert.equal(await click('krikbuzz-wicket-demo-100', true), undefined);
    await expect(page).toHaveURL(/#match$/);
    await page.close();
    await deliver(packet(103));
    page = await delivery.newPage();
    await page.goto(origin);
    await expect.poll(() => notifications(page)).toContainEqual({
      tag: 'krikbuzz-wicket-demo-103', body: 'Arin Deshmane dismissed · 42/2 · 5.3 ov · Delivery #103',
    });
    assert(!(await notifications(page)).some(entry => /-(101|102)$/.test(entry.tag)));
    assert.equal(await click('krikbuzz-wicket-demo-103', false), origin + '/#match');
    console.log('Chromium delivered simulated push events, including with the match page closed, and exercised notificationclick through the running worker.');
  } finally { await delivery.close(); }

  if (process.env.TRY_REAL_WEB_PUSH === '1') {
    const actual = await browser.newContext({ permissions: ['notifications'] });
    try {
      let page = await actual.newPage();
      await page.goto(origin);
      await registration(page);
      const enrolled = await page.evaluate(async ({ publicKey, path, token }) => {
        try {
          const reg = await navigator.serviceWorker.ready;
          const result = await Promise.race([
            reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: Uint8Array.from(atob(publicKey.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0)),
            }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new DOMException('', 'TimeoutError')), 12_000)),
          ]);
          const response = await fetch(path, { method: 'PUT', headers: { Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json' }, body: JSON.stringify(result.toJSON()) });
          return { provider: new URL(result.endpoint).hostname, registered: response.status };
        } catch (error) {
          return { error: error instanceof DOMException ? error.name : 'RegistrationError' };
        }
      }, { publicKey, path, token });
      console.log('Native push subscription attempt', enrolled);
      if (enrolled.registered === 204) {
        await page.close();
        await commitWicket();
        await new Promise(resolve => setTimeout(resolve, 10_000));
        page = await actual.newPage();
        await page.goto(origin);
        const received = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications())
          .some(notification => notification.tag.startsWith('krikbuzz-wicket-demo-')));
        console.log('Genuine provider notification while match page was closed', received);
      }
    } finally { await actual.close(); }
  }
}
