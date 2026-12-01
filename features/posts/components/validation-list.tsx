import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";

import type { PostIssueDto, PostValidationDto } from "../types";

export type ValidationListProps = {
  /** Null until the first check has answered. */
  validation: PostValidationDto | null;
  /** True while a newer check is running. */
  checking: boolean;
  /** Set when the check itself failed (network, server). */
  error?: string | null;
};

export function countErrors(validation: PostValidationDto | null): number {
  if (!validation) return 0;
  const all = [...validation.postIssues, ...validation.variants.flatMap((variant) => variant.issues)];
  return all.filter((issue) => issue.severity === "error").length;
}

function IssueItem({ issue }: { issue: PostIssueDto }) {
  const isError = issue.severity === "error";
  const Icon = isError ? CircleAlert : TriangleAlert;
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${isError ? "text-danger" : "text-warning"}`} />
      <span className="min-w-0 wrap-anywhere text-text">
        <span className="font-medium">{isError ? "Error: " : "Warning: "}</span>
        {issue.message}
      </span>
    </li>
  );
}

/**
 * Result of live validation, grouped by account so every problem names its platform. Errors
 * block submitting and scheduling; warnings do not.
 */
export function ValidationList({ validation, checking, error }: ValidationListProps) {
  const errors = countErrors(validation);

  return (
    <section aria-labelledby="validation-heading" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="validation-heading" className="text-sm font-medium text-text">
          Checks
        </h2>
        <p role="status" aria-live="polite" className="text-xs text-muted">
          {error
            ? error
            : !validation
              ? "Checking the post…"
              : errors > 0
                ? `${errors} ${errors === 1 ? "error" : "errors"} to fix before this post can be submitted`
                : checking
                  ? "Checking the post…"
                  : "No errors"}
        </p>
      </div>

      {validation && validation.postIssues.length > 0 ? (
        <ul aria-label="Post" className="flex flex-col gap-1.5">
          {validation.postIssues.map((issue) => (
            <IssueItem key={`${issue.code}-${issue.field}`} issue={issue} />
          ))}
        </ul>
      ) : null}

      {validation?.variants.map((variant) => (
        <div key={variant.accountId} className="flex flex-col gap-1.5 border-t border-border pt-3">
          <h3 className="flex items-center gap-2 text-sm font-medium text-text">
            <PlatformIcon platform={variant.platform} size="sm" decorative />
            <span className="min-w-0 truncate">
              {platformName(variant.platform)} · {variant.accountName}
            </span>
          </h3>
          {variant.issues.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted">
              <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
              Ready for {platformName(variant.platform)}
            </p>
          ) : (
            <ul aria-label={`${platformName(variant.platform)} · ${variant.accountName}`} className="flex flex-col gap-1.5">
              {variant.issues.map((issue, index) => (
                <IssueItem key={`${issue.code}-${issue.field}-${index}`} issue={issue} />
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
