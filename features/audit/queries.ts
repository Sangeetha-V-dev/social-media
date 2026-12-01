import "server-only";

import { listWorkspaceMembers } from "@/features/team/queries";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { logger } from "@/lib/logger";
import { zonedDateTimeToUtc } from "@/lib/utils/timezone";

import { auditActionLikePattern, type AuditFilters } from "./schemas";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_PAGE_SIZE,
  decodeKeysetCursor,
  keysetFilter,
  toKeysetPage,
  type ActivityLogDto,
  type AuditActorOptionDto,
  type AuditActorType,
  type KeysetPage,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

function toActorType(value: string): AuditActorType {
  return (AUDIT_ACTOR_TYPES as readonly string[]).includes(value) ? (value as AuditActorType) : "system";
}

/**
 * UTC instant at which `date` (`YYYY-MM-DD`) starts in the workspace time zone. A few zones
 * skip midnight on the day the clocks change; the day then starts at 01:00.
 */
export function dayStartUtc(date: string, timeZone: string): string {
  for (const time of ["00:00", "01:00"]) {
    try {
      return zonedDateTimeToUtc(date, time, timeZone).utc;
    } catch {
      // Try the next candidate.
    }
  }
  return `${date}T00:00:00.000Z`;
}

/** The calendar day after `date`, as `YYYY-MM-DD`. */
export function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

/**
 * One page of the audit log, newest first. Owners and admins only: every other caller gets
 * the not-found page (and Row Level Security returns no rows to them anyway).
 *
 * Keyset pagination on `(created_at, id)`, so a page stays correct while new entries are
 * written. `from` and `to` are calendar days in the workspace time zone, both inclusive.
 *
 * @param cursor Opaque cursor from a previous page (`nextCursor` or `previousCursor`).
 *               Anything else is ignored and gives the first page.
 */
export async function listActivityLogs(
  workspaceSlug: string,
  filters: AuditFilters = {},
  cursor?: string | null,
): Promise<KeysetPage<ActivityLogDto>> {
  const ctx = await requireWorkspacePermission(workspaceSlug, "audit.read");
  const { workspace, supabase } = ctx;
  const position = decodeKeysetCursor(cursor);
  const backwards = position?.direction === "prev";

  let query = supabase
    .from("activity_logs")
    .select(
      "id, action, actor_type, actor_id, entity_type, entity_id, metadata, ip_address, user_agent, created_at",
    )
    .eq("workspace_id", workspace.id);

  if (filters.actor) query = query.eq("actor_id", filters.actor);
  if (filters.action) query = query.like("action", auditActionLikePattern(filters.action));
  if (filters.entity) query = query.eq("entity_type", filters.entity);
  if (filters.from) query = query.gte("created_at", dayStartUtc(filters.from, workspace.timezone));
  if (filters.to) query = query.lt("created_at", dayStartUtc(nextDay(filters.to), workspace.timezone));
  if (position) query = query.or(keysetFilter(position));

  const [{ data, error }, members] = await Promise.all([
    query
      .order("created_at", { ascending: backwards })
      .order("id", { ascending: backwards })
      .limit(AUDIT_PAGE_SIZE + 1),
    // Names only decorate the list: without them the entries are still shown.
    listWorkspaceMembers(workspaceSlug).catch(() => null),
  ]);

  if (error) {
    logger.error("Audit log list failed", {
      workspaceId: workspace.id,
      code: error.code,
      reason: error.message,
    });
    throw new Error("Audit log list failed");
  }

  const names = new Map<string, string>();
  for (const member of members ?? []) {
    const label = member.fullName ?? member.email;
    if (label) names.set(member.userId, label);
  }

  const rows: ActivityLogDto[] = data.map((row) => ({
    id: row.id,
    action: row.action,
    actorType: toActorType(row.actor_type),
    actorId: row.actor_id,
    actorName: row.actor_id ? (names.get(row.actor_id) ?? null) : null,
    entityType: row.entity_type,
    entityId: row.entity_id,
    metadata: row.metadata,
    ipAddress: typeof row.ip_address === "string" ? row.ip_address : null,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  }));

  return toKeysetPage(rows, AUDIT_PAGE_SIZE, position);
}

/** Current members, for the "Person" filter. Owners and admins only. */
export async function listAuditActors(workspaceSlug: string): Promise<AuditActorOptionDto[]> {
  await requireWorkspacePermission(workspaceSlug, "audit.read");
  const members = await listWorkspaceMembers(workspaceSlug);
  return members
    .map((member) => ({
      userId: member.userId,
      label: member.fullName ?? member.email ?? "Member without a name",
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
