import { runSyncEngagement } from "@/features/engagement/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * Every 5 minutes: retry stored webhook events, then poll comments and conversations
 * (docs/API_DOCUMENTATION.md section 3.4). Auth, the 202 answer, `after()` and the heartbeat
 * are in `handleCronRequest`.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "sync-engagement", (ctx) => runSyncEngagement(ctx));
}

// Vercel Cron calls with GET.
export function GET(request: Request): Response {
  return POST(request);
}
