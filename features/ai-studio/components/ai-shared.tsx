"use client";

import { Check, Copy, FlaskConical, Lock, PenLine } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useMemo,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
} from "react";

import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import type { PlatformId } from "@/config/platforms";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";
import type { ActionResult } from "@/lib/utils/result";

import { createDraftFromAiAction } from "../actions";
import type { AiStatusDto, AiUsageDto, GenerationMeta } from "../types";

/*
 * Pieces shared by the AI Studio page and the composer assistant.
 *
 * Every generated text is rendered as a text node inside `whitespace-pre-wrap`: it is never
 * parsed as HTML or Markdown.
 */

const CREDITS_EXHAUSTED =
  "This workspace has used all of its AI credits for this month. They renew on the first day of next month.";

type AiToolsValue = {
  workspaceSlug: string;
  /** Why the tools are disabled (AI switched off, or no credits left). Null when usable. */
  blockedReason: string | null;
  /** True when the provider is the fake one: results are labelled as synthetic test output. */
  synthetic: boolean;
  /** Null when the usage could not be read. */
  usage: AiUsageDto | null;
  /** Platforms a text can be written for: those whose limits the app knows. */
  platforms: readonly PlatformId[];
  reportUsage: (usage: AiUsageDto) => void;
  reportLimitReached: () => void;
};

const AiToolsContext = createContext<AiToolsValue | null>(null);

export type AiToolsProviderProps = {
  workspaceSlug: string;
  status: AiStatusDto;
  platforms: readonly PlatformId[];
  children: ReactNode;
};

/** Holds the AI status of the page and keeps the credit usage current after each generation. */
export function AiToolsProvider({ workspaceSlug, status, platforms, children }: AiToolsProviderProps) {
  const [usage, setUsage] = useState(status.usage);

  const value = useMemo<AiToolsValue>(() => {
    const blockedReason = !status.available
      ? (status.unavailableReason ?? "AI is not available right now.")
      : usage !== null && usage.remaining !== null && usage.remaining <= 0
        ? CREDITS_EXHAUSTED
        : null;
    return {
      workspaceSlug,
      blockedReason,
      synthetic: status.synthetic,
      usage,
      platforms,
      reportUsage: setUsage,
      reportLimitReached: () =>
        setUsage((current) => (current && current.limit !== null ? { ...current, used: current.limit, remaining: 0 } : current)),
    };
  }, [workspaceSlug, status.available, status.unavailableReason, status.synthetic, usage, platforms]);

  return <AiToolsContext value={value}>{children}</AiToolsContext>;
}

export function useAiTools(): AiToolsValue {
  const value = useContext(AiToolsContext);
  if (!value) throw new Error("useAiTools must be used inside <AiToolsProvider>.");
  return value;
}

export type Generation<T> = {
  pending: boolean;
  error: string | null;
  fieldErrors: Record<string, string[]>;
  result: T | null;
  run: (action: () => Promise<ActionResult<T>>) => void;
  clear: () => void;
};

/** Runs one generating action and keeps its result, its error and the credit usage. */
export function useGeneration<T extends GenerationMeta>(): Generation<T> {
  const tools = useAiTools();
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<{ error: string | null; fieldErrors: Record<string, string[]>; result: T | null }>({
    error: null,
    fieldErrors: {},
    result: null,
  });

  return {
    pending,
    ...state,
    clear: () => setState({ error: null, fieldErrors: {}, result: null }),
    run: (action) => {
      setState((current) => ({ ...current, error: null, fieldErrors: {} }));
      startTransition(async () => {
        let outcome: ActionResult<T>;
        try {
          outcome = await action();
        } catch {
          setState((current) => ({
            ...current,
            error: "The request did not reach the server. Check your connection and try again.",
          }));
          return;
        }
        if (!outcome.ok) {
          if (outcome.error.code === "LIMIT_REACHED") tools.reportLimitReached();
          setState((current) => ({
            ...current,
            error: outcome.error.message,
            fieldErrors: outcome.error.fieldErrors ?? {},
          }));
          return;
        }
        tools.reportUsage(outcome.data.usage);
        setState({ error: null, fieldErrors: {}, result: outcome.data });
      });
    },
  };
}

/** Shown wherever a result comes from the fake provider. */
export function SyntheticLabel({ className }: { className?: string }) {
  return (
    <Badge variant="warning" className={className} title="Placeholder text from the test provider. No AI model wrote it.">
      <FlaskConical aria-hidden="true" className="size-3" />
      Synthetic test output
    </Badge>
  );
}

/** Why the AI controls are disabled. Renders nothing when they are usable. */
export function AiBlockedNotice({ className }: { className?: string }) {
  const { blockedReason } = useAiTools();
  if (!blockedReason) return null;
  return (
    <p
      role="status"
      data-slot="ai-blocked"
      className={cn("flex items-start gap-2 rounded-control border border-border bg-warning-soft px-3 py-2 text-sm text-text", className)}
    >
      <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{blockedReason}</span>
    </p>
  );
}

