"use client";

import { RotateCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

import { resolveVerificationAction, retryVariantAction } from "../actions";

type TargetProps = {
  workspaceSlug: string;
  variantId: string;
  /** "Facebook (Acme Bakery)", for labels and messages. */
  targetName: string;
};

/** "Retry" for a failed target. A new job is queued and tried at once. */
export function RetryVariantButton({ workspaceSlug, variantId, targetName }: TargetProps) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  async function retry() {
    setPending(true);
    try {
      const result = await retryVariantAction({ workspaceSlug, variantId });
      if (!result.ok) {
        toast.error("The retry was not started", result.error.message);
        return;
      }
      toast.success("Retry started", `Publishing to ${targetName} again.`);
      router.refresh();
    } catch {
      toast.error("The retry was not started", "The request did not reach the server. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Button variant="secondary" size="sm" loading={pending} onClick={() => void retry()}>
      <RotateCw aria-hidden="true" className="size-4" />
      Retry
      <span className="sr-only"> publishing to {targetName}</span>
    </Button>
  );
}

/**
 * For a target whose outcome is unknown: the person checks the account and says what happened.
 * "Retry" asks for confirmation because it can create a second public post.
 */
export function VerificationPanel({ workspaceSlug, variantId, targetName }: TargetProps) {
  const router = useRouter();
  const toast = useToast();
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [pending, setPending] = useState<"published" | "retry" | null>(null);
  const [confirmRetry, setConfirmRetry] = useState(false);

  async function resolve(resolution: "published" | "retry") {
    setPending(resolution);
    setUrlError(null);
    try {
      const result = await resolveVerificationAction({
        workspaceSlug,
        variantId,
        resolution,
        ...(resolution === "published" && url.trim() ? { externalPostUrl: url.trim() } : {}),
      });
      if (!result.ok) {
        const fieldError = result.error.fieldErrors?.externalPostUrl?.[0];
        if (fieldError) setUrlError(fieldError);
        else toast.error("This could not be saved", result.error.message);
        return;
      }
      toast.success(
        resolution === "published" ? "Marked as published" : "Retry started",
        resolution === "published" ? `${targetName} is recorded as published.` : `Publishing to ${targetName} again.`,
      );
      router.refresh();
    } catch {
      toast.error("This could not be saved", "The request did not reach the server. Try again.");
    } finally {
      setPending(null);
      setConfirmRetry(false);
    }
  }

  return (
    <section
      aria-label={`Check ${targetName}`}
      className="flex flex-col gap-3 rounded-control border border-warning bg-warning-soft px-3 py-3"
    >
      <div className="flex flex-col gap-1">
        <h4 className="text-sm font-semibold text-text">Check this account before doing anything else</h4>
        <p className="text-sm text-text">
          The post was sent, but the platform did not confirm it. Open {targetName} and look for the post. If it is
          there, mark it as published. Retry only if it is not there: a retry publishes it again.
        </p>
      </div>
      <Field label="Link to the post (optional)" error={urlError ?? undefined}>
        <Input
          type="url"
          inputMode="url"
          placeholder="https://"
          value={url}
          maxLength={2000}
          disabled={pending !== null}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" loading={pending === "published"} disabled={pending !== null} onClick={() => void resolve("published")}>
          Mark as published
        </Button>
        <Button variant="secondary" size="sm" disabled={pending !== null} onClick={() => setConfirmRetry(true)}>
          <RotateCw aria-hidden="true" className="size-4" />
          Retry
        </Button>
      </div>
      <ConfirmDialog
        open={confirmRetry}
        onCancel={() => setConfirmRetry(false)}
        onConfirm={() => void resolve("retry")}
        title="Publish again?"
        description={`If the first try did reach ${targetName}, the post will appear there twice. Retry only after you checked that it is not there.`}
        confirmLabel="Publish again"
        loading={pending === "retry"}
      />
    </section>
  );
}
