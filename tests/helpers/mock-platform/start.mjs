// Runs the mock platform server on its own:  node tests/helpers/mock-platform/start.mjs
// Stop it with Ctrl+C. Start the app with the variables from getMockPlatformEnv() (env.mjs).
import { startMockPlatform } from "./server.mjs";

const server = await startMockPlatform();
console.log(`Mock platform server listening on ${server.url}`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
