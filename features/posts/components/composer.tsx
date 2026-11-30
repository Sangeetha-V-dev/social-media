"use client";

import { Check, CircleAlert, CloudOff, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { FormError } from "@/components/forms/form-error";
import { PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tab, TabList, TabPanel, Tabs } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/lib/constants/routes";

import {
  approvePostAction,
  createPostAction,
  submitForApprovalAction,
  updatePostAction,
  validatePostAction,
} from "../actions";
import {
  BASE_TAB,
  composerReducer,
  composerStateFromPost,
  effectiveContent,
  emptyComposerState,
  isBlank,
  isDirty,
  toDraftInput,
  toValidationInput,
  type ComposerSeed,
  type ComposerState,
} from "../composer-state";
import { POST_LIMITS } from "../schemas";
import type { PostDto, PostStatus, PostValidationDto, PublishTargetDto } from "../types";
import { AccountSelector } from "./account-selector";
import { ComposerAssistantContext, type ComposerAssistantValue } from "./composer-assistant-context";
import { ComposerMediaList } from "./composer-media";
import { ComposerSchedulingContext, type ComposerSchedulingValue } from "./composer-scheduling-context";
import { PlatformOptionsForm } from "./platform-options-form";
import { PostPreview } from "./post-preview";
import { RejectPostDialog } from "./reject-post-dialog";
import { ValidationList } from "./validation-list";

const AUTOSAVE_DELAY_MS = 2500;
const VALIDATION_DELAY_MS = 500;

export type PostComposerProps = {
  workspaceSlug: string;
  /** Accounts that can be selected. For an existing post this includes the accounts it already uses. */
  targets: PublishTargetDto[];
  /** The post being edited. Leave out to start a new draft. */
  post?: PostDto;
  /** Content to start a NEW draft from (a copy of another post). Ignored when `post` is set. */
  seed?: ComposerSeed;
  /** Role may upload media (shows the upload area in the picker). */
  canUpload: boolean;
  /** Role holds `posts.approve`: Approve and Reject appear while the post waits for approval. */
  canApprove: boolean;
  /** Role holds `posts.schedule`. Passed on to the scheduling slot. */
  canSchedule: boolean;
  /**
   * Show "Submit for approval" on a draft: for roles that cannot schedule themselves, and for
   * everyone when the workspace requires approval.
   */
  showSubmit: boolean;
  /**
   * SCHEDULING SLOT. Rendered in the footer between "Save draft" and the approval buttons,
   * inside `ComposerSchedulingContext` (see `useComposerScheduling`). The schedule dialog and
   * "Publish now" of the scheduler phase are mounted here; this component builds neither.
   */
  schedulingSlot?: ReactNode;
  /**
   * ASSISTANT SLOT. Rendered below the text tabs inside `ComposerAssistantContext` (see
   * `useComposerAssistant`): the panel reads the text of the open tab and may insert into or
   * replace it. The AI assistant of the AI studio phase is mounted here.
   */
  assistantSlot?: ReactNode;
};

type SaveState = "idle" | "saving" | "saved" | "error";

function initialState(post: PostDto | undefined, seed: ComposerSeed | undefined, targets: readonly PublishTargetDto[]): ComposerState {
  const selectable = targets.map((target) => target.accountId);
  if (post) return composerStateFromPost(post, selectable);
  // A copy starts with unsaved content, so "Save draft" is available at once.
  if (seed) return { ...composerStateFromPost(seed, selectable), revision: 1 };
  return emptyComposerState();
}

/** Text of the status line next to the save button. */
function SaveIndicator({ state, dirty, hasPost, autosaves }: { state: SaveState; dirty: boolean; hasPost: boolean; autosaves: boolean }) {
  let icon: ReactNode = null;
  let text: string;
  if (state === "saving") {
    icon = <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />;
    text = "Saving…";
  } else if (state === "error") {
    icon = <CloudOff aria-hidden="true" className="size-4 text-danger" />;
    text = "Not saved";
  } else if (!hasPost) {
    text = dirty ? "Not saved yet" : "New draft";
  } else if (dirty) {
    text = autosaves ? "Unsaved changes. Saving shortly…" : "Unsaved changes";
  } else {
    icon = <Check aria-hidden="true" className="size-4 text-success" />;
    text = "All changes saved";
  }
  return (
    <p role="status" aria-live="polite" data-save-state={state} className="flex items-center gap-1.5 text-xs text-muted">
      {icon}
      {text}
    </p>
  );
}

/**
 * The composer: accounts, shared text, one tab per account for its own version and options,
 * media, live validation per platform and a live preview. Used by `/create` and
 * `/posts/[postId]/edit`.
 */
export function PostComposer({
  workspaceSlug,
  targets,
  post,
  seed,
  canUpload,
  canApprove,
  canSchedule,
  showSubmit,
  schedulingSlot,
  assistantSlot,
}: PostComposerProps) {
  const router = useRouter();
  const toast = useToast();
  const workspaceRoutes = useMemo(() => routes.workspace(workspaceSlug), [workspaceSlug]);
  const submitHintId = useId();

  const [state, dispatch] = useReducer(composerReducer, undefined, () => initialState(post, seed, targets));
  const [postId, setPostId] = useState<string | null>(post?.id ?? null);
  // The status changes only through actions that leave this page (submit, approve, reject).
  const status: PostStatus = post?.status ?? "draft";
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "submit" | "approve" | null>(null);
  const [rejecting, setRejecting] = useState(false);

  const [validation, setValidation] = useState<PostValidationDto | null>(null);
  const [validatedRevision, setValidatedRevision] = useState(-1);
  const [validationError, setValidationError] = useState<string | null>(null);

  const stateRef = useRef(state);
  const postIdRef = useRef<string | null>(post?.id ?? null);
  const updatedAtRef = useRef<string | undefined>(post?.updatedAt);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const validationRequestRef = useRef(0);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const dirty = isDirty(state);
  const blank = isBlank(state);
  const autosaves = postId !== null && status === "draft";
  const targetsById = useMemo(() => new Map(targets.map((target) => [target.accountId, target])), [targets]);
  const selectedTargets = state.accountIds.flatMap((id) => {
    const target = targetsById.get(id);
    return target ? [target] : [];
  });

  /**
   * Saves the current content. Saves run one after another, never in parallel, so a later
   * save always carries the version token of the one before it.
   */
  const persist = useCallback(
    (autosave: boolean): Promise<{ postId: string; created: boolean } | null> => {
      const run = async (): Promise<{ postId: string; created: boolean } | null> => {
        const snapshot = stateRef.current;
        const currentId = postIdRef.current;
        if (currentId && snapshot.revision === snapshot.savedRevision) return { postId: currentId, created: false };

        setSaveState("saving");
        const draft = toDraftInput(snapshot);

        if (!currentId) {
          const created = await createPostAction({ workspaceSlug, ...draft });
          if (!created.ok) {
            setSaveState("error");
            setError(created.error.message);
            return null;
          }
          postIdRef.current = created.data.postId;
          updatedAtRef.current = undefined;
          setPostId(created.data.postId);
          dispatch({ type: "mark_saved", revision: snapshot.revision });
          setSaveState("saved");
          setError(null);
          return { postId: created.data.postId, created: true };
        }

        const updated = await updatePostAction({
          workspaceSlug,
          postId: currentId,
          ...draft,
          expectedUpdatedAt: updatedAtRef.current,
          autosave,
        });
        if (!updated.ok) {
          setSaveState("error");
          setError(updated.error.message);
          return null;
        }
        updatedAtRef.current = updated.data.updatedAt;
        dispatch({ type: "mark_saved", revision: snapshot.revision });
        setSaveState("saved");
        setError(null);
        return { postId: currentId, created: false };
      };

      const next = saveChainRef.current.then(run, run);
      saveChainRef.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    [workspaceSlug],
  );

  // Autosave: only for a draft that already exists. Other statuses are saved on purpose.
  useEffect(() => {
    if (!autosaves || !dirty) return;
    const timer = setTimeout(() => {
      void persist(true);
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [autosaves, dirty, state.revision, persist]);

  // Live validation: the adapters run on the server; the answer is plain data.
  useEffect(() => {
    const timer = setTimeout(() => {
      validationRequestRef.current += 1;
      const request = validationRequestRef.current;
      const snapshot = stateRef.current;
      void validatePostAction(toValidationInput(snapshot, workspaceSlug)).then((result) => {
        if (request !== validationRequestRef.current) return;
        if (result.ok) {
          setValidation(result.data);
          setValidatedRevision(snapshot.revision);
          setValidationError(null);
        } else {
          setValidationError(
            result.error.code === "VALIDATION"
              ? "The post could not be checked: one of its values is not valid."
              : result.error.message,
          );
        }
      });
    }, VALIDATION_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state.revision, workspaceSlug]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const validationFresh = validatedRevision === state.revision;
  const hasBlockingErrors = validation?.hasErrors ?? false;
  const submitBlocked = !validationFresh || hasBlockingErrors || state.accountIds.length === 0;

  function showFailure(message: string) {
    setError(message);
    errorRef.current?.focus();
  }

  async function save() {
    setBusy("save");
    const saved = await persist(false);
    setBusy(null);
    if (!saved) {
      errorRef.current?.focus();
      return;
    }
    toast.success(status === "draft" ? "Draft saved" : "Changes saved");
    // A new draft now has its own address: reloading or sharing the page opens the saved draft.
    if (saved.created) router.replace(workspaceRoutes.postEdit(saved.postId));
  }

  async function submit() {
    setBusy("submit");
    const saved = await persist(false);
    if (!saved) {
      setBusy(null);
      errorRef.current?.focus();
      return;
    }
    const result = await submitForApprovalAction({ workspaceSlug, postId: saved.postId });
    setBusy(null);
    if (!result.ok) {
      showFailure(result.error.message);
      return;
    }
    toast.success("Submitted for approval", "The approvers of this workspace have been notified.");
    router.push(workspaceRoutes.post(saved.postId));
  }

  async function approve() {
    setBusy("approve");
    const saved = await persist(false);
    if (!saved) {
      setBusy(null);
      errorRef.current?.focus();
      return;
    }
    // The version this editor just saved (or loaded): the one the reviewer is looking at.
    const expectedUpdatedAt = updatedAtRef.current;
    if (!expectedUpdatedAt) {
      setBusy(null);
      showFailure("Reload the page and review the post again.");
      return;
    }
    const result = await approvePostAction({ workspaceSlug, postId: saved.postId, expectedUpdatedAt });
    setBusy(null);
    if (!result.ok) {
      showFailure(result.error.message);
      return;
    }
    toast.success("Post approved");
    router.push(workspaceRoutes.post(saved.postId));
  }

  const scheduling: ComposerSchedulingValue = {
    workspaceSlug,
    postId,
    status,
    hasBlockingErrors: submitBlocked,
    isDirty: dirty,
    isBusy: busy !== null || saveState === "saving",
    canSchedule,
    saveNow: async () => {
      const saved = await persist(false);
      return saved ? { postId: saved.postId } : null;
    },
  };

  // The tab that is open: the shared text, or the version of one selected account.
  const activeTarget = selectedTargets.find((target) => target.accountId === state.activeTab) ?? null;
  const setActiveText = (value: string) => {
    const text = value.slice(0, POST_LIMITS.maxContentLength);
    if (activeTarget) dispatch({ type: "set_variant_content", accountId: activeTarget.accountId, value: text });
    else dispatch({ type: "set_content", value: text });
  };
  const activeText = activeTarget ? effectiveContent(state, activeTarget.accountId) : state.content;
  const assistant: ComposerAssistantValue = {
    workspaceSlug,
    platform: activeTarget?.platform ?? null,
    label: activeTarget ? platformName(activeTarget.platform) : "Shared text",
    text: activeText,
    insertText: (text) => setActiveText(activeText.trim().length > 0 ? `${activeText.trimEnd()}\n\n${text}` : text),
    replaceText: setActiveText,
  };

  const issuesByAccount = new Map(validation?.variants.map((variant) => [variant.accountId, variant.issues]) ?? []);
  const altTextPlatforms = [
    ...new Set(selectedTargets.filter((target) => target.supportsAltText).map((target) => platformName(target.platform))),
  ].join(", ");

  return (
    <div className="flex flex-col gap-6">
      <FormError ref={errorRef} message={error} />

      {status === "scheduled" ? (
        <p role="status" className="rounded-control border border-info bg-info-soft px-3 py-2 text-sm text-text">
          This post is scheduled. Changes are saved only when it still passes every check, and its accounts
          cannot be changed while it is scheduled.
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <AccountSelector
            workspaceSlug={workspaceSlug}
            targets={targets}
            selectedIds={state.accountIds}
            onToggle={(accountId) => dispatch({ type: "toggle_account", accountId })}
            locked={status === "scheduled"}
          />

          <Field label="Title" hint="Only your team sees it. It names the post in lists.">
            <Input
              value={state.title}
              maxLength={POST_LIMITS.maxTitleLength}
              onChange={(event) => dispatch({ type: "set_title", value: event.target.value })}
            />
          </Field>

          <Tabs value={state.activeTab} onValueChange={(tab) => dispatch({ type: "set_active_tab", tab })}>
            <TabList aria-label="Versions of the post">
              <Tab value={BASE_TAB}>Shared text</Tab>
              {selectedTargets.map((target) => {
                const errors = (issuesByAccount.get(target.accountId) ?? []).filter((issue) => issue.severity === "error").length;
                return (
                  <Tab key={target.accountId} value={target.accountId}>
                    <PlatformIcon platform={target.platform} size="sm" decorative />
                    <span className="max-w-32 truncate">
                      {platformName(target.platform)}
                      <span className="sr-only">, {target.displayName}</span>
                    </span>
                    {errors > 0 ? (
                      <Badge variant="danger" className="px-1.5">
                        {errors}
                        <span className="sr-only">{errors === 1 ? " error" : " errors"}</span>
                      </Badge>
                    ) : null}
                  </Tab>
                );
              })}
            </TabList>

            <TabPanel value={BASE_TAB}>
              <Field
                label="Post text"
                hint="Used for every account that has no version of its own."
              >
                <Textarea
                  rows={8}
                  value={state.content}
                  maxLength={POST_LIMITS.maxContentLength}
                  onChange={(event) => dispatch({ type: "set_content", value: event.target.value })}
                />
              </Field>
              <p className="mt-1 text-right text-xs text-muted tabular-nums">
                {[...state.content].length.toLocaleString("en-US")} characters
              </p>
            </TabPanel>

            {selectedTargets.map((target) => {
              const variant = state.variants[target.accountId];
              const custom = variant?.content !== null && variant?.content !== undefined;
              const text = effectiveContent(state, target.accountId);
              const length = [...text].length;
              const over = target.maxTextLength !== null && length > target.maxTextLength;
              const optionErrors: Record<string, string> = {};
              for (const issue of issuesByAccount.get(target.accountId) ?? []) {
                if (issue.severity === "error" && issue.field.startsWith("options.")) {
                  optionErrors[issue.field.slice("options.".length)] ??= issue.message;
                }
              }
              return (
                <TabPanel key={target.accountId} value={target.accountId} className="flex flex-col gap-4">
                  <div>
                    <Field
                      label={`Text for ${platformName(target.platform)}`}
                      hint={
                        custom
                          ? `${target.displayName} has its own version. Changes to the shared text do not reach it.`
                          : `${target.displayName} uses the shared text. Type here to give it its own version.`
                      }
                    >
                      <Textarea
                        rows={8}
                        value={text}
                        maxLength={POST_LIMITS.maxContentLength}
                        onChange={(event) =>
                          dispatch({ type: "set_variant_content", accountId: target.accountId, value: event.target.value })
                        }
                      />
                    </Field>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      {custom ? (
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() => dispatch({ type: "reset_variant_content", accountId: target.accountId })}
                        >
                          Use the shared text again
                        </Button>
                      ) : (
                        <span />
                      )}
                      <p className={`text-xs tabular-nums ${over ? "font-medium text-danger" : "text-muted"}`}>
                        {length.toLocaleString("en-US")}
                        {target.maxTextLength !== null ? ` / ${target.maxTextLength.toLocaleString("en-US")}` : ""} characters
                      </p>
                    </div>
                  </div>

                  <fieldset className="flex flex-col gap-3 rounded-card border border-border p-4">
                    <legend className="px-1 text-sm font-medium text-text">{platformName(target.platform)} options</legend>
                    <PlatformOptionsForm
                      platform={target.platform}
                      options={variant?.options ?? {}}
                      errors={optionErrors}
                      hasLink={state.linkUrl.trim().length > 0}
                      onChange={(key, value) =>
                        dispatch({ type: "set_variant_option", accountId: target.accountId, key, value })
                      }
                    />
                  </fieldset>
                </TabPanel>
              );
            })}
          </Tabs>

          {/* Assistant slot: the AI assistant of the AI studio phase mounts here. */}
          {assistantSlot ? (
            <ComposerAssistantContext value={assistant}>
              {/* Hidden while the slot renders nothing (for example a role without the feature). */}
              <div data-slot="composer-assistant" className="empty:hidden">
                {assistantSlot}
              </div>
            </ComposerAssistantContext>
          ) : null}

          <Field label="Link" hint="Optional. Attached as a link where the platform has link posts.">
            <Input
              type="url"
              inputMode="url"
              placeholder="https://"
              value={state.linkUrl}
              maxLength={2048}
              onChange={(event) => dispatch({ type: "set_link_url", value: event.target.value })}
            />
          </Field>

          <ComposerMediaList
            workspaceSlug={workspaceSlug}
            media={state.media}
            altTextPlatforms={altTextPlatforms}
            canUpload={canUpload}
            onAdd={(items) => dispatch({ type: "add_media", items })}
            onRemove={(assetId) => dispatch({ type: "remove_media", assetId })}
            onMove={(assetId, direction) => dispatch({ type: "move_media", assetId, direction })}
            onAltChange={(assetId, value) => dispatch({ type: "set_media_alt", assetId, value })}
          />

          <ValidationList validation={validation} checking={!validationFresh} error={validationError} />
        </div>

        <aside aria-labelledby="preview-heading" className="flex min-w-0 flex-col gap-3">
          <div>
            <h2 id="preview-heading" className="text-sm font-medium text-text">
              Preview
            </h2>
            <p className="text-xs text-muted">
              Your text, files and options per account. The platform may lay them out differently.
            </p>
          </div>
          {selectedTargets.length === 0 ? (
            <p className="rounded-card border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
              Select an account to see how the post will read there.
            </p>
          ) : (
            selectedTargets.map((target) => (
              <PostPreview
                key={target.accountId}
                target={target}
                text={effectiveContent(state, target.accountId)}
                linkUrl={state.linkUrl}
                options={state.variants[target.accountId]?.options ?? {}}
                media={state.media.map((item) => ({
                  id: item.id,
                  kind: item.kind,
                  previewUrl: item.previewUrl,
                  altText: item.postAltText,
                  fileName: item.fileName,
                }))}
              />
            ))
          )}
        </aside>
      </div>

      <footer className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-2 border-t border-border bg-surface px-4 py-3 max-md:bottom-16 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="mr-auto flex items-center gap-3">
          <StatusBadge domain="post" status={status} />
          <SaveIndicator state={saveState} dirty={dirty} hasPost={postId !== null} autosaves={autosaves} />
        </div>

        <Button
          variant={showSubmit || schedulingSlot ? "secondary" : "primary"}
          loading={busy === "save"}
          disabled={busy !== null || (postId !== null ? !dirty : blank)}
          onClick={() => void save()}
        >
          {status === "draft" ? "Save draft" : "Save changes"}
        </Button>

        {/* Scheduling slot: "Schedule" and "Publish now" of the scheduler phase mount here. */}
        {schedulingSlot ? (
          <ComposerSchedulingContext value={scheduling}>
            <div data-slot="composer-scheduling" className="flex flex-wrap items-center gap-2">
              {schedulingSlot}
            </div>
          </ComposerSchedulingContext>
        ) : null}

        {showSubmit && status === "draft" ? (
          <>
            <Button
              variant="primary"
              loading={busy === "submit"}
              disabled={busy !== null || submitBlocked}
              aria-describedby={submitBlocked ? submitHintId : undefined}
              onClick={() => void submit()}
            >
              Submit for approval
            </Button>
            {submitBlocked ? (
              <p id={submitHintId} className="flex w-full items-center justify-end gap-1.5 text-xs text-muted">
                {hasBlockingErrors || state.accountIds.length === 0 ? (
                  <CircleAlert aria-hidden="true" className="size-3.5 text-danger" />
                ) : null}
                {state.accountIds.length === 0
                  ? "Select at least one account before submitting."
                  : hasBlockingErrors
                    ? "Fix the errors in the checks list before submitting."
                    : "Checking the post…"}
              </p>
            ) : null}
          </>
        ) : null}

        {canApprove && status === "pending_approval" && postId ? (
          <>
            <Button disabled={busy !== null} onClick={() => setRejecting(true)}>
              Reject
            </Button>
            <Button variant="primary" loading={busy === "approve"} disabled={busy !== null} onClick={() => void approve()}>
              Approve
            </Button>
          </>
        ) : null}
      </footer>

      {postId ? (
        <RejectPostDialog
          open={rejecting}
          onClose={() => setRejecting(false)}
          workspaceSlug={workspaceSlug}
          postId={postId}
          getExpectedUpdatedAt={() => updatedAtRef.current}
          onRejected={() => {
            setRejecting(false);
            toast.success("Post sent back", "The author has been told what to change.");
            router.push(workspaceRoutes.post(postId));
          }}
        />
      ) : null}
    </div>
  );
}
