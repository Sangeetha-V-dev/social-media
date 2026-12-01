import type { Route } from "next";
import Form from "next/form";
import Link from "next/link";

import { FilterBar } from "@/components/shared/filter-bar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

import { AUDIT_ACTION_GROUPS, AUDIT_ENTITY_TYPES, auditEntityLabel } from "../labels";
import { hasAuditFilters, type AuditFilters } from "../schemas";
import type { AuditActorOptionDto } from "../types";

export type AuditFilterBarProps = {
  /** The audit log page without a query: the form target and the "Clear" link. */
  baseHref: Route;
  filters: AuditFilters;
  /** Current members, or null when the list could not be read (the filter is then left out). */
  actors: readonly AuditActorOptionDto[] | null;
  /** IANA zone the date range is read in. Shown so the range is not ambiguous. */
  timeZone: string;
};

/**
 * Filters of the audit log. A plain GET form: the filters live in the URL, the server
 * renders the result, and it works without JavaScript. Submitting drops the cursor, so a
 * new filter always starts on the first page.
 */
export function AuditFilterBar({ baseHref, filters, actors, timeZone }: AuditFilterBarProps) {
  // A filter value that came from a link but is not in a list is still shown as selected.
  const actionOptions = AUDIT_ACTION_GROUPS.some((group) => group.prefix === filters.action)
    ? AUDIT_ACTION_GROUPS
    : filters.action
      ? [...AUDIT_ACTION_GROUPS, { prefix: filters.action, label: filters.action }]
      : AUDIT_ACTION_GROUPS;
  const entityOptions =
    filters.entity && !AUDIT_ENTITY_TYPES.includes(filters.entity)
      ? [...AUDIT_ENTITY_TYPES, filters.entity]
      : AUDIT_ENTITY_TYPES;
  const actorOptions =
    actors && filters.actor && !actors.some((actor) => actor.userId === filters.actor)
      ? [...actors, { userId: filters.actor, label: "Former member" }]
      : actors;

  return (
    <Form action={baseHref}>
      <FilterBar
        label="Filter the audit log"
        actions={
          <>
            {hasAuditFilters(filters) ? (
              <Link href={baseHref} className={buttonVariants({ variant: "ghost" })}>
                Clear filters
              </Link>
            ) : null}
            <Button type="submit" variant="secondary">
              Apply filters
            </Button>
          </>
        }
      >
        {actorOptions ? (
          <Field label="Person" className="w-full sm:w-44">
            <Select name="actor" defaultValue={filters.actor ?? ""}>
              <option value="">Everyone</option>
              {actorOptions.map((actor) => (
                <option key={actor.userId} value={actor.userId}>
                  {actor.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Action" className="w-full sm:w-44">
          <Select name="action" defaultValue={filters.action ?? ""}>
            <option value="">All actions</option>
            {actionOptions.map((group) => (
              <option key={group.prefix} value={group.prefix}>
                {group.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Entity" className="w-full sm:w-44">
          <Select name="entity" defaultValue={filters.entity ?? ""}>
            <option value="">All entities</option>
            {entityOptions.map((entity) => (
              <option key={entity} value={entity}>
                {auditEntityLabel(entity)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From" className="w-[calc(50%-0.375rem)] sm:w-40">
          <Input type="date" name="from" defaultValue={filters.from ?? ""} max={filters.to} />
        </Field>
        <Field label="To" className="w-[calc(50%-0.375rem)] sm:w-40">
          <Input type="date" name="to" defaultValue={filters.to ?? ""} min={filters.from} />
        </Field>
      </FilterBar>
      <p className="mt-2 text-xs text-muted">Dates are days in the workspace time zone ({timeZone}).</p>
    </Form>
  );
}
