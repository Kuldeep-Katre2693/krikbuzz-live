import { defineConfig } from '@playwright/test';
import shared from './playwright.config';

export default defineConfig({
  ...shared,
  outputDir: './test-results/integration',
  use: { ...shared.use, baseURL: 'http://127.0.0.1:5189' },
  projects: [{ name: 'integration', testMatch: '**/integration.spec.ts' }],
});
