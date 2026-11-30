"use client";

import { Sparkles } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tab, TabList, TabPanel, Tabs } from "@/components/ui/tabs";
import type { PlatformId } from "@/config/platforms";
import { useComposerAssistant } from "@/features/posts/components/composer-assistant-context";

import { generateCaptionsAction, rewriteContentAction, suggestHashtagsAction } from "../actions";
import {
  AI_FORM_LIMITS,
  REWRITE_MODE_OPTIONS,
  TONE_OPTIONS,
  type AiStatusDto,
  type CaptionsResultDto,
  type HashtagsResultDto,
  type RewriteResultDto,
} from "../types";
import {
  AiBlockedNotice,
  AiToolsProvider,
  CreditsMeter,
  PlatformSelect,
  SyntheticLabel,
  useAiTools,
  useGeneration,
  type Generation,
} from "./ai-shared";

type Tone = (typeof TONE_OPTIONS)[number]["value"];
type RewriteMode = (typeof REWRITE_MODE_OPTIONS)[number]["value"];

export type ComposerAssistantProps = {
  workspaceSlug: string;
  status: AiStatusDto;
  /** Platforms whose text limits the app knows. */
  platforms: PlatformId[];
};

/**
 * AI help inside the composer, for the text of the tab that is open: a caption, hashtags or a
 * rewrite. A result is put into the text box as ordinary text the author then edits; nothing
 * is saved, scheduled or published by the assistant.
 *
 * Mount it as the composer's `assistantSlot`: it reads the open tab through
 * `useComposerAssistant()`.
 */
export function ComposerAssistant({ workspaceSlug, status, platforms }: ComposerAssistantProps) {
  return (
    <AiToolsProvider workspaceSlug={workspaceSlug} status={status} platforms={platforms}>
      <AssistantPanel />
    </AiToolsProvider>
  );
}

function AssistantPanel() {
  const composer = useComposerAssistant();
  const { synthetic } = useAiTools();
  const [tab, setTab] = useState("caption");
  // The previous page can still be in the document: a fixed id would not be unique.
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles aria-hidden="true" className="size-4 text-primary" />
        <h2 id={headingId} className="text-sm font-medium text-text">
          AI assistant
        </h2>
        <span className="text-xs text-muted">for {composer.label}</span>
        {synthetic ? <SyntheticLabel className="ml-auto" /> : null}
      </div>
      <AiBlockedNotice />

      <Tabs value={tab} onValueChange={setTab}>
        <TabList aria-label="AI assistant tools">
          <Tab value="caption">Caption</Tab>
          <Tab value="hashtags">Hashtags</Tab>
          <Tab value="rewrite">Rewrite</Tab>
        </TabList>
        <TabPanel value="caption" className="pt-4">
          <CaptionHelp />
        </TabPanel>
        <TabPanel value="hashtags" className="pt-4">
          <HashtagHelp />
        </TabPanel>
        <TabPanel value="rewrite" className="pt-4">
          <RewriteHelp />
        </TabPanel>
      </Tabs>

      <CreditsMeter />
    </section>
  );
}

