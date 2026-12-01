"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { PLATFORMS, type PlatformId } from "@/config/platforms";
import { DEFINITION_LIMITS } from "@/lib/automations/constants";
import {
  ACTION_LABELS,
  ACTIONS_BY_TRIGGER,
  CONDITION_LABELS,
  CONDITIONS_BY_TRIGGER,
  isOutboundAction,
  REPLY_TONES,
  TRIGGER_LABELS,
  workflowDefinitionSchema,
  type ActionType,
  type AutomationAction,
  type AutomationCondition,
  type AutomationTrigger,
  type ConditionType,
  type WorkflowDefinition,
} from "@/lib/automations/definition";
import { AUTOMATION_TRIGGER_TYPES, SENTIMENTS, type AutomationTriggerType } from "@/lib/automations/types";
import { routes } from "@/lib/constants/routes";

import { createWorkflowAction, updateWorkflowAction } from "../actions";
import { pathFieldErrors } from "../schemas";
import type { BuilderOptionsDto } from "../types";

/**
 * The workflow form: trigger → conditions → actions as a vertical list of steps
 * (docs/UI_UX_GUIDELINES.md section 10). Steps are added, removed and reordered with
 * buttons, so everything works with a keyboard. The same Zod schema validates here and in
 * the Server Action; the action's answer is the one that counts.
 */

export type WorkflowBuilderProps = {
  workspaceSlug: string;
  options: BuilderOptionsDto;
  /** The saved workflow when editing. Left out for a new one. */
  workflow?: { id: string; name: string; description: string | null; definition: WorkflowDefinition | null; autoSendEnabled: boolean };
};

type Keyed<T> = { key: number; value: T };
type Errors = Record<string, string[]>;

const WEEKDAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const SENTIMENT_LABELS = { positive: "Positive", neutral: "Neutral", negative: "Negative" } as const;
const TONE_LABELS: Readonly<Record<(typeof REPLY_TONES)[number], string>> = {
  friendly: "Friendly",
  professional: "Professional",
  playful: "Playful",
  bold: "Bold",
  informative: "Informative",
  inspirational: "Inspirational",
};

function defaultCondition(type: ConditionType): AutomationCondition {
  switch (type) {
    case "platform":
      return { type, platforms: [] };
    case "account":
      return { type, accountIds: [] };
    case "keyword":
      return { type, keywords: [] };
    case "sentiment":
      return { type, sentiments: ["negative"] };
    case "author_is_new":
      return { type, value: true };
    case "time_of_day":
      return { type, from: "09:00", to: "17:00" };
  }
}

function defaultAction(type: ActionType, selfId: string): AutomationAction {
  switch (type) {
    case "create_notification":
      return { type, recipients: "admins", title: "" };
    case "assign_to_member":
      return { type, userId: selfId };
    case "archive":
      return { type };
    case "draft_ai_reply":
      return { type, tone: "friendly" };
    case "send_reply":
    case "send_message":
    case "send_template_reply":
      return { type, text: "" };
    case "create_draft_post":
      return { type, content: "", accountIds: [] };
  }
}

function toggle<T>(list: readonly T[], item: T, on: boolean): T[] {
  return on ? (list.includes(item) ? [...list] : [...list, item]) : list.filter((entry) => entry !== item);
}

/** Messages of every error whose path starts with `prefix`. */
function errorsUnder(errors: Errors, prefix: string): string[] {
  return Object.entries(errors)
    .filter(([path]) => path === prefix || path.startsWith(`${prefix}.`))
    .flatMap(([, messages]) => messages);
}

function StepErrors({ messages, id }: { messages: string[]; id: string }) {
  if (messages.length === 0) return null;
  return (
    <ul id={id} role="alert" className="flex flex-col gap-1 text-sm text-danger">
      {[...new Set(messages)].map((message) => (
        <li key={message}>{message}</li>
      ))}
    </ul>
  );
}

