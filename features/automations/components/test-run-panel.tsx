"use client";

import { FlaskConical } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Radio } from "@/components/ui/radio";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ACTION_LABELS, CONDITIONS_BY_TRIGGER, type ActionType } from "@/lib/automations/definition";
import { SENTIMENTS, type AutomationTriggerType, type Sentiment } from "@/lib/automations/types";

import { testWorkflowAction } from "../actions";
import type { BuilderAccountDto, DryRunResultDto, DryRunStepDto, RecentEventDto } from "../types";
import { formatRunTime } from "./workflow-list";

export type TestRunPanelProps = {
  workspaceSlug: string;
  workflowId: string;
  trigger: AutomationTriggerType;
  timezone: string;
  accounts: readonly BuilderAccountDto[];
  /** Recent comments or messages. Their text is untrusted and rendered as plain text. */
  recentEvents: readonly RecentEventDto[];
};

const OUTCOME: Readonly<Record<DryRunStepDto["outcome"], { label: string; variant: BadgeVariant }>> = {
  matched: { label: "Matches", variant: "success" },
  not_matched: { label: "Does not match", variant: "neutral" },
  would_run: { label: "Would run", variant: "success" },
  would_skip: { label: "Would be skipped", variant: "neutral" },
  would_wait: { label: "Would wait for approval", variant: "warning" },
  would_fail: { label: "Would fail", variant: "danger" },
};

const SENTIMENT_LABELS: Readonly<Record<Sentiment, string>> = { positive: "Positive", neutral: "Neutral", negative: "Negative" };

function stepTitle(step: DryRunStepDto): string {
  if (step.kind === "conditions") return `Condition ${step.index + 1}`;
  return `Action ${step.index + 1}: ${ACTION_LABELS[step.type as ActionType] ?? step.type}`;
}

/** Dry run of the saved workflow. It shows what each step would do and sends nothing. */
export function TestRunPanel({ workspaceSlug, workflowId, trigger, timezone, accounts, recentEvents }: TestRunPanelProps) {
  const engagement = trigger === "comment_received" || trigger === "message_received";
  const conditions = CONDITIONS_BY_TRIGGER[trigger];
  const [source, setSource] = useState<"sample" | "recent">("sample");
  const [text, setText] = useState("");
  const [sentiment, setSentiment] = useState<Sentiment | "">("");
  const [accountId, setAccountId] = useState("");
  const [authorIsNew, setAuthorIsNew] = useState(false);
  const [recentId, setRecentId] = useState(recentEvents[0]?.entityId ?? "");
  const [result, setResult] = useState<DryRunResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const response = await testWorkflowAction({
        workspaceSlug,
        workflowId,
        event:
          source === "recent" && recentId
            ? { kind: "recent", entityId: recentId }
            : {
                kind: "sample",
                ...(engagement && text !== "" ? { text } : {}),
                ...(sentiment !== "" ? { sentiment } : {}),
                ...(accountId !== "" ? { accountId } : {}),
                ...(conditions.includes("author_is_new") ? { authorIsNew } : {}),
              },
      });
      if (!response.ok) {
        setResult(null);
        setError(response.error.message);
        return;
      }
      setResult(response.data);
    });
  }

  return (
    <section aria-labelledby="test-run-heading" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="test-run-heading" className="text-lg font-semibold text-text">
          Test run
        </h2>
        <p className="text-sm text-muted">
          Tries the saved workflow against an example and shows what each step would do. Nothing is sent, changed or written to the run history. Save
          your changes first: the test uses the saved steps.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        {engagement && recentEvents.length > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-text">Test with</legend>
            <Radio name="test-source" label="A sample you describe" checked={source === "sample"} disabled={isPending} onChange={() => setSource("sample")} />
            <Radio
              name="test-source"
              label={trigger === "comment_received" ? "A recent comment" : "A recent message"}
              checked={source === "recent"}
              disabled={isPending}
              onChange={() => setSource("recent")}
            />
          </fieldset>
        ) : null}

        {source === "recent" && recentEvents.length > 0 ? (
          <Field label={trigger === "comment_received" ? "Comment" : "Message"}>
            <Select value={recentId} disabled={isPending} onChange={(event) => setRecentId(event.target.value)}>
              {recentEvents.map((item) => (
                <option key={item.entityId} value={item.entityId}>
                  {/* Untrusted platform text: an option renders text only. */}
                  {`${formatRunTime(item.occurredAt, timezone)} · ${item.authorName ?? "Unknown author"}: ${item.preview}`}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {engagement ? (
              <Field label="Sample text" hint="What the comment or message says." className="md:col-span-2">
                <Textarea rows={2} value={text} maxLength={2000} disabled={isPending} onChange={(event) => setText(event.target.value)} />
              </Field>
            ) : null}
            {conditions.includes("sentiment") ? (
              <Field label="Sample sentiment">
                <Select
                  value={sentiment}
                  disabled={isPending}
                  onChange={(event) => setSentiment(SENTIMENTS.find((item) => item === event.target.value) ?? "")}
                >
                  <option value="">Not known</option>
                  {SENTIMENTS.map((item) => (
                    <option key={item} value={item}>
                      {SENTIMENT_LABELS[item]}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {trigger !== "schedule" && accounts.length > 0 ? (
              <Field label="Sample account">
                <Select value={accountId} disabled={isPending} onChange={(event) => setAccountId(event.target.value)}>
                  <option value="">First account the workflow applies to</option>
                  {accounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.displayName} ({account.platformLabel})
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {conditions.includes("author_is_new") ? (
              <Checkbox label="The author has not written before" checked={authorIsNew} disabled={isPending} onChange={(event) => setAuthorIsNew(event.target.checked)} />
            ) : null}
          </div>
        )}

        <div>
          <Button type="submit" loading={isPending}>
            <FlaskConical aria-hidden="true" className="size-4" />
            Run test
          </Button>
        </div>
      </form>

      <FormError message={error} />

      <div aria-live="polite" className="flex flex-col gap-3">
        {result ? (
          <>
            <p className="rounded-control border border-border bg-surface px-3 py-2 text-sm text-text">
              {result.conditionsMatched
                ? "The conditions match. This is what the actions would do. Nothing was sent."
                : "The conditions do not match, so no action would run. Nothing was sent."}
            </p>
            {result.steps.length === 0 ? <p className="text-sm text-muted">This workflow has no conditions.</p> : null}
            <ol className="flex flex-col gap-2">
              {result.steps.map((step) => (
                <li key={`${step.kind}-${step.index}`} className="flex flex-col gap-1 rounded-control border border-border bg-surface px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-text">{stepTitle(step)}</span>
                    <Badge variant={OUTCOME[step.outcome].variant}>{OUTCOME[step.outcome].label}</Badge>
                  </div>
                  <p className="text-sm text-muted">{step.message}</p>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </div>
    </section>
  );
}
