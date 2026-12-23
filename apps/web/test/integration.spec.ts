import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const screenshots = fileURLToPath(new URL('../../../docs/screenshots/', import.meta.url));

async function capture(page: Page, name: string) {
  await mkdir(screenshots, { recursive: true });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${screenshots}${name}.png`, animations: 'disabled' });
}

async function choosePage(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Match sections' }).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('navigation').getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
}

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => ({
    root: document.documentElement.scrollWidth <= innerWidth,
    header: document.querySelector('.header-inner')!.scrollWidth <= document.querySelector('.header-inner')!.clientWidth,
    nav: [...document.querySelectorAll('.match-nav a')].every(link => link.scrollWidth <= link.clientWidth),
    controls: [...document.querySelectorAll('.header-actions .button, .match-nav a')].filter(item => item.getClientRects().length)
      .every(item => item.getBoundingClientRect().height >= 44),
  }))).toEqual({ root: true, header: true, nav: true, controls: true });
}

test('renders and exercises the match centre through the API and isolated PostgreSQL', async ({ page }) => {
  test.setTimeout(105_000);
  const admin = await page.request.post('/api/auth/login', {
    data: { email: 'steward@example.test', password: 'fixture-steward-password' },
  });
  expect(admin.ok()).toBeTruthy();
  const { token: adminToken } = await admin.json();

  async function advance(count: number) {
    for (let n = 0; n < count; n++) {
      const response = await page.request.post('/api/matches/demo/simulate', {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(response.status()).toBe(201);
    }
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await expect(page.locator('.connection')).toHaveText('Live');
  await expect(page.locator('.team-active .team-score')).toContainText('15/1');
  await expect(page.getByText('Simulated demo')).toBeVisible();
  await expect(page.locator('.recent-strip').getByTitle('Wide')).toBeVisible();
  await expect(page.locator('.recent-strip').getByTitle('No-ball, 3 total runs')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ball-by-ball' })).toBeVisible();
  await checkLayout(page);
  await capture(page, 'mobile-match');
  for (const [width, height] of [[320, 740], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await checkLayout(page);
  }
  await capture(page, 'desktop-match');

  await page.setViewportSize({ width: 390, height: 844 });
  await choosePage(page, 'Scorecard');
  await expect(page.getByRole('table', { name: 'Batting statistics' })).toBeVisible();
  const bowling = page.getByRole('table', { name: 'Bowling statistics' });
  await expect(bowling.getByRole('row', { name: /Iraaj Sawant/ })).toContainText('1.0');
  await expect(bowling.getByRole('row', { name: /Iraaj Sawant/ })).toContainText('15');
  await checkLayout(page);

  await choosePage(page, 'Predict');
  const picks = page.getByRole('region', { name: 'Predictions', exact: true });
  await picks.getByRole('button', { name: 'Sign in' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await capture(page, 'authentication');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await dialog.getByLabel('Display name').fill('Asha Rao');
  await dialog.getByLabel('Email').fill('asha@example.test');
  await dialog.getByLabel('Password', { exact: true }).fill('fixture-asha-password');
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(picks).toBeVisible();
  await picks.getByRole('radio', { name: '6–10 runs' }).check();
  await capture(page, 'mobile-predictions');
  await picks.getByRole('button', { name: 'Submit prediction' }).click();
  await expect(picks.getByText('Prediction accepted · Awaiting settlement')).toBeVisible();

  await advance(6);
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '14');
  await expect(picks.getByText('9 runs · +10 pts', { exact: true })).toBeVisible();
  await choosePage(page, 'Standings');
  const ownRank = page.getByRole('row', { name: /Asha Rao/ });
  await expect(ownRank).toContainText('You');
  await expect(ownRank).toContainText('10');
  await expect(page.getByRole('row', { name: /Mira Shah/ })).toBeVisible();
  await checkLayout(page);
  await capture(page, 'leaderboard');

  await choosePage(page, 'Chat');
  const chat = page.getByRole('region', { name: 'Fan chat' });
  const input = chat.getByLabel('Message', { exact: true });
  await expect(chat.getByText('That was a clean strike down the ground.')).toBeVisible();
  await input.fill('Great over. The chase should be fun!');
  await input.press('Enter');
  await expect(chat.getByText('Great over. The chase should be fun!')).toHaveCount(1);
  await capture(page, 'fan-chat');
  await input.fill('fixture blocked message');
  await input.press('Enter');
  await expect(chat.getByRole('alert')).toContainText('Moderation blocked');
  await input.fill('fixture moderation outage');
  await input.press('Enter');
  await expect(chat.getByRole('alert')).toContainText('Moderation is temporarily unavailable');

  await choosePage(page, 'Match AI');
  const ask = page.getByRole('region', { name: 'Ask the Match' });
  await ask.getByRole('button', { name: 'Who is the top scorer?' }).click();
  await ask.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(ask.getByRole('status')).toContainText('Top scorer');
  await capture(page, 'ask-the-match');
  await ask.getByLabel('Your question').fill('fixture outage');
  await ask.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(ask.getByRole('alert')).toContainText('temporarily unavailable');

  await page.context().setOffline(true);
  await expect(page.locator('.connection')).toHaveText('Offline');
  await expect(page.getByText('Last known score').filter({ visible: true })).toBeVisible();
  await advance(9);
  await page.context().setOffline(false);
  await expect(page.locator('.connection')).toHaveText('Live');
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '23');
  await expect(page.getByText(/Innings break/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Innings highlights' }).getByRole('listitem')).toHaveCount(3);
  await choosePage(page, 'Predict');
  await expect(picks.getByRole('heading', { name: 'Chase opener' })).toBeVisible();
  await expect(picks.getByRole('heading', { name: 'Next cycle opener' })).toBeVisible();
  await advance(1);
  await expect(page.locator('.team-active')).toContainText('Mumbai Blazers');
  await choosePage(page, 'Match');
  await expect(page.getByText('Runs needed', { exact: true })).toBeVisible();
  await choosePage(page, 'Scorecard');
  await page.getByRole('button', { name: 'Innings 1' }).click();
  await expect(page.getByRole('heading', { name: /Nagpur Strikers Complete/ })).toBeVisible();
  await advance(4);
  await expect(page.getByText('Mumbai Blazers won by 10 wickets')).toBeVisible();
  await advance(1);
  await expect(page.getByText('Cycle 2', { exact: true }).first()).toBeVisible();
  await expect(page.locator('.teams')).toHaveAttribute('data-seq', '29');
  await choosePage(page, 'Match');
  await expect(page.locator('.recent-strip li')).toHaveCount(1);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('banner').getByRole('button', { name: 'Sign in' }).click();
  await dialog.getByLabel('Email').fill('asha@example.test');
  await dialog.getByLabel('Password', { exact: true }).fill('fixture-asha-password');
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await checkLayout(page);
});
