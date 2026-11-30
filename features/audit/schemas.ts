import { z } from "zod";

import { cursorSchema, uuidSchema } from "@/lib/validations/common";

/**
 * Filters of the audit log, as they arrive in the URL. Pure and client-safe.
 * Every value is request input: the query uses only what passes these rules.
 */

/** `member`, `member.`, `member.role_changed`: lower-case segments separated by dots. */
export const auditActionPrefixSchema = z
  .string()
  .trim()
  .max(80)
  .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*\.?$/, "Invalid action");

export const auditEntityTypeSchema = z
  .string()
  .trim()
  .max(60)
  .regex(/^[a-z0-9_]+$/, "Invalid entity type");

/** Calendar day `YYYY-MM-DD` that really exists. */
export const auditDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Unknown date");

export const auditFiltersSchema = z.object({
  actor: uuidSchema.optional(),
  action: auditActionPrefixSchema.optional(),
  entity: auditEntityTypeSchema.optional(),
  from: auditDateSchema.optional(),
  to: auditDateSchema.optional(),
});

export type AuditFilters = z.output<typeof auditFiltersSchema>;

export const AUDIT_FILTER_KEYS = ["actor", "action", "entity", "from", "to"] as const;
export type AuditFilterKey = (typeof AUDIT_FILTER_KEYS)[number];

type SearchParams = Readonly<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return single === undefined || single === "" ? undefined : single;
}

/**
 * Reads the filters from `searchParams`. A value that fails its rule is dropped (the list
 * is then simply not filtered by it) instead of failing the page. A range given backwards
 * is swapped.
 */
export function parseAuditFilters(searchParams: SearchParams): AuditFilters {
  const filters: AuditFilters = {};
  const actor = uuidSchema.safeParse(first(searchParams.actor));
  if (actor.success) filters.actor = actor.data;
  const action = auditActionPrefixSchema.safeParse(first(searchParams.action));
  if (action.success) filters.action = action.data;
  const entity = auditEntityTypeSchema.safeParse(first(searchParams.entity));
  if (entity.success) filters.entity = entity.data;
  const from = auditDateSchema.safeParse(first(searchParams.from));
  if (from.success) filters.from = from.data;
  const to = auditDateSchema.safeParse(first(searchParams.to));
  if (to.success) filters.to = to.data;

  if (filters.from && filters.to && filters.from > filters.to) {
    [filters.from, filters.to] = [filters.to, filters.from];
  }
  return filters;
}

/** The raw cursor from the URL, or undefined when it does not look like one. */
export function parseAuditCursor(searchParams: SearchParams): string | undefined {
  const parsed = cursorSchema.safeParse(first(searchParams.cursor));
  return parsed.success ? parsed.data : undefined;
}

/** Filters as a query object for `routes.workspace(slug).settings.auditLog(query)`. */
export function auditFiltersToQuery(
  filters: AuditFilters,
  cursor?: string | null,
): Record<string, string | undefined> {
  return {
    actor: filters.actor,
    action: filters.action,
    entity: filters.entity,
    from: filters.from,
    to: filters.to,
    cursor: cursor ?? undefined,
  };
}

export function hasAuditFilters(filters: AuditFilters): boolean {
  return AUDIT_FILTER_KEYS.some((key) => filters[key] !== undefined);
}

/** Escapes the LIKE wildcards so a prefix such as `post_` matches only itself. */
export function auditActionLikePattern(prefix: string): string {
  return `${prefix.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}
