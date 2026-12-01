// Fixed address of the mock platform server and the environment the app needs to talk to it.
//
// Nothing here is a real credential: the ids and secrets are made-up strings that only the
// mock server ever sees. `SOCIAL_API_BASE_URL_OVERRIDE` is refused by config/env.ts in a
// production deployment.

export const MOCK_PLATFORM_HOST = "127.0.0.1";
export const MOCK_PLATFORM_PORT = 4571;
export const MOCK_PLATFORM_URL = `http://${MOCK_PLATFORM_HOST}:${MOCK_PLATFORM_PORT}`;

/** Cookies the browser sends to the mock authorisation page to choose what happens. */
export const SCENARIO_COOKIE = "mock_scenario";
export const SEED_COOKIE = "mock_seed";

/**
 * Environment for the app under test (Playwright `webServer.env`, or a Vitest integration
 * run). Spread it AFTER the local Supabase environment.
 * @returns {Record<string, string>}
 */
export function getMockPlatformEnv() {
  return {
    SOCIAL_API_BASE_URL_OVERRIDE: MOCK_PLATFORM_URL,
    ENABLED_PLATFORMS: "facebook,instagram,linkedin,youtube",
    META_APP_ID: "1000000000000001",
    META_APP_SECRET: "mock-meta-app-secret",
    META_WEBHOOK_VERIFY_TOKEN: "mock-verify-token",
    INSTAGRAM_APP_ID: "2000000000000002",
    INSTAGRAM_APP_SECRET: "mock-instagram-app-secret",
    LINKEDIN_CLIENT_ID: "mock-linkedin-client-id",
    LINKEDIN_CLIENT_SECRET: "mock-linkedin-client-secret",
    GOOGLE_CLIENT_ID: "mock-google-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "mock-google-client-secret",
  };
}