function CheckGroup({ legend, children, hint }: { legend: string; children: ReactNode; hint?: string }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium text-text">{legend}</legend>
      {hint ? <p className="text-xs text-muted">{hint}</p> : null}
      <div className="flex flex-wrap gap-x-5 gap-y-2">{children}</div>
    </fieldset>
  );
}

/** One keyword per line. Keeps what the person typed; the list is derived from it. */
function KeywordEditor({ value, onChange, disabled }: { value: string[]; onChange: (keywords: string[]) => void; disabled: boolean }) {
  const [raw, setRaw] = useState(value.join("\n"));
  return (
    <Field label="Keywords" hint={`One per line, up to ${DEFINITION_LIMITS.maxKeywords}. Matches when the text contains any of them; capital letters do not matter.`}>
      <Textarea
        rows={3}
        value={raw}
        disabled={disabled}
        onChange={(event) => {
          setRaw(event.target.value);
          onChange(event.target.value.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
        }}
      />
    </Field>
  );
}

export function WorkflowBuilder({ workspaceSlug, options, workflow }: WorkflowBuilderProps) {
  const router = useRouter();
  const toast = useToast();
  const formId = useId();
  const errorRef = useRef<HTMLDivElement>(null);
  const [isPending, startTransition] = useTransition();

  const initial = workflow?.definition ?? null;
  const initialConditions = initial?.conditions ?? [];
  const initialActions = initial?.actions ?? [];
  const self = options.members.find((member) => member.isSelf) ?? options.members[0];
  const selfId = self?.userId ?? "";

  const [name, setName] = useState(workflow?.name ?? "");
  const [description, setDescription] = useState(workflow?.description ?? "");
  const [trigger, setTrigger] = useState<AutomationTrigger>(initial?.trigger ?? { type: "comment_received" });
  // Stable keys for the step lists: saved steps are numbered first, new steps continue the count.
  const [conditions, setConditions] = useState<Keyed<AutomationCondition>[]>(() => initialConditions.map((value, index) => ({ key: index, value })));
  const [actions, setActions] = useState<Keyed<AutomationAction>[]>(() => initialActions.map((value, index) => ({ key: initialConditions.length + index, value })));
  const [nextKey, setNextKey] = useState(initialConditions.length + initialActions.length);
  const [newCondition, setNewCondition] = useState<ConditionType | "">("");
  const [newAction, setNewAction] = useState<ActionType | "">("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const triggerType = trigger.type;
  const allowedConditions = CONDITIONS_BY_TRIGGER[triggerType].filter((type) => !conditions.some((item) => item.value.type === type));
  const platforms = [...new Set(options.accounts.map((account) => account.platform))];

  /** Why an action cannot be used with the connected accounts, or null. */
  function unavailableReason(type: ActionType): string | null {
    if (type !== "draft_ai_reply" && !isOutboundAction(type)) return null;
    if (triggerType === "comment_received" && !options.accounts.some((account) => account.canReplyToComments)) {
      return "None of the connected accounts can reply to comments through its platform's API.";
    }
    if (triggerType === "message_received" && !options.accounts.some((account) => account.canSendMessages)) {
      return "None of the connected accounts can send direct messages through its platform's API.";
    }
    return null;
  }

  // The template reply covers comments and messages; the two single-purpose send types stay
  // readable when a saved workflow has them but are not offered for new steps.
  const offeredActions = ACTIONS_BY_TRIGGER[triggerType].filter((type) => type !== "send_reply" && type !== "send_message");
  const unavailable = offeredActions.map((type) => ({ type, reason: unavailableReason(type) })).filter((item) => item.reason !== null);

  function changeTrigger(type: AutomationTriggerType) {
    const next: AutomationTrigger = type === "schedule" ? { type, frequency: "daily", time: "09:00" } : { type };
    const keptConditions = conditions.filter((item) => CONDITIONS_BY_TRIGGER[type].includes(item.value.type));
    const keptActions = actions.filter((item) => ACTIONS_BY_TRIGGER[type].includes(item.value.type));
    const removed = conditions.length - keptConditions.length + (actions.length - keptActions.length);
    setTrigger(next);
    setConditions(keptConditions);
    setActions(keptActions);
    setNewCondition("");
    setNewAction("");
    setErrors({});
    setAnnouncement(removed > 0 ? `${removed} ${removed === 1 ? "step was" : "steps were"} removed because ${removed === 1 ? "it does" : "they do"} not fit the new trigger.` : "");
  }

  function move<T>(list: Keyed<T>[], index: number, by: -1 | 1): Keyed<T>[] {
    const target = index + by;
    const a = list[index];
    const b = list[target];
    if (!a || !b) return list;
    const next = [...list];
    next[index] = b;
    next[target] = a;
    return next;
  }

  function updateCondition(key: number, value: AutomationCondition) {
    setConditions((list) => list.map((item) => (item.key === key ? { key, value } : item)));
  }
  function updateAction(key: number, value: AutomationAction) {
    setActions((list) => list.map((item) => (item.key === key ? { key, value } : item)));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const definition = { trigger, conditions: conditions.map((item) => item.value), actions: actions.map((item) => item.value) };
    const parsed = workflowDefinitionSchema.safeParse(definition);
    const found: Errors = parsed.success ? {} : pathFieldErrors(parsed.error);
    if (name.trim() === "") found.name = ["Give the workflow a name."];
    setErrors(found);
    if (Object.keys(found).length > 0 || !parsed.success) {
      setFormError("Some steps need attention. The messages are next to each step.");
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }

    startTransition(async () => {
      const payload = { workspaceSlug, name, description, definition: parsed.data };
      const result = workflow
        ? await updateWorkflowAction({ ...payload, workflowId: workflow.id })
        : await createWorkflowAction(payload);

      if (!result.ok) {
        const serverErrors: Errors = {};
        for (const [path, messages] of Object.entries(result.error.fieldErrors ?? {})) {
          serverErrors[path.replace(/^definition\./, "")] = messages;
        }
        setErrors(serverErrors);
        setFormError(result.error.message);
        requestAnimationFrame(() => errorRef.current?.focus());
        return;
      }

      if (workflow) {
        // The database switches sending without approval off when the steps change.
        const autoSendSwitchedOff = workflow.autoSendEnabled && "autoSend" in result.data && !result.data.autoSend.enabled;
        if (autoSendSwitchedOff) {
          toast.success(
            "Workflow saved",
            "Sending without approval was switched off because the steps changed. Turn it on again if the new steps should send directly.",
          );
        } else {
          toast.success("Workflow saved");
        }
        router.refresh();
      } else if ("workflowId" in result.data) {
        toast.success("Workflow saved as a draft", "Test it, then activate it when it does what you want.");
        router.push(routes.workspace(workspaceSlug).automation(result.data.workflowId));
      }
    });
  }

  function conditionEditor(item: Keyed<AutomationCondition>) {
    const condition = item.value;
    switch (condition.type) {
      case "platform":
        return platforms.length === 0 ? (
          <p className="text-sm text-muted">Connect an account first: there is no platform to choose yet.</p>
        ) : (
          <CheckGroup legend="Platforms">
            {platforms.map((platform: PlatformId) => (
              <Checkbox
                key={platform}
                label={PLATFORMS[platform].displayName}
                checked={condition.platforms.includes(platform)}
                disabled={isPending}
                onChange={(event) => updateCondition(item.key, { ...condition, platforms: toggle(condition.platforms, platform, event.target.checked) })}
              />
            ))}
          </CheckGroup>
        );
      case "account":
        return options.accounts.length === 0 ? (
          <p className="text-sm text-muted">Connect an account first: there is no account to choose yet.</p>
        ) : (
          <CheckGroup legend="Accounts">
            {options.accounts.map((account) => (
              <Checkbox
                key={account.id}
                label={`${account.displayName} (${account.platformLabel})`}
                checked={condition.accountIds.includes(account.id)}
                disabled={isPending}
                onChange={(event) => updateCondition(item.key, { ...condition, accountIds: toggle(condition.accountIds, account.id, event.target.checked) })}
              />
            ))}
          </CheckGroup>
        );
      case "keyword":
        return <KeywordEditor value={condition.keywords} disabled={isPending} onChange={(keywords) => updateCondition(item.key, { ...condition, keywords })} />;
      case "sentiment":
        return (
          <CheckGroup legend="Sentiment" hint="A comment whose sentiment is not known yet does not match.">
            {SENTIMENTS.map((sentiment) => (
              <Checkbox
                key={sentiment}
                label={SENTIMENT_LABELS[sentiment]}
                checked={condition.sentiments.includes(sentiment)}
                disabled={isPending}
                onChange={(event) => updateCondition(item.key, { ...condition, sentiments: toggle(condition.sentiments, sentiment, event.target.checked) })}
              />
            ))}
          </CheckGroup>
        );
      case "author_is_new":
        return (
          <Field label="The author">
            <Select value={condition.value ? "new" : "returning"} disabled={isPending} onChange={(event) => updateCondition(item.key, { ...condition, value: event.target.value === "new" })}>
              <option value="new">has not written before</option>
              <option value="returning">has written before</option>
            </Select>
          </Field>
        );
      case "time_of_day":
        return (
          <div className="flex flex-col gap-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="From">
                <Input type="time" value={condition.from} disabled={isPending} onChange={(event) => updateCondition(item.key, { ...condition, from: event.target.value })} />
              </Field>
              <Field label="Until">
                <Input type="time" value={condition.to} disabled={isPending} onChange={(event) => updateCondition(item.key, { ...condition, to: event.target.value })} />
              </Field>
            </div>
            <p className="text-xs text-muted">In the workspace timezone ({options.timezone}). A start later than the end spans midnight.</p>
          </div>
        );
    }
  }

  function actionEditor(item: Keyed<AutomationAction>) {
    const action = item.value;
    switch (action.type) {
      case "create_notification":
        return (
          <div className="flex flex-col gap-3">
            <Field label="Who is notified">
              <Select
                value={action.recipients}
                disabled={isPending}
                onChange={(event) => updateAction(item.key, { ...action, recipients: event.target.value === "all_members" ? "all_members" : "admins" })}
              >
                <option value="admins">Owners and admins</option>
                <option value="all_members">Every member</option>
              </Select>
            </Field>
            <Field label="Title" required>
              <Input value={action.title} maxLength={DEFINITION_LIMITS.notificationTitleChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, title: event.target.value })} />
            </Field>
            <Field label="Text" hint="Optional.">
              <Textarea rows={2} value={action.body ?? ""} maxLength={DEFINITION_LIMITS.notificationBodyChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, body: event.target.value })} />
            </Field>
          </div>
        );
      case "assign_to_member":
        return (
          <Field label="Assign to" required>
            <Select value={action.userId} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, userId: event.target.value })}>
              {options.members.some((member) => member.userId === action.userId) ? null : <option value={action.userId}>Choose a member</option>}
              {options.members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.isSelf ? `Me (${member.name})` : member.name}
                </option>
              ))}
            </Select>
          </Field>
        );
      case "archive":
        return <p className="text-sm text-muted">A comment is archived; a conversation is closed. Nothing is deleted on the platform.</p>;
      case "draft_ai_reply":
        return (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">
              AI writes a draft reply. It waits in the approval queue and is sent only after a person approves it. Each draft uses one AI credit.
            </p>
            {options.aiAvailable ? null : (
              <p role="note" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
                AI is not set up in this environment. Until it is, this step is skipped and the run history says so.
              </p>
            )}
            <Field label="Tone">
              <Select
                value={action.tone ?? "friendly"}
                disabled={isPending}
                onChange={(event) => {
                  const tone = REPLY_TONES.find((entry) => entry === event.target.value);
                  if (tone) updateAction(item.key, { ...action, tone });
                }}
              >
                {REPLY_TONES.map((tone) => (
                  <option key={tone} value={tone}>
                    {TONE_LABELS[tone]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Notes for the AI" hint="Optional. For example: always thank the person, never promise refunds.">
              <Textarea rows={2} value={action.brandNotes ?? ""} maxLength={DEFINITION_LIMITS.brandNotesChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, brandNotes: event.target.value })} />
            </Field>
          </div>
        );
      case "send_reply":
      case "send_message":
      case "send_template_reply":
        return (
          <div className="flex flex-col gap-3">
            <Field label="Reply text" required hint={`Sent exactly as written. Up to ${DEFINITION_LIMITS.replyTextChars} characters.`}>
              <Textarea rows={3} value={action.text} maxLength={DEFINITION_LIMITS.replyTextChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, text: event.target.value })} />
            </Field>
            <p className="text-sm text-muted">
              {workflow?.autoSendEnabled
                ? "Sending without approval is on for this workflow: the reply is sent directly, up to the daily limit, and only where the platform allows it."
                : "The reply waits in the approval queue until a person approves it."}
            </p>
          </div>
        );
      case "create_draft_post":
        return (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">Creates a draft. Nothing is scheduled or published by the workflow.</p>
            <Field label="Title" hint="Optional.">
              <Input value={action.title ?? ""} maxLength={DEFINITION_LIMITS.postTitleChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, title: event.target.value })} />
            </Field>
            <Field label="Post text" required>
              <Textarea rows={3} value={action.content} maxLength={DEFINITION_LIMITS.postContentChars} disabled={isPending} onChange={(event) => updateAction(item.key, { ...action, content: event.target.value })} />
            </Field>
            {options.accounts.length > 0 ? (
              <CheckGroup legend="Accounts for the draft" hint="Optional.">
                {options.accounts.map((account) => (
                  <Checkbox
                    key={account.id}
                    label={`${account.displayName} (${account.platformLabel})`}
                    checked={action.accountIds.includes(account.id)}
                    disabled={isPending}
                    onChange={(event) => updateAction(item.key, { ...action, accountIds: toggle(action.accountIds, account.id, event.target.checked) })}
                  />
                ))}
              </CheckGroup>
            ) : null}
          </div>
        );
    }
  }

  function stepControls(kind: "condition" | "action", index: number, count: number, label: string, onMove: (by: -1 | 1) => void, onRemove: () => void) {
    const position = index + 1;
    return (
      <div className="flex items-center gap-1">
        <IconButton aria-label={`Move ${kind} ${position}, ${label}, up`} size="sm" disabled={isPending || index === 0} onClick={() => onMove(-1)}>
          <ArrowUp aria-hidden="true" className="size-4" />
        </IconButton>
        <IconButton aria-label={`Move ${kind} ${position}, ${label}, down`} size="sm" disabled={isPending || index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown aria-hidden="true" className="size-4" />
        </IconButton>
        <IconButton aria-label={`Remove ${kind} ${position}, ${label}`} size="sm" disabled={isPending} onClick={onRemove}>
          <Trash2 aria-hidden="true" className="size-4" />
        </IconButton>
      </div>
    );
  }

  const triggerErrors = errorsUnder(errors, "trigger");

  return (
    <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-6">
      <FormError ref={errorRef} message={formError} />
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name" required error={errors.name?.[0]}>
          <Input name="name" value={name} maxLength={DEFINITION_LIMITS.nameChars} disabled={isPending} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Description" hint="Optional. Helps your team know what this workflow is for." error={errors.description?.[0]}>
          <Input name="description" value={description} maxLength={DEFINITION_LIMITS.descriptionChars} disabled={isPending} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </div>

      <ol className="flex flex-col gap-4">
        <li>
          <Card>
            <CardHeader>
              <CardTitle as="h2">1. When this happens</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Field label="Trigger" required>
                <Select
                  name="trigger"
                  value={triggerType}
                  disabled={isPending}
                  onChange={(event) => {
                    const next = AUTOMATION_TRIGGER_TYPES.find((type) => type === event.target.value);
                    if (next) changeTrigger(next);
                  }}
                >
                  {AUTOMATION_TRIGGER_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {TRIGGER_LABELS[type]}
                    </option>
                  ))}
                </Select>
              </Field>

              {trigger.type === "schedule" ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="How often">
                      <Select
                        value={trigger.frequency}
                        disabled={isPending}
                        onChange={(event) =>
                          setTrigger(
                            event.target.value === "weekly"
                              ? { type: "schedule", frequency: "weekly", time: trigger.time, weekdays: [1] }
                              : { type: "schedule", frequency: "daily", time: trigger.time },
                          )
                        }
                      >
                        <option value="daily">Every day</option>
                        <option value="weekly">On chosen days of the week</option>
                      </Select>
                    </Field>
                    <Field label="At" hint={`In the workspace timezone (${options.timezone}).`}>
                      <Input type="time" value={trigger.time} disabled={isPending} onChange={(event) => setTrigger({ ...trigger, time: event.target.value })} />
                    </Field>
                  </div>
                  {trigger.frequency === "weekly" ? (
                    <CheckGroup legend="Days">
                      {WEEKDAY_LABELS.map((label, day) => (
                        <Checkbox
                          key={label}
                          label={label}
                          checked={(trigger.weekdays ?? []).includes(day)}
                          disabled={isPending}
                          onChange={(event) => setTrigger({ ...trigger, weekdays: toggle(trigger.weekdays ?? [], day, event.target.checked).sort((a, b) => a - b) })}
                        />
                      ))}
                    </CheckGroup>
                  ) : null}
                </>
              ) : null}
              <StepErrors id={`${formId}-trigger-errors`} messages={triggerErrors} />
            </CardContent>
          </Card>
        </li>

        <li>
          <Card>
            <CardHeader>
              <CardTitle as="h2">2. Only if</CardTitle>
              <p className="text-sm text-muted">
                {CONDITIONS_BY_TRIGGER[triggerType].length === 0
                  ? "A schedule has no conditions: it runs at its time."
                  : "Every condition must be true. Without conditions, every event runs the actions."}
              </p>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {conditions.length === 0 && CONDITIONS_BY_TRIGGER[triggerType].length > 0 ? <p className="text-sm text-muted">No conditions yet.</p> : null}
              <ol className="flex flex-col gap-3">
                {conditions.map((item, index) => {
                  const label = CONDITION_LABELS[item.value.type];
                  return (
                    <li key={item.key} className="flex flex-col gap-3 rounded-control border border-border bg-surface p-3">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="text-sm font-semibold text-text">
                          Condition {index + 1}: {label}
                        </h3>
                        {stepControls(
                          "condition", index, conditions.length, label,
                          (by) => {
                            setConditions((list) => move(list, index, by));
                            setAnnouncement(`${label} moved to position ${index + 1 + by} of ${conditions.length}.`);
                          },
                          () => {
                            setConditions((list) => list.filter((entry) => entry.key !== item.key));
                            setAnnouncement(`${label} removed.`);
                          },
                        )}
                      </div>
                      {conditionEditor(item)}
                      <StepErrors id={`${formId}-condition-${item.key}-errors`} messages={errorsUnder(errors, `conditions.${index}`)} />
                    </li>
                  );
                })}
              </ol>

              {allowedConditions.length > 0 ? (
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Add a condition" className="min-w-56 flex-1">
                    <Select value={newCondition} disabled={isPending} onChange={(event) => setNewCondition(allowedConditions.find((type) => type === event.target.value) ?? "")}>
                      <option value="">Choose a condition</option>
                      {allowedConditions.map((type) => (
                        <option key={type} value={type}>
                          {CONDITION_LABELS[type]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button
                    disabled={isPending || newCondition === ""}
                    onClick={() => {
                      if (newCondition === "") return;
                      setConditions((list) => [...list, { key: nextKey, value: defaultCondition(newCondition) }]);
                      setNextKey((key) => key + 1);
                      setAnnouncement(`${CONDITION_LABELS[newCondition]} added.`);
                      setNewCondition("");
                    }}
                  >
                    <Plus aria-hidden="true" className="size-4" />
                    Add condition
                  </Button>
                </div>
              ) : null}
              <StepErrors id={`${formId}-conditions-errors`} messages={errors.conditions ?? []} />
            </CardContent>
          </Card>
        </li>

        <li>
          <Card>
            <CardHeader>
              <CardTitle as="h2">3. Do this</CardTitle>
              <p className="text-sm text-muted">Actions run from top to bottom. If one fails, the ones after it do not run.</p>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {actions.length === 0 ? <p className="text-sm text-muted">No actions yet. Add at least one.</p> : null}
              <ol className="flex flex-col gap-3">
                {actions.map((item, index) => {
                  const label = ACTION_LABELS[item.value.type];
                  return (
                    <li key={item.key} className="flex flex-col gap-3 rounded-control border border-border bg-surface p-3">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="text-sm font-semibold text-text">
                          Action {index + 1}: {label}
                        </h3>
                        {stepControls(
                          "action", index, actions.length, label,
                          (by) => {
                            setActions((list) => move(list, index, by));
                            setAnnouncement(`${label} moved to position ${index + 1 + by} of ${actions.length}.`);
                          },
                          () => {
                            setActions((list) => list.filter((entry) => entry.key !== item.key));
                            setAnnouncement(`${label} removed.`);
                          },
                        )}
                      </div>
                      {actionEditor(item)}
                      <StepErrors id={`${formId}-action-${item.key}-errors`} messages={errorsUnder(errors, `actions.${index}`)} />
                    </li>
                  );
                })}
              </ol>

              <div className="flex flex-wrap items-end gap-3">
                <Field label="Add an action" className="min-w-56 flex-1">
                  <Select value={newAction} disabled={isPending || actions.length >= DEFINITION_LIMITS.maxActions} onChange={(event) => setNewAction(offeredActions.find((type) => type === event.target.value) ?? "")}>
                    <option value="">Choose an action</option>
                    {offeredActions.map((type) => (
                      <option key={type} value={type} disabled={unavailableReason(type) !== null}>
                        {ACTION_LABELS[type]}
                        {unavailableReason(type) !== null ? " (not available)" : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button
                  disabled={isPending || newAction === "" || actions.length >= DEFINITION_LIMITS.maxActions}
                  onClick={() => {
                    if (newAction === "") return;
                    setActions((list) => [...list, { key: nextKey, value: defaultAction(newAction, selfId) }]);
                    setNextKey((key) => key + 1);
                    setAnnouncement(`${ACTION_LABELS[newAction]} added.`);
                    setNewAction("");
                  }}
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Add action
                </Button>
              </div>
              {unavailable.length > 0 ? (
                <ul className="flex flex-col gap-1 text-sm text-muted">
                  {unavailable.map((item) => (
                    <li key={item.type}>
                      <span className="font-medium text-text">{ACTION_LABELS[item.type]}</span> is not available: {item.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
              <StepErrors id={`${formId}-actions-errors`} messages={errors.actions ?? []} />
            </CardContent>
          </Card>
        </li>
      </ol>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <p className="mr-auto text-sm text-muted">
          {workflow ? "Saving does not change whether the workflow is active." : "A new workflow is saved as a draft and does nothing until you activate it."}
        </p>
        <Button type="submit" variant="primary" loading={isPending}>
          {workflow ? "Save changes" : "Save workflow"}
        </Button>
      </div>
    </form>
  );
}
