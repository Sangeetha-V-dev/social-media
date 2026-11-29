import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    tsconfigPaths: true,
    alias: {
      // `server-only` throws when imported outside a React Server environment.
      "server-only": fileURLToPath(new URL("./tests/helpers/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/helpers/vitest-setup.ts"],
    include: ["{app,components,config,features,hooks,lib}/**/*.test.{ts,tsx}", "instrumentation.test.ts"],
    exclude: ["node_modules", ".next", "tests/e2e/**", "tests/integration/**"],
    restoreMocks: true,
  },
});
