import { runPublishDuePosts } from "@/features/scheduler/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * /api/cron/publish — every minute from Supabase Cron (POST through pg_net) and every five
 * minutes from Vercel Cron as a safety net (GET). docs/PROJECT_ARCHITECTURE.md section 6.
 *
 * `handleCronRequest` verifies `Authorization: Bearer <CRON_SECRET>` in constant time, answers
 * 202 at once and runs the job in `after()` with a heartbeat row. The job is idempotent:
 * duplicated or overlapping triggers never publish a post twice.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "publish-due-posts", (ctx) => runPublishDuePosts(ctx));
}

// Vercel Cron (the safety net) calls with GET.
export function GET(request: Request): Response {
  return handleCronRequest(request, "publish-due-posts", (ctx) => runPublishDuePosts(ctx));
}
