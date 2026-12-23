import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: './test-results/mocked',
  globalSetup: './test/start-browser.ts',
  use: {
    baseURL: 'http://127.0.0.1:5188',
    browserName: 'chromium',
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH && { launchOptions: { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } }),
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'mocked', testMatch: '**/mocked.spec.ts' }],
});
