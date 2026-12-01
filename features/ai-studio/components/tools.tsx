"use client";

import Link from "next/link";
import { useState, useTransition, type ComponentProps, type FormEvent, type ReactNode } from "react";

import { FormError } from "@/components/forms/form-error";
import { platformName } from "@/components/shared/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { PlatformId } from "@/config/platforms";
import { routes } from "@/lib/constants/routes";

import {
  createCampaignDraftsAction,
  generateCampaignAction,
  generateCaptionsAction,
  generateIdeasAction,
  repurposeContentAction,
  rewriteContentAction,
  suggestHashtagsAction,
} from "../actions";
import {
  AI_FORM_LIMITS,
  CAPTION_LENGTH_OPTIONS,
  IDEA_FORMAT_LABELS,
  REWRITE_MODE_OPTIONS,
  TONE_OPTIONS,
  type AiAccountOptionDto,
  type CampaignPlanDto,
  type CaptionsResultDto,
  type HashtagsResultDto,
  type IdeasResultDto,
  type RepurposeResultDto,
  type RewriteResultDto,
} from "../types";
import {
  AiBlockedNotice,
  CopyButton,
  PlatformSelect,
  ResultCard,
  ResultsPanel,
  SyntheticLabel,
  UseInComposerButton,
  useAiTools,
  useGeneration,
} from "./ai-shared";

/*
 * The six tools of the AI Studio. Each one: the input form on the left, the results on the
 * right, every result with "Copy" and "Use in composer". The server validates every input
 * again; the limits here only guide the form.
 */

type Tone = (typeof TONE_OPTIONS)[number]["value"];
type CaptionLength = (typeof CAPTION_LENGTH_OPTIONS)[number]["value"];
type RewriteMode = (typeof REWRITE_MODE_OPTIONS)[number]["value"];

function ToolLayout({
  onSubmit,
  error,
  form,
  submit,
  results,
}: {
  onSubmit: () => void;
  error: string | null;
  form: ReactNode;
  submit: ReactNode;
  results: ReactNode;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <AiBlockedNotice />
        <FormError message={error} />
        {form}
        <div>{submit}</div>
      </form>
      {results}
    </div>
  );
}

function GenerateButton({ pending, disabled, children }: { pending: boolean; disabled?: boolean; children: ReactNode }) {
  const { blockedReason } = useAiTools();
  return (
    <Button type="submit" variant="primary" loading={pending} disabled={blockedReason !== null || disabled}>
      {children}
    </Button>
  );
}

function first(errors: Record<string, string[]>, field: string): string | undefined {
  return errors[field]?.[0];
}

function CountSelect({
  max,
  value,
  onChange,
  ...props
}: Omit<ComponentProps<typeof Select>, "value" | "onChange" | "children"> & {
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Select {...props} value={String(value)} onChange={(event) => onChange(Number(event.target.value))}>
      {Array.from({ length: max }, (_unused, index) => index + 1).map((count) => (
        <option key={count} value={count}>
          {count}
        </option>
      ))}
    </Select>
  );
}

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

