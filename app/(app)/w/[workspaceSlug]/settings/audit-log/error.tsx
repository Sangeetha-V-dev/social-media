"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function AuditLogError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The audit log could not be loaded" />;
}
