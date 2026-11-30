import { runTrainPredictions } from "@/features/predictions/worker";
import { handleCronRequest } from "@/lib/cron/run-job";

/**
 * /api/cron/train-predictions — daily at 03:00 UTC (docs/API_DOCUMENTATION.md 3.4).
 * `handleCronRequest` verifies `Authorization: Bearer <CRON_SECRET>`, answers 202 at once
 * and runs the job in `after()` with a heartbeat row.
 */
export const maxDuration = 300;

export function POST(request: Request): Response {
  return handleCronRequest(request, "train-predictions", (ctx) => runTrainPredictions(ctx));
}

// Vercel Cron calls with GET.
export function GET(request: Request): Response {
  return POST(request);
}
