import { defineConfig } from '@playwright/test'

const port = Number(process.env.MANGA_TEST_PORT ?? 4173)
const baseURL = 'http://127.0.0.1:' + port

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: 2,
  use: {
    baseURL,
    channel: process.env.MANGA_BROWSER,
    launchOptions: process.env.MANGA_CHROMIUM_PATH
      ? { executablePath: process.env.MANGA_CHROMIUM_PATH }
      : undefined,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm dev --port ' + port + ' --strictPort',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 40_000,
  },
})
