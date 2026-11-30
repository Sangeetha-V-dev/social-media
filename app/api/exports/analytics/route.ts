import { toCsv } from "@/features/analytics/csv";
import { buildExportRows, EXPORT_HEADERS } from "@/features/analytics/mappers";
import { getAnalyticsOverview } from "@/features/analytics/queries";
import { analyticsExportQuerySchema } from "@/features/analytics/schemas";
import { logActivity } from "@/lib/audit/log";
import { can } from "@/lib/dal/permissions";
import { lookupWorkspace } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { rateLimit } from "@/lib/security/rate-limit";

/**
 * GET /api/exports/analytics?workspace&from&to&accounts&format=csv
 * docs/API_DOCUMENTATION.md 3.5, docs/SECURITY_ARCHITECTURE.md sections 8 and 10.
 *
 * A public endpoint like every Route Handler: session → membership → `analytics.export`
 * → query validation → rate limit (5 per hour per user) → read → audit log.
 * It only reads, so GET is correct and no Origin check is needed; the response is an
 * attachment and is never cached.
 */

const NO_STORE = { "Cache-Control": "no-store" } as const;

function refuse(status: number, error: string, extra: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers: { ...NO_STORE, ...extra } });
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const parsed = analyticsExportQuerySchema.safeParse({
    workspace: url.searchParams.get("workspace") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    accounts: url.searchParams.getAll("accounts"),
    format: url.searchParams.get("format") ?? undefined,
  });
  // The slug is needed before anything can be checked; a caller without a session still gets 401.
  const slug = parsed.success ? parsed.data.workspace : (url.searchParams.get("workspace") ?? "");

  const lookup = await lookupWorkspace(slug);
  if (lookup.status === "unauthenticated") return refuse(401, "Sign in to continue.");
  // The same answer for "no such workspace" and "not a member".
  if (lookup.status === "not_found") return refuse(404, "Workspace not found.");
  const ctx = lookup.ctx;

  if (!can(ctx.role, "analytics.export")) {
    logger.warn("Permission denied", {
      permission: "analytics.export",
      role: ctx.role,
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
    });
    return refuse(403, "Your role does not allow exporting analytics.");
  }

  if (!parsed.success) return refuse(400, "Check the date range and the account filter.");
  const { from, to, accounts } = parsed.data;

  const limit = await rateLimit("dataExport", ctx.user.id);
  if (!limit.allowed) {
    return refuse(429, "Too many exports. Try again later.", {
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  let csv: string;
  let rowCount: number;
  try {
    // Reads through the caller's session (Row Level Security applies) and checks `analytics.read`.
    const overview = await getAnalyticsOverview(ctx.workspace.slug, { from, to }, accounts);
    const rows = buildExportRows(overview.points);
    rowCount = rows.length;
    csv = toCsv(EXPORT_HEADERS, rows);
  } catch (error) {
    logger.error("Analytics export failed", { workspaceId: ctx.workspace.id, error });
    return refuse(500, "The export could not be created. Try again.");
  }

  await logActivity(
    ctx,
    "analytics.exported",
    { type: "analytics_export" },
    { from, to, account_count: accounts.length, format: "csv", rows: rowCount },
  );

  // The slug matches ^[a-z0-9-]{3,40}$ and the dates are validated, so the name is header-safe.
  const fileName = `analytics-${ctx.workspace.slug}-${from}_${to}.csv`;
  return new Response(csv, {
    status: 200,
    headers: {
      ...NO_STORE,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