function Pending() {
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">Generating…</span>
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

/** One suggestion as plain text with the buttons that put it into the composer. */
function Suggestion({ text, children, actions }: { text?: string; children?: ReactNode; actions: ReactNode }) {
  return (
    <li data-slot="ai-result" className="flex flex-col gap-2 rounded-control border border-border bg-surface-2 p-3">
      {text !== undefined ? (
        <p data-slot="ai-result-text" className="text-sm wrap-anywhere whitespace-pre-wrap text-text">
          {text}
        </p>
      ) : null}
      {children}
      <div className="flex flex-wrap justify-end gap-2">{actions}</div>
    </li>
  );
}

function usePlatformChoice(): [PlatformId | "", (platform: PlatformId | "") => void] {
  const composer = useComposerAssistant();
  const { platforms } = useAiTools();
  const [chosen, setChosen] = useState<PlatformId | "">("");
  // The open tab decides, when it belongs to a platform the app knows the limits of.
  const fromTab = composer.platform && platforms.includes(composer.platform) ? composer.platform : null;
  return [fromTab ?? (chosen || platforms[0] || ""), setChosen];
}

function Failure<T>({ generation }: { generation: Generation<T> }) {
  return <FormError message={generation.error} />;
}

function CaptionHelp() {
  const composer = useComposerAssistant();
  const { blockedReason } = useAiTools();
  const generation = useGeneration<CaptionsResultDto>();
  const [topic, setTopic] = useState("");
  const [tone, setTone] = useState<Tone>("friendly");
  const [platform, setPlatform] = usePlatformChoice();
  const disabled = blockedReason !== null;

  function generate() {
    generation.run(() =>
      generateCaptionsAction({ workspaceSlug: composer.workspaceSlug, topic, tone, platform, length: "medium", count: 3 }),
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Failure generation={generation} />
      <Field label="What is the post about?">
        <Input
          value={topic}
          maxLength={AI_FORM_LIMITS.topicChars}
          disabled={disabled}
          onChange={(event) => setTopic(event.target.value)}
          onKeyDown={(event) => {
            // Enter must not submit a surrounding form or lose the text.
            if (event.key === "Enter") {
              event.preventDefault();
              if (!disabled && topic.trim() !== "" && platform !== "") generate();
            }
          }}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Tone">
          <Select value={tone} disabled={disabled} onChange={(event) => setTone(event.target.value as Tone)}>
            {TONE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Written for" hint={composer.platform ? "Follows the open tab." : undefined}>
          <PlatformSelect value={platform} onChange={setPlatform} disabled={disabled || composer.platform === platform} />
        </Field>
      </div>
      <div>
        <Button
          variant="secondary"
          loading={generation.pending}
          disabled={disabled || topic.trim() === "" || platform === ""}
          onClick={generate}
        >
          Suggest captions
        </Button>
      </div>
      {generation.pending ? <Pending /> : null}
      {!generation.pending && generation.result ? (
        <ul aria-label="Suggested captions" className="flex flex-col gap-2">
          {generation.result.captions.map((caption, index) => (
            <Suggestion
              key={`${index}:${caption}`}
              text={caption}
              actions={
                <>
                  <Button size="sm" onClick={() => composer.insertText(caption)}>
                    Insert
                  </Button>
                  <Button size="sm" onClick={() => composer.replaceText(caption)}>
                    Replace text
                  </Button>
                </>
              }
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function HashtagHelp() {
  const composer = useComposerAssistant();
  const { blockedReason } = useAiTools();
  const generation = useGeneration<HashtagsResultDto>();
  const [platform, setPlatform] = usePlatformChoice();
  const disabled = blockedReason !== null;
  const empty = composer.text.trim() === "";
  const tags = generation.result?.hashtags.map((item) => item.tag).join(" ") ?? "";

  return (
    <div className="flex flex-col gap-3">
      <Failure generation={generation} />
      <Field
        label="Written for"
        hint={empty ? "Write the post text first: the hashtags are chosen from it." : "Chosen from the text of the open tab."}
      >
        <PlatformSelect value={platform} onChange={setPlatform} disabled={disabled || composer.platform === platform} />
      </Field>
      <div>
        <Button
          variant="secondary"
          loading={generation.pending}
          disabled={disabled || empty || platform === "" || composer.text.length > AI_FORM_LIMITS.sourceTextChars}
          onClick={() =>
            generation.run(() =>
              suggestHashtagsAction({ workspaceSlug: composer.workspaceSlug, text: composer.text, platform, count: 10 }),
            )
          }
        >
          Suggest hashtags
        </Button>
      </div>
      {generation.pending ? <Pending /> : null}
      {!generation.pending && generation.result ? (
        <ul aria-label="Suggested hashtags" className="flex flex-col gap-2">
          <Suggestion
            actions={
              <Button size="sm" onClick={() => composer.insertText(tags)}>
                Add to text
              </Button>
            }
          >
            <dl className="flex flex-col gap-1.5">
              {generation.result.hashtags.map((item) => (
                <div key={item.tag} className="flex flex-col">
                  <dt className="text-sm font-medium wrap-anywhere text-text">{item.tag}</dt>
                  <dd className="text-xs wrap-anywhere text-muted">{item.reason}</dd>
                </div>
              ))}
            </dl>
          </Suggestion>
        </ul>
      ) : null}
    </div>
  );
}

function RewriteHelp() {
  const composer = useComposerAssistant();
  const { blockedReason, platforms } = useAiTools();
  const generation = useGeneration<RewriteResultDto>();
  const [mode, setMode] = useState<RewriteMode>("shorter");
  const disabled = blockedReason !== null;
  const empty = composer.text.trim() === "";
  const tooLong = composer.text.length > AI_FORM_LIMITS.sourceTextChars;
  const platform = composer.platform && platforms.includes(composer.platform) ? composer.platform : undefined;

  return (
    <div className="flex flex-col gap-3">
      <Failure generation={generation} />
      <Field
        label="Change"
        hint={
          tooLong
            ? `The assistant can rewrite up to ${AI_FORM_LIMITS.sourceTextChars.toLocaleString("en-US")} characters.`
            : empty
              ? "Write the post text first."
              : "Rewrites the text of the open tab. Your text changes only when you choose to replace it."
        }
      >
        <Select value={mode} disabled={disabled} onChange={(event) => setMode(event.target.value as RewriteMode)}>
          {REWRITE_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>
      <div>
        <Button
          variant="secondary"
          loading={generation.pending}
          disabled={disabled || empty || tooLong}
          onClick={() =>
            generation.run(() =>
              rewriteContentAction({ workspaceSlug: composer.workspaceSlug, text: composer.text, mode, platform }),
            )
          }
        >
          Rewrite
        </Button>
      </div>
      {generation.pending ? <Pending /> : null}
      {!generation.pending && generation.result ? (
        <ul aria-label="Rewritten text" className="flex flex-col gap-2">
          <Suggestion
            text={generation.result.text}
            actions={
              <>
                <Button size="sm" onClick={() => composer.insertText(generation.result?.text ?? "")}>
                  Insert below
                </Button>
                <Button size="sm" onClick={() => composer.replaceText(generation.result?.text ?? "")}>
                  Replace text
                </Button>
              </>
            }
          />
        </ul>
      ) : null}
    </div>
  );
}