/** AI credits used this month against the plan's limit. Missing data is shown as missing. */
export function CreditsMeter({ className }: { className?: string }) {
  const { usage } = useAiTools();
  if (!usage) {
    return (
      <p data-slot="ai-credits" className={cn("text-xs text-muted", className)}>
        AI credit usage is not available right now.
      </p>
    );
  }
  if (usage.limit === null) {
    return (
      <p data-slot="ai-credits" className={cn("text-xs text-muted", className)}>
        {usage.used.toLocaleString("en-US")} AI credits used this month. Your plan has no monthly limit.
      </p>
    );
  }
  const remaining = usage.remaining ?? 0;
  return (
    <div data-slot="ai-credits" data-remaining={remaining} className={cn("flex flex-col gap-1", className)}>
      <ProgressBar
        label="AI credits this month"
        value={usage.used}
        max={Math.max(usage.limit, 1)}
        valueText={`${usage.used.toLocaleString("en-US")} of ${usage.limit.toLocaleString("en-US")} used`}
        variant={remaining === 0 ? "danger" : remaining <= usage.limit * 0.1 ? "warning" : "primary"}
      />
      <p className="text-xs text-muted">
        {remaining.toLocaleString("en-US")} {remaining === 1 ? "credit" : "credits"} left. One generation uses one credit.
      </p>
    </div>
  );
}

export type PlatformSelectProps = Omit<ComponentProps<typeof Select>, "children" | "value" | "onChange"> & {
  value: PlatformId | "";
  onChange: (platform: PlatformId | "") => void;
  /** Label of the empty option. Left out: a platform must be chosen. */
  anyLabel?: string;
};

export function PlatformSelect({ value, onChange, anyLabel, ...props }: PlatformSelectProps) {
  const { platforms } = useAiTools();
  return (
    <Select
      {...props}
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        onChange(platforms.find((platform) => platform === next) ?? "");
      }}
    >
      {anyLabel ? <option value="">{anyLabel}</option> : null}
      {platforms.map((platform) => (
        <option key={platform} value={platform}>
          {platformName(platform)}
        </option>
      ))}
    </Select>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy", "Select the text and copy it by hand.");
    }
  }

  return (
    <Button size="sm" onClick={() => void copy()}>
      {copied ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
      {label}
    </Button>
  );
}

/**
 * "Use in composer": saves the text as a draft post and opens the composer on it, where it
 * is ordinary editable text. Nothing is scheduled or published.
 */
export function UseInComposerButton({ text, generationId }: { text: string; generationId: string | null }) {
  const { workspaceSlug } = useAiTools();
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function open() {
    startTransition(async () => {
      const result = await createDraftFromAiAction({ workspaceSlug, text, generationId });
      if (!result.ok) {
        toast.error("Could not open the composer", result.error.message);
        return;
      }
      toast.success("Draft created", "Edit it in the composer. Nothing is scheduled.");
      router.push(routes.workspace(workspaceSlug).postEdit(result.data.postId));
    });
  }

  return (
    <Button size="sm" variant="primary" loading={pending} onClick={open}>
      <PenLine aria-hidden="true" className="size-4" />
      Use in composer
    </Button>
  );
}

/** One generated text, as plain text, with its actions. */
export function ResultCard({
  text,
  heading,
  platform,
  children,
  actions,
}: {
  /** AI output. Rendered as text only. */
  text: string;
  heading?: string;
  platform?: PlatformId;
  children?: ReactNode;
  actions: ReactNode;
}) {
  const { synthetic } = useAiTools();
  return (
    <li data-slot="ai-result" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      {heading || platform || synthetic ? (
        <div className="flex flex-wrap items-center gap-2">
          {platform ? <PlatformIcon platform={platform} size="sm" decorative /> : null}
          {heading ? <h3 className="text-sm font-medium text-text">{heading}</h3> : null}
          {synthetic ? <SyntheticLabel className="ml-auto" /> : null}
        </div>
      ) : null}
      <p data-slot="ai-result-text" className="text-sm wrap-anywhere whitespace-pre-wrap text-text">
        {text}
      </p>
      {children}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted tabular-nums">{Array.from(text).length.toLocaleString("en-US")} characters</span>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
    </li>
  );
}

/** The right-hand column of a tool: loading, error, empty and filled states. */
export function ResultsPanel({
  pending,
  empty,
  emptyText,
  dropped = 0,
  children,
}: {
  pending: boolean;
  empty: boolean;
  emptyText: string;
  /** Items the checks removed from this result. */
  dropped?: number;
  children: ReactNode;
}) {
  return (
    <section aria-label="Results" aria-busy={pending} className="flex min-w-0 flex-col gap-3">
      <h2 className="text-sm font-medium text-text">Results</h2>
      {pending ? (
        <div role="status" className="flex flex-col gap-3">
          <span className="sr-only">Generating…</span>
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      ) : empty ? (
        <p className="rounded-card border border-dashed border-border-strong px-4 py-10 text-center text-sm text-muted">
          {emptyText}
        </p>
      ) : (
        <>
          {children}
          {dropped > 0 ? (
            <p className="text-xs text-muted">
              {dropped === 1 ? "One result was" : `${dropped} results were`} left out because{" "}
              {dropped === 1 ? "it" : "they"} did not pass the length or format checks.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
