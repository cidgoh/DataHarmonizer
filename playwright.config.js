// See docs/README_quality_assurance.md
/* eslint-env node */
// To run a particular test do:  
//    npx playwright test tests/playwright/cancogen-french-translations.spec.js

import { defineConfig } from '@playwright/test';

const PORT = parseInt(process.env.PW_PORT || '8080');

export default defineConfig({
  testDir: './tests/playwright',
  testMatch: /.*\.(spec|test)\.[cm]?[jt]sx?$/,
  // Starts the Vite dev server (yarn dev) on PW_PORT, default 8080, the
  // port yarn dev uses, and waits for it before any test runs. If a dev
  // server is already running on that port it is reused.
  webServer: {
    command: `yarn dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: process.env.HEADED !== '1',   // default headless; HEADED=1 npx playwright ... to watch
    launchOptions: {
      slowMo: parseInt(process.env.PWSLOW || '0'),  // PWSLOW=1000 adds 1-second delay between actions
    },
  },
});