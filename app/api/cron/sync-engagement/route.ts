import { expireSuggestions, runSentimentBatch } from "@/features/ai-replies/worker";
import { runSyncEngagement } from "@/features/engagement/worker";
import { handleCronRequest } from "@/lib/cron/run-job";
import { logger } from "@/lib/logger";

/**
 * Every 5 minutes: retry stored webhook events, then poll comments and conversations
 * (docs/API_DOCUMENTATION.md section 3.4), then label the sentiment of new comments and close
 * AI reply suggestions that can no longer be approved. Auth, the 202 answer, `after()` and
 * the heartbeat are in `handleCronRequest`.
 */
export const maxDuration = 300;

/** The sentiment batch never takes more than this, whatever is left of the sync budget. */
const SENTIMENT_BUDGET_MS = 30_000;
/** Kept for sentiment even when the sync used its whole budget. */
const SENTIMENT_MIN_BUDGET_MS = 5_000;

export function POST(request: Request): Response {
  return handleCronRequest(request, "sync-engagement", async (ctx) => {
    const stats = await runSyncEngagement(ctx, {
      // Features do not import each other's workers: the sentiment batch is handed in here.
      runSentiment: async ({ remainingMs }) => ({
        ...(await runSentimentBatch({
          limit: 100,
          timeBudgetMs: Math.min(Math.max(remainingMs, SENTIMENT_MIN_BUDGET_MS), SENTIMENT_BUDGET_MS),
        })),
      }),
    });

    try {
      const expired = await expireSuggestions();
      return { ...stats, aiSuggestionsExpired: expired.expired, aiSuggestionsSuperseded: expired.superseded };
    } catch (error) {
      logger.error("cron.sync_engagement.expire_suggestions_failed", {
        runId: ctx.runId,
        reason: error instanceof Error ? error.name : "unknown",
      });
      return stats;
    }
  });
}

// Vercel Cron calls with GET.
export function GET(request: Request): Response {
  return POST(request);
}
