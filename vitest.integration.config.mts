import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { getLocalSupabaseEnv } from "./tests/helpers/local-supabase-env.mjs";
import { getMockPlatformEnv } from "./tests/helpers/mock-platform/env.mjs";

/**
 * Integration tests: real local Supabase stack (`npx supabase start`), never a hosted project.
 * Social platform calls go to the mock platform server (tests/helpers/mock-platform), so a
 * test can never reach a real platform even by mistake.
 *
 *   npm run test:integration
 */
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      // `server-only` throws when imported outside a React Server environment.
      "server-only": fileURLToPath(new URL("./tests/helpers/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    env: { ...getLocalSupabaseEnv(), ...getMockPlatformEnv() },
    // The tests share one database: run the files one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    restoreMocks: true,
  },
});
