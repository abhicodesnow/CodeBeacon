import { defineConfig, devices } from '@playwright/test';

/**
 * Browser smoke test for the IDE.
 *
 * Needs the FastAPI service running (BACKEND_URL, default http://127.0.0.1:8000)
 * and a production build of this app (`pnpm build`); the web server is started
 * here. Run with `pnpm test:e2e` from the repository root.
 */
const PORT = Number(process.env.E2E_PORT || 3100);

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm exec next start --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      BACKEND_URL: process.env.BACKEND_URL || 'http://127.0.0.1:8000',
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'e2e-placeholder',
      ...(process.env.CODEBEACON_API_KEY ? { CODEBEACON_API_KEY: process.env.CODEBEACON_API_KEY } : {}),
    },
  },
});
