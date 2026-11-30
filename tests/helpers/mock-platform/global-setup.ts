import { ensureMockPlatform } from "./server.mjs";

/**
 * Playwright global setup: `globalSetup: "./tests/helpers/mock-platform/global-setup.ts"`.
 * Starts the mock platform server for the whole run and stops it afterwards.
 * The app under test also needs `getMockPlatformEnv()` (env.mjs) in `webServer.env`.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const server = await ensureMockPlatform();
  return () => server.close();
}
