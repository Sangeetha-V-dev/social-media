"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function SelectAccountsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="The accounts to choose from could not be loaded" />;
}
