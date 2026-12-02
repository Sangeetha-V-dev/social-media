import { defineConfig, devices } from "@playwright/test";

import { getLocalSupabaseEnv } from "./tests/helpers/local-supabase-env.mjs";
import { getMockPlatformEnv } from "./tests/helpers/mock-platform/env.mjs";

const port = Number(process.env.PORT ?? 3000);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${port}`;

// End-to-end tests always run against the local Supabase stack and the mock
// platform server — never a hosted project or a real social platform.
const localEnv = process.env.PLAYWRIGHT_BASE_URL
  ? {}
  : // AI_PROVIDER=fake selects the deterministic, clearly labelled test provider: no real AI calls.
    {
      ...getLocalSupabaseEnv(),
      ...getMockPlatformEnv(),
      AI_PROVIDER: "fake",
      // Follows PORT, so the suite can run beside a dev server that holds port 3000.
      NEXT_PUBLIC_APP_URL: baseURL,
      PORT: String(port),
    };

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/helpers/mock-platform/global-setup.ts",
  fullyParallel: true,
  // One worker locally: the local Supabase stack, a production build and several
  // browsers together exhaust a 16 GB machine. Override with --workers=N.
  workers: process.env.CI ? undefined : 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  // Runs against a production build, as docs/TESTING_STRATEGY.md requires.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: "npm run build && npm run start",
        url: baseURL,
        env: localEnv,
        // Never reuse a server that is already running: a `npm run dev` on the same
        // port would lack the mock platform and fake AI settings these tests rely on.
        reuseExistingServer: false,
        timeout: 300_000,
      },
});