export function CaptionsTool() {
  const { workspaceSlug, platforms, blockedReason } = useAiTools();
  const generation = useGeneration<CaptionsResultDto>();
  const [topic, setTopic] = useState("");
  const [platform, setPlatform] = useState<PlatformId | "">(platforms[0] ?? "");
  const [tone, setTone] = useState<Tone>("friendly");
  const [length, setLength] = useState<CaptionLength>("medium");
  const [count, setCount] = useState(3);
  const [brandNotes, setBrandNotes] = useState("");
  const disabled = blockedReason !== null;

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={() =>
        generation.run(() =>
          generateCaptionsAction({ workspaceSlug, topic, platform, tone, length, count, brandNotes: brandNotes || undefined }),
        )
      }
      form={
        <>
          <Field label="What is the post about?" required error={first(generation.fieldErrors, "topic")}>
            <Textarea
              rows={4}
              value={topic}
              maxLength={AI_FORM_LIMITS.topicChars}
              disabled={disabled}
              onChange={(event) => setTopic(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Platform" error={first(generation.fieldErrors, "platform")}>
              <PlatformSelect value={platform} onChange={setPlatform} disabled={disabled} />
            </Field>
            <Field label="Tone">
              <Select value={tone} disabled={disabled} onChange={(event) => setTone(event.target.value as Tone)}>
                {TONE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Length">
              <Select
                value={length}
                disabled={disabled}
                onChange={(event) => setLength(event.target.value as CaptionLength)}
              >
                {CAPTION_LENGTH_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Variants">
              <CountSelect max={AI_FORM_LIMITS.captionCount} value={count} onChange={setCount} disabled={disabled} />
            </Field>
          </div>
          <Field label="Brand voice notes" hint="Optional. For example words you use or avoid.">
            <Textarea
              rows={2}
              value={brandNotes}
              maxLength={AI_FORM_LIMITS.brandNotesChars}
              disabled={disabled}
              onChange={(event) => setBrandNotes(event.target.value)}
            />
          </Field>
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={topic.trim() === "" || platform === ""}>
          Generate captions
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={generation.result === null}
          emptyText="Describe the post and generate captions. Each one stays within the platform's text limit."
          dropped={generation.result?.dropped}
        >
          <ul className="flex flex-col gap-3">
            {generation.result?.captions.map((caption, index) => (
              <ResultCard
                key={`${index}:${caption}`}
                heading={`Caption ${index + 1}`}
                text={caption}
                actions={
                  <>
                    <CopyButton text={caption} />
                    <UseInComposerButton text={caption} generationId={generation.result?.generationId ?? null} />
                  </>
                }
              />
            ))}
          </ul>
        </ResultsPanel>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Hashtags
// ---------------------------------------------------------------------------

export function HashtagsTool() {
  const { workspaceSlug, platforms, blockedReason, synthetic } = useAiTools();
  const generation = useGeneration<HashtagsResultDto>();
  const [text, setText] = useState("");
  const [platform, setPlatform] = useState<PlatformId | "">(platforms[0] ?? "");
  const [count, setCount] = useState(10);
  const disabled = blockedReason !== null;
  const tags = generation.result?.hashtags.map((item) => item.tag).join(" ") ?? "";

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={() => generation.run(() => suggestHashtagsAction({ workspaceSlug, text, platform, count }))}
      form={
        <>
          <Field label="Post text" required error={first(generation.fieldErrors, "text")}>
            <Textarea
              rows={6}
              value={text}
              maxLength={AI_FORM_LIMITS.sourceTextChars}
              disabled={disabled}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Platform">
              <PlatformSelect value={platform} onChange={setPlatform} disabled={disabled} />
            </Field>
            <Field label="How many" hint="Never more than the platform allows.">
              <Input
                type="number"
                min={1}
                max={AI_FORM_LIMITS.hashtagCount}
                value={count}
                disabled={disabled}
                onChange={(event) =>
                  setCount(Math.max(1, Math.min(AI_FORM_LIMITS.hashtagCount, Math.trunc(Number(event.target.value)) || 1)))
                }
              />
            </Field>
          </div>
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={text.trim() === "" || platform === ""}>
          Suggest hashtags
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={generation.result === null}
          emptyText="Paste a post text to get hashtags that fit its content. The reasons describe the content, not reach: the AI has no reach data."
          dropped={generation.result?.dropped}
        >
          <ul className="flex flex-col gap-3">
            <li data-slot="ai-result" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
              {synthetic ? <SyntheticLabel className="self-start" /> : null}
              <dl className="flex flex-col gap-2">
                {generation.result?.hashtags.map((item) => (
                  <div key={item.tag} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
                    <dt className="shrink-0 text-sm font-medium wrap-anywhere text-text">{item.tag}</dt>
                    <dd className="text-sm wrap-anywhere text-muted">{item.reason}</dd>
                  </div>
                ))}
              </dl>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <CopyButton text={tags} label="Copy all" />
                <UseInComposerButton text={tags} generationId={generation.result?.generationId ?? null} />
              </div>
            </li>
          </ul>
        </ResultsPanel>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Rewrite
// ---------------------------------------------------------------------------

export function RewriteTool() {
  const { workspaceSlug, blockedReason } = useAiTools();
  const generation = useGeneration<RewriteResultDto>();
  const [text, setText] = useState("");
  const [mode, setMode] = useState<RewriteMode>("shorter");
  const [platform, setPlatform] = useState<PlatformId | "">("");
  const disabled = blockedReason !== null;

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={() =>
        generation.run(() => rewriteContentAction({ workspaceSlug, text, mode, platform: platform || undefined }))
      }
      form={
        <>
          <Field label="Text to rewrite" required error={first(generation.fieldErrors, "text")}>
            <Textarea
              rows={8}
              value={text}
              maxLength={AI_FORM_LIMITS.sourceTextChars}
              disabled={disabled}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Change">
              <Select value={mode} disabled={disabled} onChange={(event) => setMode(event.target.value as RewriteMode)}>
                {REWRITE_MODE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Fit a platform" hint="Optional. Keeps the result within its text limit.">
              <PlatformSelect value={platform} onChange={setPlatform} anyLabel="No platform" disabled={disabled} />
            </Field>
          </div>
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={text.trim() === ""}>
          Rewrite
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={generation.result === null}
          emptyText="Paste a text and choose how it should change."
        >
          <ul className="flex flex-col gap-3">
            {generation.result ? (
              <ResultCard
                heading="Rewritten text"
                text={generation.result.text}
                actions={
                  <>
                    <CopyButton text={generation.result.text} />
                    <UseInComposerButton text={generation.result.text} generationId={generation.result.generationId} />
                  </>
                }
              />
            ) : null}
          </ul>
        </ResultsPanel>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Repurpose
// ---------------------------------------------------------------------------

export function RepurposeTool() {
  const { workspaceSlug, platforms, blockedReason } = useAiTools();
  const generation = useGeneration<RepurposeResultDto>();
  const [text, setText] = useState("");
  const [targets, setTargets] = useState<PlatformId[]>([]);
  const disabled = blockedReason !== null;

  function toggle(platform: PlatformId, checked: boolean) {
    setTargets((current) => (checked ? [...current, platform] : current.filter((item) => item !== platform)));
  }

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={() => generation.run(() => repurposeContentAction({ workspaceSlug, text, targetPlatforms: targets }))}
      form={
        <>
          <Field label="Original text" required error={first(generation.fieldErrors, "text")}>
            <Textarea
              rows={8}
              value={text}
              maxLength={AI_FORM_LIMITS.sourceTextChars}
              disabled={disabled}
              onChange={(event) => setText(event.target.value)}
            />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium text-text">Write a version for</legend>
            {platforms.map((platform) => (
              <Checkbox
                key={platform}
                label={platformName(platform)}
                checked={targets.includes(platform)}
                disabled={disabled}
                onChange={(event) => toggle(platform, event.target.checked)}
              />
            ))}
            {first(generation.fieldErrors, "targetPlatforms") ? (
              <p className="text-xs text-danger">Select at least one platform.</p>
            ) : null}
          </fieldset>
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={text.trim() === "" || targets.length === 0}>
          Repurpose
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={generation.result === null}
          emptyText="Paste a text and choose the platforms. You get one version per platform, each within its limits."
        >
          <ul className="flex flex-col gap-3">
            {generation.result?.variants.map((variant) => (
              <ResultCard
                key={variant.platform}
                heading={platformName(variant.platform)}
                platform={variant.platform}
                text={variant.text}
                actions={
                  <>
                    <CopyButton text={variant.text} />
                    <UseInComposerButton text={variant.text} generationId={generation.result?.generationId ?? null} />
                  </>
                }
              />
            ))}
          </ul>
          {generation.result && generation.result.rejectedPlatforms.length > 0 ? (
            <p className="text-xs text-muted">
              No usable version for {generation.result.rejectedPlatforms.map(platformName).join(", ")}: the text did
              not pass that platform&apos;s checks. Try again or shorten the original.
            </p>
          ) : null}
        </ResultsPanel>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Ideas
// ---------------------------------------------------------------------------

export function IdeasTool({ canUseTopPosts }: { canUseTopPosts: boolean }) {
  const { workspaceSlug, blockedReason, synthetic } = useAiTools();
  const generation = useGeneration<IdeasResultDto>();
  const [topic, setTopic] = useState("");
  const [audience, setAudience] = useState("");
  const [count, setCount] = useState(5);
  const [useTopPosts, setUseTopPosts] = useState(false);
  const disabled = blockedReason !== null;

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={() =>
        generation.run(() =>
          generateIdeasAction({ workspaceSlug, topic, audience: audience || undefined, count, useTopPosts }),
        )
      }
      form={
        <>
          <Field label="Topic" required error={first(generation.fieldErrors, "topic")}>
            <Textarea
              rows={3}
              value={topic}
              maxLength={AI_FORM_LIMITS.topicChars}
              disabled={disabled}
              onChange={(event) => setTopic(event.target.value)}
            />
          </Field>
          <Field label="Audience" hint="Optional. Who the posts are for.">
            <Input
              value={audience}
              maxLength={AI_FORM_LIMITS.audienceChars}
              disabled={disabled}
              onChange={(event) => setAudience(event.target.value)}
            />
          </Field>
          <Field label="How many ideas">
            <CountSelect max={AI_FORM_LIMITS.ideaCount} value={count} onChange={setCount} disabled={disabled} />
          </Field>
          {canUseTopPosts ? (
            <Checkbox
              label="Use our best recent posts as background"
              description="The texts of up to five of your own posts from the last 90 days are sent with the request. No numbers are sent."
              checked={useTopPosts}
              disabled={disabled}
              onChange={(event) => setUseTopPosts(event.target.checked)}
            />
          ) : null}
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={topic.trim() === ""}>
          Generate ideas
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={generation.result === null}
          emptyText="Name a topic to get post ideas, each with an angle and a format."
          dropped={generation.result?.dropped}
        >
          <ul className="flex flex-col gap-3">
            {generation.result?.ideas.map((idea, index) => {
              const text = `${idea.title}\n\n${idea.angle}`;
              return (
                <li
                  key={`${index}:${idea.title}`}
                  data-slot="ai-result"
                  className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium wrap-anywhere text-text">{idea.title}</h3>
                    <Badge>{IDEA_FORMAT_LABELS[idea.format]}</Badge>
                    {synthetic ? <SyntheticLabel className="ml-auto" /> : null}
                  </div>
                  <p className="text-sm wrap-anywhere whitespace-pre-wrap text-muted">{idea.angle}</p>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <CopyButton text={text} />
                    <UseInComposerButton text={text} generationId={generation.result?.generationId ?? null} />
                  </div>
                </li>
              );
            })}
          </ul>
        </ResultsPanel>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Campaign (plan first, drafts only after the user confirms)
// ---------------------------------------------------------------------------

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export function CampaignTool({ accounts, canCreatePosts }: { accounts: AiAccountOptionDto[]; canCreatePosts: boolean }) {
  const { workspaceSlug, blockedReason, synthetic } = useAiTools();
  const generation = useGeneration<CampaignPlanDto>();
  const [goal, setGoal] = useState("");
  const [startDate, setStartDate] = useState(() => isoDay(1));
  const [endDate, setEndDate] = useState(() => isoDay(14));
  const [postsPerWeek, setPostsPerWeek] = useState(3);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [brandNotes, setBrandNotes] = useState("");
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [creating, startCreating] = useTransition();
  const [created, setCreated] = useState<{ count: number } | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const disabled = blockedReason !== null || !canCreatePosts;

  const plan = generation.result;
  const selected = plan ? plan.drafts.filter((_draft, index) => !excluded.has(index)) : [];

  function generate() {
    setExcluded(new Set());
    setCreated(null);
    setCreateError(null);
    generation.run(() =>
      generateCampaignAction({
        workspaceSlug,
        goal,
        startDate,
        endDate,
        postsPerWeek,
        accountIds,
        brandNotes: brandNotes || undefined,
      }),
    );
  }

  function createDrafts() {
    if (!plan || !plan.generationId || selected.length === 0) return;
    const generationId = plan.generationId;
    setCreateError(null);
    startCreating(async () => {
      const result = await createCampaignDraftsAction({
        workspaceSlug,
        generationId,
        accountIds: plan.accountIds,
        drafts: selected,
      });
      if (!result.ok) {
        setCreateError(result.error.message);
        return;
      }
      setCreated({ count: result.data.drafts.length });
    });
  }

  if (!canCreatePosts) {
    return (
      <p role="status" className="rounded-control border border-border bg-surface-2 px-3 py-2 text-sm text-muted">
        A campaign creates draft posts, and your role cannot create posts.
      </p>
    );
  }

  return (
    <ToolLayout
      error={generation.error}
      onSubmit={generate}
      form={
        <>
          <Field label="Goal of the campaign" required error={first(generation.fieldErrors, "goal")}>
            <Textarea
              rows={4}
              value={goal}
              maxLength={AI_FORM_LIMITS.goalChars}
              disabled={disabled}
              onChange={(event) => setGoal(event.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="From" error={first(generation.fieldErrors, "startDate")}>
              <Input type="date" value={startDate} disabled={disabled} onChange={(event) => setStartDate(event.target.value)} />
            </Field>
            <Field label="Until" error={first(generation.fieldErrors, "endDate")}>
              <Input
                type="date"
                value={endDate}
                min={startDate}
                disabled={disabled}
                onChange={(event) => setEndDate(event.target.value)}
              />
            </Field>
            <Field label="Posts per week">
              <CountSelect max={7} value={postsPerWeek} onChange={setPostsPerWeek} disabled={disabled} />
            </Field>
          </div>
          <p className="text-xs text-muted">
            At most {AI_FORM_LIMITS.campaignPosts} posts over at most {AI_FORM_LIMITS.campaignDays} days.
          </p>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 text-sm font-medium text-text">Accounts</legend>
            {accounts.length === 0 ? (
              <p className="text-sm text-muted">
                Connect an account first.{" "}
                <Link href={routes.workspace(workspaceSlug).accounts()} className="text-primary underline underline-offset-2">
                  Open accounts
                </Link>
              </p>
            ) : (
              accounts.map((account) => (
                <Checkbox
                  key={account.accountId}
                  label={`${platformName(account.platform)} · ${account.displayName}`}
                  checked={accountIds.includes(account.accountId)}
                  disabled={disabled}
                  onChange={(event) =>
                    setAccountIds((current) =>
                      event.target.checked
                        ? [...current, account.accountId]
                        : current.filter((id) => id !== account.accountId),
                    )
                  }
                />
              ))
            )}
            {first(generation.fieldErrors, "accountIds") ? (
              <p className="text-xs text-danger">{first(generation.fieldErrors, "accountIds")}</p>
            ) : null}
          </fieldset>
          <Field label="Brand voice notes" hint="Optional.">
            <Textarea
              rows={2}
              value={brandNotes}
              maxLength={AI_FORM_LIMITS.brandNotesChars}
              disabled={disabled}
              onChange={(event) => setBrandNotes(event.target.value)}
            />
          </Field>
        </>
      }
      submit={
        <GenerateButton pending={generation.pending} disabled={goal.trim() === "" || accountIds.length === 0}>
          Plan campaign
        </GenerateButton>
      }
      results={
        <ResultsPanel
          pending={generation.pending}
          empty={plan === null}
          emptyText="Describe the goal to get a dated plan of post texts. Nothing is created until you confirm, and nothing is ever scheduled from here."
          dropped={plan?.dropped}
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted">
              This is a plan. Choose the texts to keep, then create them as draft posts. Dates are suggestions.
            </p>
            {synthetic ? <SyntheticLabel className="ml-auto" /> : null}
          </div>
          <ul className="flex flex-col gap-3">
            {plan?.drafts.map((draft, index) => (
              <li
                key={`${draft.date}:${index}`}
                data-slot="ai-result"
                className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4"
              >
                <Checkbox
                  label={`${draft.date} · ${draft.theme}`}
                  checked={!excluded.has(index)}
                  disabled={creating || created !== null}
                  onChange={(event) =>
                    setExcluded((current) => {
                      const next = new Set(current);
                      if (event.target.checked) next.delete(index);
                      else next.add(index);
                      return next;
                    })
                  }
                />
                <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{draft.text}</p>
                <div className="flex justify-end">
                  <CopyButton text={draft.text} />
                </div>
              </li>
            ))}
          </ul>
          <FormError message={createError} />
          {created ? (
            <p role="status" className="flex flex-wrap items-center gap-3 rounded-control border border-border bg-success-soft px-3 py-2 text-sm text-text">
              {created.count === 1 ? "1 draft post was created." : `${created.count} draft posts were created.`} Nothing
              is scheduled.
              <Link
                href={routes.workspace(workspaceSlug).posts({ tab: "drafts" })}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                Open drafts
              </Link>
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-3">
              <p className="text-xs text-muted">Creates drafts only. You schedule each one yourself.</p>
              <Button
                variant="primary"
                loading={creating}
                disabled={selected.length === 0 || !plan?.generationId}
                onClick={createDrafts}
              >
                {selected.length === 1 ? "Create 1 draft post" : `Create ${selected.length} draft posts`}
              </Button>
            </div>
          )}
        </ResultsPanel>
      }
    />
  );
}
