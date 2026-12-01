import { runCleanup } from "@/features/maintenance/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * /api/cron/cleanup — daily at 04:00 UTC (docs/API_DOCUMENTATION.md 3.4): retention rules,
 * files of deleted media and abandoned uploads.
 * `handleCronRequest` verifies `Authorization: Bearer <CRON_SECRET>`, answers 202 at once
 * and runs the job in `after()` with a heartbeat row.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "cleanup", (ctx) => runCleanup(ctx));
}

// Vercel Cron (the safety net) calls with GET.
export function GET(request: Request): Response {
  return handleCronRequest(request, "cleanup", (ctx) => runCleanup(ctx));
}
