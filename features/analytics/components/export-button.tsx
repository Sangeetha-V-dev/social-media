"use client";

import { Download } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";

export type ExportButtonProps = {
  /** Address of the CSV export for the current filter (built on the server). */
  href: string;
  /** Suggested file name, used if the response does not carry one. */
  fileName: string;
};

function fileNameFrom(header: string | null, fallback: string): string {
  const match = header ? /filename="([^"]+)"/.exec(header) : null;
  return match?.[1] ?? fallback;
}

/**
 * Downloads the CSV. Rendered only for roles with `analytics.export`; the Route Handler
 * checks the permission again. A refusal (rate limit, lost session) is shown as a message
 * instead of a saved error file.
 */
export function ExportButton({ href, fileName }: ExportButtonProps) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const response = await fetch(href, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) {
        const reason =
          response.status === 429
            ? "You have reached the limit of 5 exports per hour. Try again later."
            : response.status === 401
              ? "Your session has ended. Sign in again."
              : response.status === 403
                ? "Your role does not allow exporting analytics."
                : "The export could not be created. Try again.";
        toast.error("Export failed", reason);
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileNameFrom(response.headers.get("Content-Disposition"), fileName);
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success("Export downloaded", "The CSV has the daily numbers of the current filter.");
    } catch {
      toast.error("Export failed", "The export could not be downloaded. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="secondary" onClick={download} loading={busy}>
      {busy ? null : <Download aria-hidden="true" className="size-4" />}
      Export CSV
    </Button>
  );
}
