import type { Instrumentation } from "next";

import { logger, setMinLogLevel } from "@/lib/logger";

/**
 * Runs once when a Next.js server instance starts, before it handles requests.
 * Validates the environment so a bad configuration fails at start, not on first use.
 */
export async function register(): Promise<void> {
  setMinLogLevel(process.env.NODE_ENV === "production" ? "info" : "debug");

  // `config/env.ts` is Node-only (it decodes keys with Buffer); skip other runtimes.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // `next build` must not need runtime configuration.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { getEnv, getEnvWarnings } = await import("@/config/env");
  try {
    const env = getEnv();
    for (const warning of getEnvWarnings(env)) {
      logger.warn("Environment warning", { warning });
    }
  } catch (error) {
    // The message lists variable names only, never values.
    logger.error("Environment validation failed", {
      reason: error instanceof Error ? error.message : "Unknown error",
    });
    throw error;
  }
}

/** Path without the query string: queries can carry OAuth codes and confirmation tokens. */
function pathWithoutQuery(path: string): string {
  const end = path.search(/[?#]/);
  return end === -1 ? path : path.slice(0, end);
}

/**
 * Logs server errors with route and digest. Request headers (cookies, authorization)
 * are deliberately never read.
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const digest =
    typeof error === "object" && error !== null && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  logger.error("Request error", {
    digest,
    method: request.method,
    path: pathWithoutQuery(request.path),
    routePath: context.routePath,
    routeType: context.routeType,
    routerKind: context.routerKind,
    renderSource: context.renderSource,
    error,
  });
};
