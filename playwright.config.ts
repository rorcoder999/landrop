import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run against a real server with a real, throwaway config —
 * see e2e/fixture.ts. The web client is served from its own build, so these
 * exercise exactly what ships, not a dev-server approximation.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false, // one server, one sandbox on disk
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? 'line' : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${process.env.LANDROP_E2E_PORT ?? 7799}`,
    trace: 'retain-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
