"use client";

import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { MISSING_VALUE } from "@/lib/utils/format";

import { auditActionLabel, auditActorFallback, auditEntityLabel } from "../labels";
import type { ActivityLogDto } from "../types";

/** An audit entry plus its time as text, formatted on the server in the workspace time zone. */
export type AuditLogRow = ActivityLogDto & {
  createdAtLabel: string;
};

export type AuditLogTableProps = {
  rows: readonly AuditLogRow[];
  /** IANA zone the times are shown in. */
  timeZone: string;
};

function actorLabel(row: ActivityLogDto): string {
  return row.actorName ?? auditActorFallback(row.actorType, row.actorId);
}

/** True for `{}`, `[]` and null: there is nothing to show. */
function isEmptyMetadata(metadata: ActivityLogDto["metadata"]): boolean {
  if (metadata === null) return true;
  if (typeof metadata !== "object") return false;
  return Array.isArray(metadata) ? metadata.length === 0 : Object.keys(metadata).length === 0;
}

function DetailRow({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted">{term}</dt>
      <dd className="wrap-anywhere text-text">{children}</dd>
    </div>
  );
}

/**
 * The audit log as a table (stacked cards below `md`) with a details drawer per entry.
 * Everything from an entry is rendered as plain text: metadata comes from user and platform
 * input and is never interpreted as markup.
 */
export function AuditLogTable({ rows, timeZone }: AuditLogTableProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = rows.find((row) => row.id === selectedId) ?? null;

  return (
    <>
      <Table>
        <TableCaption>Audit log entries, newest first. Times are in {timeZone}.</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Person</TableHead>
            <TableHead>Action</TableHead>
            <TableHead>Entity</TableHead>
            <TableHead>
              <span className="sr-only">Details</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const action = auditActionLabel(row.action);
            return (
              <TableRow key={row.id}>
                <TableCell label="When" className="whitespace-nowrap text-muted tabular-nums">
                  <time dateTime={row.createdAt}>{row.createdAtLabel}</time>
                </TableCell>
                <TableCell label="Person">
                  <span className="min-w-0 wrap-anywhere">{actorLabel(row)}</span>
                </TableCell>
                <TableCell label="Action">
                  <span className="min-w-0 font-medium wrap-anywhere">{action}</span>
                </TableCell>
                <TableCell label="Entity">
                  <span className="text-muted">{auditEntityLabel(row.entityType) ?? MISSING_VALUE}</span>
                </TableCell>
                <TableCell className="md:text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Details: ${action}, ${row.createdAtLabel}`}
                    onClick={() => setSelectedId(row.id)}
                  >
                    Details
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Drawer
        open={selected !== null}
        onClose={() => setSelectedId(null)}
        title={selected ? auditActionLabel(selected.action) : "Entry details"}
        description={selected ? `${selected.createdAtLabel} (${timeZone})` : undefined}
      >
        {selected ? (
          <dl className="flex flex-col gap-4">
            <DetailRow term="Person">
              {actorLabel(selected)}{" "}
              {selected.actorType !== "user" ? <Badge>{selected.actorType}</Badge> : null}
            </DetailRow>
            <DetailRow term="Action name">
              <code className="font-mono text-xs">{selected.action}</code>
            </DetailRow>
            <DetailRow term="Entity">
              {auditEntityLabel(selected.entityType) ?? MISSING_VALUE}
              {selected.entityId ? (
                <span className="block font-mono text-xs text-muted">{selected.entityId}</span>
              ) : null}
            </DetailRow>
            <DetailRow term="IP address">{selected.ipAddress ?? MISSING_VALUE}</DetailRow>
            <DetailRow term="Browser or client">{selected.userAgent ?? MISSING_VALUE}</DetailRow>
            <DetailRow term="Details">
              {isEmptyMetadata(selected.metadata) ? (
                <span className="text-muted">No further details were recorded.</span>
              ) : (
                <pre
                  // Scrolls on its own; focusable so the keyboard can scroll it.
                  tabIndex={0}
                  aria-label="Recorded details"
                  className="max-h-96 overflow-auto rounded-control border border-border bg-surface-2 p-3 font-mono text-xs whitespace-pre-wrap text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {JSON.stringify(selected.metadata, null, 2)}
                </pre>
              )}
            </DetailRow>
          </dl>
        ) : null}
      </Drawer>
    </>
  );
}
