import { runSyncAnalytics } from "@/features/analytics/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * /api/cron/sync-analytics — hourly (docs/API_DOCUMENTATION.md 3.4).
 * `handleCronRequest` verifies `Authorization: Bearer <CRON_SECRET>`, answers 202 at once
 * and runs the job in `after()` with a heartbeat row.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "sync-analytics", (ctx) => runSyncAnalytics(ctx));
}

// Vercel Cron calls with GET.
export function GET(request: Request): Response {
  return POST(request);
}
