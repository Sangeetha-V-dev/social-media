"use client";

import { RouteError } from "@/features/workspaces/components/route-error";

export default function PredictionsError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteError error={error} retry={retry} title="Predictions could not be loaded" />;
}
