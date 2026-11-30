import { runAutomations } from "@/features/automations/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * Every minute: enqueue due schedule runs, finish runs whose approval was decided, then
 * claim and execute queued automation runs (docs/API_DOCUMENTATION.md section 3.4,
 * docs/PROJECT_ARCHITECTURE.md section 10). Auth (`Authorization: Bearer <CRON_SECRET>`),
 * the 202 answer, `after()` and the heartbeat are in `handleCronRequest`.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "run-automations", (ctx) => runAutomations(ctx));
}

// Vercel Cron calls with GET.
export function GET(request: Request): Response {
  return POST(request);
}
