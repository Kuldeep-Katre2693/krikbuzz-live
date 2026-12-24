import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';

type Fan = { email: string; password: string };

async function openAsk(page: Page, origin: string, fan: Fan) {
  await page.goto(origin + '/#match-ai');
  await expect(page.locator('.connection')).toHaveText('Live');
  await page.getByRole('banner').getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Email', { exact: true }).fill(fan.email);
  await page.getByLabel('Password', { exact: true }).fill(fan.password);
  await page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByLabel('Your question')).toBeVisible();
  return page.getByRole('region', { name: 'Ask the Match' });
}

type Action = { error?: string; text?: string; end?: boolean };
type Control = { starts: number; stops: number; aborts: number; finish: (action: Action) => void };

export async function verifyVoice(browser: Browser, origin: string, fan: Fan) {
  const native = await browser.newPage();
  try {
    await native.goto(origin);
    const capabilities = await native.evaluate(async () => ({
      standard: typeof Reflect.get(window, 'SpeechRecognition') === 'function',
      prefixed: typeof Reflect.get(window, 'webkitSpeechRecognition') === 'function',
      microphones: (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(device => device.kind === 'audioinput').length,
    }));
    console.log('Native speech capability probe', capabilities);
    if ((capabilities.standard || capabilities.prefixed) && capabilities.microphones > 0) {
      const panel = await openAsk(native, origin, fan);
      await native.context().grantPermissions(['microphone'], { origin });
      await panel.getByRole('button', { name: 'Start voice input' }).click();
      const finished = await panel.getByRole('button', { name: 'Start voice input' })
        .waitFor({ state: 'visible', timeout: 6000 }).then(() => true, () => false);
      const transcribed = Boolean(await panel.getByLabel('Your question').inputValue());
      console.log('Native microphone attempt', { finished, transcribed, status: await panel.locator('.voice-status p').textContent() });
    }
  } finally { await native.close(); }

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    const state: Control = { starts: 0, stops: 0, aborts: 0, finish: () => {} };
    class RecognitionFixture {
      onstart?: () => void;
      onend?: () => void;
      onerror?: (event: { error: string }) => void;
      onresult?: (event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;
      start() {
        state.starts++;
        state.finish = ({ error, text, end = true }) => {
          if (error) this.onerror?.({ error });
          if (text) this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });
          if (end) this.onend?.();
        };
        queueMicrotask(() => this.onstart?.());
      }
      stop() { state.stops++; }
      abort() { state.aborts++; }
    }
    Reflect.set(window, 'SpeechRecognition', undefined);
    Reflect.set(window, 'webkitSpeechRecognition', RecognitionFixture);
    Reflect.set(window, 'voiceFixture', state);
  });
  const page = await context.newPage();
  let asks = 0;
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/ask')) asks++; });
  try {
    const panel = await openAsk(page, origin, fan);
    const field = panel.getByLabel('Your question');
    const start = panel.getByRole('button', { name: 'Start voice input' });
    const stop = panel.getByRole('button', { name: 'Stop listening' });
    const finish = (action: Action) => page.evaluate(action => (Reflect.get(window, 'voiceFixture') as Control).finish(action), action);
    const counters = () => page.evaluate(() => {
      const { starts, stops, aborts } = Reflect.get(window, 'voiceFixture') as Control;
      return { starts, stops, aborts };
    });
    assert.deepEqual(await counters(), { starts: 0, stops: 0, aborts: 0 });
    await field.fill('What is');
    await start.press('Enter');
    await expect(panel.getByText('Listening…')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Ask', exact: true })).toBeDisabled();
    const output = process.env.VOICE_SCREENSHOTS_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, 'listening-mobile.png') });
      await page.setViewportSize({ width: 1440, height: 960 });
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, 'listening-desktop.png') });
    }
    await stop.press('Enter');
    await expect(stop).toBeDisabled();
    assert.deepEqual(await counters(), { starts: 1, stops: 1, aborts: 0 });
    await finish({ text: 'the score' });
    await expect(field).toHaveValue('What is the score');
    assert.equal(asks, 0);
    await field.fill('What is the score?');
    const response = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/ask'));
    await field.press('Enter');
    const submitted = await response;
    assert.equal(submitted.status(), 200);
    assert.deepEqual(submitted.request().postDataJSON(), { question: 'What is the score?' });
    assert(!await page.evaluate(() => JSON.stringify(localStorage).includes('What is the score?')
      || JSON.stringify(sessionStorage).includes('What is the score?')));
    await expect(start).toBeEnabled();

    for (const [error, message] of [
      ['not-allowed', /Microphone permission was denied/], ['audio-capture', /No microphone is available/],
      ['no-speech', /No speech was detected/], ['network', /speech service could not be reached/],
      ['aborted', /Voice input was interrupted/],
    ] as const) {
      await start.click();
      await finish({ error });
      await expect(panel.getByText(message)).toBeVisible();
      await expect(field).toHaveValue('What is the score?');
    }
    await start.click();
    await finish({ text: 'discard this', end: false });
    await panel.getByRole('button', { name: 'Cancel voice input' }).click();
    await finish({ text: 'late transcript' });
    await expect(field).toHaveValue('What is the score?');
    await start.click();
    await context.setOffline(true);
    await expect(panel.getByText('Voice input is unavailable offline.')).toBeVisible();
    await expect(start).toBeDisabled();
    assert.equal(asks, 1);
    await context.setOffline(false);
    await expect(start).toBeEnabled();
    await field.fill('x'.repeat(295));
    await start.click();
    await finish({ text: '123456789' });
    await expect(field).toHaveValue('x'.repeat(295) + ' 1234');
    await expect(start).toBeDisabled();
    await field.fill('Keep this draft');
    await start.click();
    const before = (await counters()).aborts;
    await page.getByRole('link', { name: 'Scorecard', exact: true }).click();
    await expect.poll(async () => (await counters()).aborts).toBe(before + 1);
    await page.getByRole('link', { name: 'Match AI', exact: true }).click();
    await expect(field).toHaveValue('Keep this draft');
    await start.click();
    const beforeSignOut = (await counters()).aborts;
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(field).toHaveCount(0);
    await expect.poll(async () => (await counters()).aborts).toBe(beforeSignOut + 1);
    assert.equal(asks, 1);
  } finally { await context.close(); }

  const unsupported = await browser.newContext();
  await unsupported.addInitScript(() => {
    Reflect.set(window, 'SpeechRecognition', undefined);
    Reflect.set(window, 'webkitSpeechRecognition', undefined);
  });
  try {
    const fallback = await openAsk(await unsupported.newPage(), origin, fan);
    await expect(fallback.getByText(/Voice input is unavailable in this browser/)).toBeVisible();
    await expect(fallback.getByRole('button', { name: 'Start voice input' })).toHaveCount(0);
    await fallback.getByLabel('Your question').fill('Who is the top scorer?');
    await expect(fallback.getByRole('button', { name: 'Ask', exact: true })).toBeEnabled();
  } finally { await unsupported.close(); }
  console.log('Compiled voice smoke passed with controlled speech recognition.');
}
