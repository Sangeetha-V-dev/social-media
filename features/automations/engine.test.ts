// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { workflowDefinitionSchema, type WorkflowDefinition, type WorkflowDefinitionInput } from "@/lib/automations/definition";
import type { ScheduleTrigger } from "@/lib/automations/schedule";
import type { StoredAutomationEvent } from "@/lib/automations/types";

import {
  readStoredEvent,
  resolveWaitingStep,
  runAutomationPass,
  type AutomationStore,
  type EngineOptions,
  type EngineRun,
  type EngineWorkflow,
  type LoadedEvent,
  type SuggestionState,
} from "./engine";
import type { ActionAccount, ExecutorDeps } from "./executors";
import type { RunStatus, StepResult } from "./types";

/**
 * The engine against an in-memory store that follows the rules of the database functions
 * (`claim_automation_runs`, `finish_automation_run`) and a clock the test moves.
 */

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const USER = "a0000000-0000-4000-8000-000000000001";
const ADMIN = "a0000000-0000-4000-8000-000000000002";

const account: ActionAccount = {
  id: "aaaaaaaa-0000-4000-8000-0000000000a2",
  platform: "instagram",
  displayName: "Acme IG",
  externalAccountId: "ig-1",
  canReplyToComments: true,
  canSendMessages: true,
};

type MemoryRun = EngineRun & {
  status: RunStatus;
  dedupeKey: string;
  startedAt: Date | null;
  /** `automation_runs.available_at`: not claimed before this time. */
  availableAt: Date | null;
  errorMessage: string | null;
  lockedBy: string | null;
  claims: number;
};
type MemoryWorkflow = EngineWorkflow & { status: string; consecutiveFailures: number; triggerType: string; scheduleTrigger?: ScheduleTrigger };
type MemoryEvent = { inbound?: boolean; text?: string; sentiment?: "positive" | "neutral" | "negative" | null; authorIsNew?: boolean | null; lastInboundAt?: string | null; missing?: boolean };

function uuid(n: number, prefix = "11111111"): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function createWorld(start = "2026-11-30T12:00:00.000Z") {
  let nowMs = Date.parse(start);
  let elapsed = 0;
  let counter = 0;
  const workflows = new Map<string, MemoryWorkflow>();
  const runs: MemoryRun[] = [];
  const events = new Map<string, MemoryEvent>();
  const suggestions: Array<SuggestionState & { runId: string; text: string }> = [];
  const pauses: string[] = [];
  const now = () => new Date(nowMs);

  const store: AutomationStore = {
    async listActiveScheduleWorkflows() {
      return [...workflows.values()]
        .filter((workflow) => workflow.status === "active" && workflow.scheduleTrigger)
        .map((workflow) => ({ id: workflow.id, workspaceId: workflow.workspaceId, timezone: workflow.timezone, trigger: workflow.scheduleTrigger as ScheduleTrigger }));
    },
    async enqueueRun(input) {
      if (runs.some((run) => run.workflowId === input.workflowId && run.dedupeKey === input.dedupeKey)) return false;
      runs.push({
        id: uuid(++counter),
        workspaceId: input.workspaceId,
        workflowId: input.workflowId,
        triggerEvent: input.triggerEvent,
        steps: [],
        status: "queued",
        dedupeKey: input.dedupeKey,
        startedAt: null,
        availableAt: null,
        errorMessage: null,
        lockedBy: null,
        claims: 0,
      });
      return true;
    },
    async listStaleRunningRuns(before, limit) {
      return runs.filter((run) => run.status === "running" && run.startedAt !== null && run.startedAt < before).slice(0, limit);
    },
    async listWaitingRuns(limit) {
      return runs.filter((run) => run.status === "waiting_approval").slice(0, limit);
    },
    async listSuggestions(_workspaceId, runId) {
      return suggestions.filter((suggestion) => suggestion.runId === runId).map(({ id, status }) => ({ id, status }));
    },
    async claimRuns(batchSize, workerId) {
      const due = runs
        .filter(
          (run) =>
            run.status === "queued" &&
            workflows.get(run.workflowId)?.status === "active" &&
            (run.availableAt === null || run.availableAt <= now()),
        )
        .slice(0, batchSize);
      for (const run of due) {
        run.status = "running";
        run.lockedBy = workerId;
        run.startedAt = now();
        run.claims += 1;
      }
      return due;
    },
    async deferRun(runId, until) {
      // As `defer_automation_run`: only a running run, back to queued, not started.
      const run = runs.find((item) => item.id === runId);
      if (!run) throw new Error("NOT_FOUND");
      if (run.status !== "running") throw new Error("CONFLICT");
      run.status = "queued";
      run.lockedBy = null;
      run.startedAt = null;
      run.availableAt = until;
    },
    async finishRun(runId, status, steps, errorMessage) {
      const run = runs.find((item) => item.id === runId);
      if (!run) throw new Error("NOT_FOUND");
      if (run.status !== "running" && run.status !== "waiting_approval") throw new Error("CONFLICT");
      run.status = status;
      run.steps = steps;
      run.errorMessage = errorMessage;
      const workflow = workflows.get(run.workflowId);
      if (!workflow) return "";
      if (status === "failed") {
        workflow.consecutiveFailures += 1;
        if (workflow.consecutiveFailures >= 5 && workflow.status === "active") workflow.status = "error";
      } else if (status === "succeeded") {
        workflow.consecutiveFailures = 0;
      }
      return workflow.status;
    },
    async getWorkflow(workspaceId, workflowId) {
      const workflow = workflows.get(workflowId);
      // A snapshot, like a row read from the database.
      return workflow && workflow.workspaceId === workspaceId ? { ...workflow } : null;
    },
    async countRunsStartedSince({ workspaceId, workflowId, since, excludeRunId }) {
      return runs.filter(
        (run) =>
          run.workspaceId === workspaceId &&
          (!workflowId || run.workflowId === workflowId) &&
          run.id !== excludeRunId &&
          run.startedAt !== null &&
          run.startedAt >= since &&
          ["running", "waiting_approval", "succeeded", "failed"].includes(run.status),
      ).length;
    },
    async loadEvent(event): Promise<LoadedEvent> {
      const stored = events.get(event.entityId);
      if (!stored || stored.missing) return { found: false, reason: "The comment no longer exists." };
      const isMessage = event.type === "message_received";
      return {
        found: true,
        inbound: stored.inbound ?? true,
        account,
        target: isMessage
          ? { kind: "conversation", id: uuid(1, "dddddddd"), messageId: event.entityId, body: stored.text ?? "Hello", participantExternalId: "psid-1", participantName: "Sam", lastInboundAt: stored.lastInboundAt === undefined ? now().toISOString() : stored.lastInboundAt }
          : { kind: "comment", id: event.entityId, externalCommentId: "ext-c", externalPostId: "ext-p", threadExternalCommentId: "ext-c", body: stored.text ?? "Hello", authorName: "Sam", postText: null },
        facts: { platform: "instagram", accountId: account.id, text: stored.text ?? "Hello", sentiment: stored.sentiment ?? null },
      };
    },
    async isAuthorNew(event) {
      return events.get(event.entityId)?.authorIsNew ?? null;
    },
    async recordAutoPause(workflow) {
      pauses.push(workflow.id);
    },
  };

  const deps = {
    listRecipients: vi.fn<ExecutorDeps["listRecipients"]>(async () => [USER, ADMIN]),
    notify: vi.fn<ExecutorDeps["notify"]>(async (userIds) => ({ ok: true, recipients: userIds.length })),
    isActiveMember: vi.fn<ExecutorDeps["isActiveMember"]>(async () => true),
    assign: vi.fn<ExecutorDeps["assign"]>(async () => undefined),
    archive: vi.fn<ExecutorDeps["archive"]>(async () => undefined),
    draftReply: vi.fn<ExecutorDeps["draftReply"]>(async () => ({ status: "drafted", text: "Sorry about that!", generationId: null })),
    createSuggestion: vi.fn<ExecutorDeps["createSuggestion"]>(async (input) => {
      const id = uuid(suggestions.length + 1, "eeeeeeee");
      suggestions.push({ id, status: "pending_approval", runId: input.runId, text: input.text });
      return { id };
    }),
    reserveAutoSend: vi.fn<ExecutorDeps["reserveAutoSend"]>(async () => true),
    releaseAutoSend: vi.fn<ExecutorDeps["releaseAutoSend"]>(async () => true),
    sendCommentReply: vi.fn<ExecutorDeps["sendCommentReply"]>(async () => ({ externalId: "ext-reply" })),
    sendMessage: vi.fn<ExecutorDeps["sendMessage"]>(async () => ({ externalId: "ext-msg" })),
    createDraftPost: vi.fn<ExecutorDeps["createDraftPost"]>(async () => ({ postId: uuid(1, "ffffffff") })),
  };

  function addWorkflow(id: string, definition: WorkflowDefinitionInput | null, overrides: Partial<MemoryWorkflow> = {}): MemoryWorkflow {
    const parsed: WorkflowDefinition | null = definition ? workflowDefinitionSchema.parse(definition) : null;
    const workflow: MemoryWorkflow = {
      id,
      workspaceId: WORKSPACE,
      workspaceSlug: "acme",
      timezone: "UTC",
      name: `Workflow ${id.slice(0, 4)}`,
      definition: parsed,
      autoSendEnabled: false,
      autoSendDailyCap: null,
      status: "active",
      consecutiveFailures: 0,
      triggerType: parsed?.trigger.type ?? "comment_received",
      scheduleTrigger: parsed?.trigger.type === "schedule" ? parsed.trigger : undefined,
      ...overrides,
    };
    workflows.set(id, workflow);
    return workflow;
  }

  /** What `enqueueAutomationEvent` does: one queued run per workflow and event. */
  function emit(workflowId: string, entityId: string, event: MemoryEvent = {}, type: StoredAutomationEvent["type"] = "comment_received"): MemoryRun {
    events.set(entityId, event);
    const triggerEvent: StoredAutomationEvent = { type, workspaceId: WORKSPACE, socialAccountId: account.id, entityId, occurredAt: now().toISOString(), origin: "contact", payload: {} };
    const dedupeKey = `${type}:${entityId}`;
    const existing = runs.find((run) => run.workflowId === workflowId && run.dedupeKey === dedupeKey);
    if (existing) return existing;
    const run: MemoryRun = { id: uuid(++counter), workspaceId: WORKSPACE, workflowId, triggerEvent, steps: [], status: "queued", dedupeKey, startedAt: null, availableAt: null, errorMessage: null, lockedBy: null, claims: 0 };
    runs.push(run);
    return run;
  }

  const errors: Array<{ message: string; fields: Record<string, unknown> }> = [];
  function pass(options: EngineOptions = {}, costPerClaimMs = 0) {
    elapsed = 0;
    const claim = store.claimRuns.bind(store);
    const timed: AutomationStore = { ...store, claimRuns: async (size, worker) => { const result = await claim(size, worker); elapsed += costPerClaimMs; return result; } };
    return runAutomationPass({ runId: `worker-${++counter}`, elapsedMs: () => elapsed }, timed, deps, { now, logError: (message, fields) => errors.push({ message, fields }), ...options });
  }

  return {
    store, deps, workflows, runs, suggestions, pauses, errors, addWorkflow, emit, pass, now,
    advance: (ms: number) => { nowMs += ms; },
    steps: (run: MemoryRun) => run.steps as StepResult[],
  };
}

const WF = uuid(1, "22222222");
const comment = (n: number) => uuid(n, "cccccccc");

const notifyAndAssign: WorkflowDefinitionInput = {
  trigger: { type: "comment_received" },
  conditions: [{ type: "sentiment", sentiments: ["negative"] }],
  actions: [
    { type: "create_notification", recipients: "admins", title: "Negative comment" },
    { type: "assign_to_member", userId: USER },
  ],
};

const aiReply: WorkflowDefinitionInput = { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "draft_ai_reply" }] };
const templateReply: WorkflowDefinitionInput = { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "send_template_reply", text: "Thanks!" }] };

describe("conditions", () => {
  it("runs the actions in order when the conditions match and records each step", async () => {
    const world = createWorld();
    world.addWorkflow(WF, notifyAndAssign);
    const run = world.emit(WF, comment(1), { sentiment: "negative" });

    const stats = await world.pass();

    expect(run.status).toBe("succeeded");
    expect(world.steps(run).map((step) => [step.type, step.status])).toEqual([
      ["conditions", "succeeded"],
      ["create_notification", "succeeded"],
      ["assign_to_member", "succeeded"],
    ]);
    expect(world.deps.notify.mock.invocationCallOrder[0]).toBeLessThan(world.deps.assign.mock.invocationCallOrder[0] ?? 0);
    expect(stats).toMatchObject({ claimed: 1, succeeded: 1, failed: 0, skipped: 0 });
  });

  it("skips the run with the reason when a condition is false, and does nothing", async () => {
    const world = createWorld();
    world.addWorkflow(WF, notifyAndAssign);
    const positive = world.emit(WF, comment(1), { sentiment: "positive" });
    const unknown = world.emit(WF, comment(2), { sentiment: null });
    // Long after the events: the wait for a sentiment is over (see "waiting for the sentiment").
    world.advance(16 * 60_000);

    const stats = await world.pass();

    expect(positive.status).toBe("skipped");
    expect(positive.errorMessage).toBe("Conditions not met: The sentiment is positive, which is not in the list.");
    expect(unknown.errorMessage).toBe("Conditions not met: The sentiment of this comment is not known yet.");
    expect(world.steps(positive)).toHaveLength(1);
    expect(world.deps.notify).not.toHaveBeenCalled();
    expect(world.deps.assign).not.toHaveBeenCalled();
    expect(stats.skipped).toBe(2);
  });

  describe("waiting for the sentiment of a comment", () => {
    it("puts the run back in the queue instead of skipping it, and claims it once per pass", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const run = world.emit(WF, comment(1), { sentiment: null });

      const stats = await world.pass();

      expect(run.status).toBe("queued");
      expect(run.errorMessage).toBeNull();
      expect(run.startedAt).toBeNull();
      // Offered again one minute later, not in the same pass (no busy loop).
      expect(run.availableAt?.toISOString()).toBe("2026-11-30T12:01:00.000Z");
      expect(run.claims).toBe(1);
      expect(stats).toMatchObject({ claimed: 1, deferred: 1, skipped: 0, succeeded: 0, failed: 0 });
      expect(world.deps.notify).not.toHaveBeenCalled();
      expect(world.deps.assign).not.toHaveBeenCalled();
    });

    it("runs the actions on a later pass, once the sentiment is known and matches", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const run = world.emit(WF, comment(1), { sentiment: null });
      await world.pass();

      // Thirty seconds later: too early, the run is not offered.
      world.advance(30_000);
      expect((await world.pass()).claimed).toBe(0);
      expect(run.status).toBe("queued");

      // The classifier has written the sentiment in the meantime.
      world.emit(WF, comment(1), { sentiment: "negative" });
      world.advance(30_000);
      const stats = await world.pass();

      expect(run.status).toBe("succeeded");
      expect(run.claims).toBe(2);
      expect(stats).toMatchObject({ claimed: 1, succeeded: 1, deferred: 0 });
      expect(world.deps.notify).toHaveBeenCalledTimes(1);
    });

    it("is skipped normally on a later pass when the sentiment turns out not to match", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const run = world.emit(WF, comment(1), { sentiment: null });
      await world.pass();

      world.emit(WF, comment(1), { sentiment: "positive" });
      world.advance(60_000);
      await world.pass();

      expect(run.status).toBe("skipped");
      expect(run.errorMessage).toBe("Conditions not met: The sentiment is positive, which is not in the list.");
    });

    it("keeps waiting pass after pass, and gives up 15 minutes after the event with the reason", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const run = world.emit(WF, comment(1), { sentiment: null });

      let deferred = 0;
      for (let minute = 0; minute < 15; minute += 1) {
        const stats = await world.pass();
        deferred += stats.deferred;
        expect(run.status).toBe("queued");
        world.advance(60_000);
      }
      expect(deferred).toBe(15);

      // 15 minutes after the event: decided with what is known.
      const stats = await world.pass();

      expect(run.status).toBe("skipped");
      expect(run.errorMessage).toBe("Conditions not met: The sentiment of this comment is not known yet.");
      expect(stats).toMatchObject({ claimed: 1, skipped: 1, deferred: 0 });
      expect(world.deps.notify).not.toHaveBeenCalled();
    });

    it("never waits past the 15 minutes: the last wait ends at the deadline", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const run = world.emit(WF, comment(1), { sentiment: null });
      world.advance(14 * 60_000 + 40_000);

      await world.pass();

      expect(run.status).toBe("queued");
      expect(run.availableAt?.toISOString()).toBe("2026-11-30T12:15:00.000Z");
    });

    it("does not wait when the workflow has no sentiment condition", async () => {
      const world = createWorld();
      world.addWorkflow(WF, { ...notifyAndAssign, conditions: [] });
      const run = world.emit(WF, comment(1), { sentiment: null });

      const stats = await world.pass();

      expect(run.status).toBe("succeeded");
      expect(stats.deferred).toBe(0);
    });

    it("does not count a waiting run towards the hourly cap", async () => {
      const world = createWorld();
      world.addWorkflow(WF, notifyAndAssign);
      const waiting = world.emit(WF, comment(1), { sentiment: null });
      await world.pass({ maxRunsPerWorkflowPerHour: 1 });
      expect(waiting.status).toBe("queued");

      const other = world.emit(WF, comment(2), { sentiment: "negative" });
      await world.pass({ maxRunsPerWorkflowPerHour: 1 });

      expect(other.status).toBe("succeeded");
    });
  });

  it("asks whether the author is new only when a condition needs it", async () => {
    const world = createWorld();
    const isAuthorNew = vi.spyOn(world.store, "isAuthorNew");
    world.addWorkflow(WF, notifyAndAssign);
    world.emit(WF, comment(1), { sentiment: "negative" });
    await world.pass();
    expect(isAuthorNew).not.toHaveBeenCalled();

    const other = uuid(2, "22222222");
    world.addWorkflow(other, { ...notifyAndAssign, conditions: [{ type: "author_is_new", value: true }] });
    const run = world.emit(other, comment(2), { authorIsNew: true });
    await world.pass();
    expect(run.status).toBe("succeeded");
  });

  it("evaluates the time of day in the workspace timezone", async () => {
    const world = createWorld("2026-11-30T23:30:00.000Z"); // 18:30 in New York
    world.addWorkflow(WF, { trigger: { type: "comment_received" }, conditions: [{ type: "time_of_day", from: "09:00", to: "19:00" }], actions: [{ type: "archive" }] }, { timezone: "America/New_York" });
    const run = world.emit(WF, comment(1));
    await world.pass();
    expect(run.status).toBe("succeeded");
  });
});

describe("loop protection and missing data", () => {
  it("never acts on the workspace's own comment, even if a run was enqueued for it", async () => {
    const world = createWorld();
    world.addWorkflow(WF, templateReply, { autoSendEnabled: true, autoSendDailyCap: 10 });
    const run = world.emit(WF, comment(1), { inbound: false });

    await world.pass();

    expect(run.status).toBe("skipped");
    expect(run.errorMessage).toContain("own account");
    expect(world.deps.sendCommentReply).not.toHaveBeenCalled();
    expect(world.deps.createSuggestion).not.toHaveBeenCalled();
  });

  it("skips a run whose comment is gone", async () => {
    const world = createWorld();
    world.addWorkflow(WF, templateReply);
    const gone = world.emit(WF, comment(1), { missing: true });
    await world.pass();
    expect(gone).toMatchObject({ status: "skipped", errorMessage: "The comment no longer exists." });
    expect(world.deps.createSuggestion).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted", null, "The workflow no longer exists."],
    ["paused", "paused", "Not run: the workflow was paused or stopped before this run started."],
  ])("skips a run whose workflow was %s after the claim", async (_label, status, reason) => {
    const world = createWorld();
    world.addWorkflow(WF, templateReply);
    const run = world.emit(WF, comment(1));
    const getWorkflow = world.store.getWorkflow.bind(world.store);
    vi.spyOn(world.store, "getWorkflow").mockImplementation(async (workspaceId, workflowId) => {
      const workflow = await getWorkflow(workspaceId, workflowId);
      return workflow && status ? { ...workflow, status } : null;
    });

    await world.pass();

    expect(run).toMatchObject({ status: "skipped", errorMessage: reason });
    expect(world.deps.createSuggestion).not.toHaveBeenCalled();
  });

  it("fails a run whose saved workflow is not valid, without running anything", async () => {
    const world = createWorld();
    world.addWorkflow(WF, null);
    const run = world.emit(WF, comment(1));
    await world.pass();
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("not valid");
  });

  it("fails a run whose stored event cannot be read or belongs to another workspace", async () => {
    const world = createWorld();
    world.addWorkflow(WF, templateReply);
    const broken = world.emit(WF, comment(1));
    broken.triggerEvent = { type: "comment_received" };
    const foreign = world.emit(WF, comment(2));
    foreign.triggerEvent = { ...(foreign.triggerEvent as object), workspaceId: "bbbbbbbb-0000-4000-8000-000000000001" };

    await world.pass();

    expect(broken.status).toBe("failed");
    expect(foreign.status).toBe("failed");
    expect(world.deps.createSuggestion).not.toHaveBeenCalled();
  });
});

describe("approval", () => {
  it("an AI draft parks the run in waiting_approval with a pending suggestion, and sends nothing", async () => {
    const world = createWorld();
    world.addWorkflow(WF, aiReply);
    const run = world.emit(WF, comment(1));

    const stats = await world.pass();

    expect(run.status).toBe("waiting_approval");
    expect(world.suggestions).toEqual([expect.objectContaining({ status: "pending_approval", runId: run.id, text: "Sorry about that!" })]);
    expect(world.steps(run)[1]).toMatchObject({ status: "waiting_approval", suggestionId: world.suggestions[0]?.id });
    expect(world.deps.sendCommentReply).not.toHaveBeenCalled();
    expect(stats.waitingApproval).toBe(1);
  });

  it("keeps waiting while the suggestion is pending or approved-but-not-sent", async () => {
    const world = createWorld();
    world.addWorkflow(WF, aiReply);
    const run = world.emit(WF, comment(1));
    await world.pass();

    expect((await world.pass()).approvalsResolved).toBe(0);
    const suggestion = world.suggestions[0];
    if (suggestion) suggestion.status = "approved";
    expect((await world.pass()).approvalsResolved).toBe(0);
    expect(run.status).toBe("waiting_approval");
  });

  it.each([
    ["sent", "succeeded", "succeeded", "Approved by a reviewer and sent."],
    ["rejected", "succeeded", "skipped", "Rejected by a reviewer. Nothing was sent."],
    ["expired", "succeeded", "skipped", "Not approved before the platform's reply window closed. Nothing was sent."],
    ["failed", "failed", "failed", "Approved, but the platform did not accept it. Nothing was sent."],
  ])("finishes the run when its suggestion is %s", async (suggestionStatus, runStatus, stepStatus, message) => {
    const world = createWorld();
    world.addWorkflow(WF, aiReply);
    const run = world.emit(WF, comment(1));
    await world.pass();
    const suggestion = world.suggestions[0];
    if (suggestion) suggestion.status = suggestionStatus;

    const stats = await world.pass();

    expect(stats.approvalsResolved).toBe(1);
    expect(run.status).toBe(runStatus);
    expect(world.steps(run)[1]).toMatchObject({ status: stepStatus, message });
    // The engine itself never sends an approved reply: that is the review flow's job.
    expect(world.deps.sendCommentReply).not.toHaveBeenCalled();
  });

  it("finishes a waiting run whose suggestion was removed", async () => {
    const world = createWorld();
    world.addWorkflow(WF, aiReply);
    const run = world.emit(WF, comment(1));
    await world.pass();
    world.suggestions.length = 0;

    await world.pass();

    expect(run.status).toBe("succeeded");
    expect(world.steps(run)[1]?.status).toBe("skipped");
  });

  it("continues with the later steps while a reply waits", async () => {
    const world = createWorld();
    world.addWorkflow(WF, { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "send_template_reply", text: "Thanks!" }, { type: "assign_to_member", userId: USER }] });
    const run = world.emit(WF, comment(1));
    await world.pass();
    expect(run.status).toBe("waiting_approval");
    expect(world.deps.assign).toHaveBeenCalledTimes(1);
  });
});

describe("auto-send opt-in", () => {
  it("without the opt-in a template reply waits for approval", async () => {
    const world = createWorld();
    world.addWorkflow(WF, templateReply);
    const run = world.emit(WF, comment(1));
    await world.pass();
    expect(run.status).toBe("waiting_approval");
    expect(world.deps.sendCommentReply).not.toHaveBeenCalled();
  });

  it("with the opt-in it sends inside the cap and falls back to approval at the cap", async () => {
    const world = createWorld();
    let reserved = 0;
    world.deps.reserveAutoSend.mockImplementation(async (_workflowId: string, cap: number) => ++reserved <= cap);
    world.addWorkflow(WF, templateReply, { autoSendEnabled: true, autoSendDailyCap: 2 });
    const runs = [1, 2, 3].map((n) => world.emit(WF, comment(n)));

    await world.pass();

    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "waiting_approval"]);
    expect(world.deps.sendCommentReply).toHaveBeenCalledTimes(2);
    expect(world.steps(runs[0] as MemoryRunLike)[1]).toMatchObject({ autoSent: true });
    expect(world.suggestions).toHaveLength(1);
  });

  it("with the opt-in it refuses a message outside the reply window", async () => {
    const world = createWorld();
    const definition: WorkflowDefinitionInput = { trigger: { type: "message_received" }, conditions: [], actions: [{ type: "send_message", text: "Hi!" }] };
    world.addWorkflow(WF, definition, { autoSendEnabled: true, autoSendDailyCap: 5 });
    const inside = world.emit(WF, comment(1), { lastInboundAt: new Date(world.now().getTime() - 3_600_000).toISOString() }, "message_received");
    const outside = world.emit(WF, comment(2), { lastInboundAt: new Date(world.now().getTime() - 25 * 3_600_000).toISOString() }, "message_received");

    await world.pass();

    expect(inside.status).toBe("succeeded");
    expect(world.deps.sendMessage).toHaveBeenCalledTimes(1);
    expect(outside.status).toBe("succeeded");
    expect(world.steps(outside)[1]).toMatchObject({ status: "skipped" });
    expect(world.steps(outside)[1]?.message).toContain("reply window");
  });
});

type MemoryRunLike = Parameters<ReturnType<typeof createWorld>["steps"]>[0];

describe("failures", () => {
  const failing: WorkflowDefinitionInput = {
    trigger: { type: "comment_received" },
    conditions: [],
    actions: [{ type: "archive" }, { type: "assign_to_member", userId: USER }],
  };

  it("stops at the failed step, marks the rest as not run, and keeps processing the batch", async () => {
    const world = createWorld();
    world.addWorkflow(WF, failing);
    const other = uuid(2, "22222222");
    world.addWorkflow(other, notifyAndAssign);
    world.deps.archive.mockRejectedValueOnce(new Error("boom"));
    const bad = world.emit(WF, comment(1));
    const good = world.emit(other, comment(2), { sentiment: "negative" });

    const stats = await world.pass();

    expect(bad.status).toBe("failed");
    expect(world.steps(bad).map((step) => step.status)).toEqual(["succeeded", "failed", "skipped"]);
    expect(good.status).toBe("succeeded");
    expect(stats).toMatchObject({ failed: 1, succeeded: 1 });
  });

  it("a store error in one run does not stop the others", async () => {
    const world = createWorld();
    world.addWorkflow(WF, notifyAndAssign);
    const first = world.emit(WF, comment(1), { sentiment: "negative" });
    const second = world.emit(WF, comment(2), { sentiment: "negative" });
    const loadEvent = world.store.loadEvent.bind(world.store);
    vi.spyOn(world.store, "loadEvent").mockImplementationOnce(async () => { throw new Error("db down"); }).mockImplementation(loadEvent);

    const stats = await world.pass();

    expect([first.status, second.status].sort()).toEqual(["failed", "succeeded"]);
    expect(stats.claimed).toBe(2);
    expect(world.errors.some((entry) => entry.message === "Automation run failed unexpectedly")).toBe(true);
  });

  it("five failures in a row move the workflow to error and notify owners and admins once", async () => {
    const world = createWorld();
    const workflow = world.addWorkflow(WF, failing);
    world.deps.archive.mockRejectedValue(new Error("boom"));
    for (let n = 1; n <= 7; n += 1) world.emit(WF, comment(n));

    const stats = await world.pass({ claimBatchSize: 10 });

    expect(workflow.status).toBe("error");
    expect(workflow.consecutiveFailures).toBe(5);
    // The two runs claimed in the same batch after the fifth failure are not executed.
    expect(world.runs.map((run) => run.status)).toEqual(["failed", "failed", "failed", "failed", "failed", "skipped", "skipped"]);
    expect(world.deps.archive).toHaveBeenCalledTimes(5);
    expect(world.pauses).toEqual([WF]);
    const paused = world.deps.notify.mock.calls.filter(([, payload]) => payload.type === "automation.paused");
    expect(paused).toHaveLength(1);
    expect(paused[0]?.[0]).toEqual([USER, ADMIN]);
    expect(paused[0]?.[1]).toMatchObject({
      workspaceId: WORKSPACE,
      severity: "error",
      entityId: WF,
      actionUrl: `/w/acme/automations/${WF}`,
      // A second worker closing a failing run at the same moment would use the same key.
      dedupeKey: `automation.paused:${WF}:2026-11-30`,
    });
    expect(world.deps.listRecipients).toHaveBeenCalledWith(WORKSPACE, "admins");
    expect(stats).toMatchObject({ failed: 5, skipped: 2, workflowsPaused: 1 });

    // Nothing more is claimed for a workflow in error, and nobody is notified again.
    world.emit(WF, comment(8));
    expect((await world.pass()).claimed).toBe(0);
    expect(world.deps.notify.mock.calls.filter(([, payload]) => payload.type === "automation.paused")).toHaveLength(1);
  });

  it("does not claim runs of a workflow in error", async () => {
    const world = createWorld();
    world.addWorkflow(WF, failing, { status: "error" });
    const run = world.emit(WF, comment(1));
    const stats = await world.pass();
    expect(stats.claimed).toBe(0);
    expect(run.status).toBe("queued");
  });

  it("a success resets the failure streak", async () => {
    const world = createWorld();
    const workflow = world.addWorkflow(WF, failing);
    world.deps.archive.mockRejectedValueOnce(new Error("boom")).mockRejectedValueOnce(new Error("boom"));
    for (let n = 1; n <= 3; n += 1) world.emit(WF, comment(n));
    await world.pass();
    expect(workflow.consecutiveFailures).toBe(0);
    expect(workflow.status).toBe("active");
  });

  it("closes a run that was interrupted while running, without repeating it", async () => {
    const world = createWorld();
    world.addWorkflow(WF, notifyAndAssign);
    const run = world.emit(WF, comment(1), { sentiment: "negative" });
    await world.store.claimRuns(1, "crashed-worker");
    world.advance(16 * 60_000);

    const stats = await world.pass();

    expect(stats.interrupted).toBe(1);
    expect(run.status).toBe("failed");
    expect(run.errorMessage).toContain("interrupted");
    expect(world.deps.notify).not.toHaveBeenCalled();
    expect(run.claims).toBe(1);
  });
});

describe("caps", () => {
  it("skips runs beyond the hourly limit of a workflow and resumes after the hour", async () => {
    const world = createWorld();
    world.addWorkflow(WF, { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "archive" }] });
    const runs = [1, 2, 3, 4].map((n) => world.emit(WF, comment(n)));

    await world.pass({ maxRunsPerWorkflowPerHour: 2, claimBatchSize: 1 });

    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "skipped", "skipped"]);
    expect(runs[2]?.errorMessage).toContain("2 times in the last hour");
    expect(world.deps.archive).toHaveBeenCalledTimes(2);

    world.advance(61 * 60_000);
    const later = world.emit(WF, comment(5));
    await world.pass({ maxRunsPerWorkflowPerHour: 2, claimBatchSize: 1 });
    expect(later.status).toBe("succeeded");
  });

  it("skips runs beyond the daily limit of the workspace, across workflows", async () => {
    const world = createWorld();
    const second = uuid(2, "22222222");
    const archive: WorkflowDefinitionInput = { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "archive" }] };
    world.addWorkflow(WF, archive);
    world.addWorkflow(second, archive);
    const runs = [world.emit(WF, comment(1)), world.emit(second, comment(2)), world.emit(WF, comment(3))];

    await world.pass({ maxRunsPerWorkspacePerDay: 2, claimBatchSize: 1 });

    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "skipped"]);
    expect(runs[2]?.errorMessage).toContain("last 24 hours");
  });
});

describe("the pass", () => {
  it("processes each run once, however many passes run", async () => {
    const world = createWorld();
    world.addWorkflow(WF, notifyAndAssign);
    const run = world.emit(WF, comment(1), { sentiment: "negative" });
    world.emit(WF, comment(1), { sentiment: "negative" });

    await Promise.all([world.pass(), world.pass()]);
    await world.pass();

    expect(world.runs).toHaveLength(1);
    expect(run.claims).toBe(1);
    expect(world.deps.assign).toHaveBeenCalledTimes(1);
  });

  it("stops claiming when the time budget is used and leaves the rest queued, never running", async () => {
    const world = createWorld();
    world.addWorkflow(WF, { trigger: { type: "comment_received" }, conditions: [], actions: [{ type: "archive" }] });
    const runs = [1, 2, 3, 4, 5].map((n) => world.emit(WF, comment(n)));

    const stats = await world.pass({ timeBudgetMs: 100, claimBatchSize: 2 }, 60);

    expect(stats).toMatchObject({ claimed: 4, stoppedForTime: true });
    expect(runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "succeeded", "succeeded", "queued"]);
    expect(runs.some((run) => run.status === "running")).toBe(false);

    expect((await world.pass()).claimed).toBe(1);
  });

  it("enqueues a due schedule slot once and runs it", async () => {
    const world = createWorld("2026-12-01T09:02:00.000Z");
    world.addWorkflow(WF, { trigger: { type: "schedule", frequency: "daily", time: "09:00" }, conditions: [], actions: [{ type: "create_draft_post", content: "Daily post" }] });

    const first = await world.pass();
    world.advance(60_000);
    const second = await world.pass();

    expect(first).toMatchObject({ scheduled: 1, claimed: 1, succeeded: 1 });
    expect(second).toMatchObject({ scheduled: 0, claimed: 0 });
    expect(world.runs).toHaveLength(1);
    expect(world.runs[0]?.dedupeKey).toBe("schedule:2026-12-01T09:00");
    expect(world.deps.createDraftPost).toHaveBeenCalledTimes(1);

    world.advance(24 * 3_600_000);
    expect((await world.pass()).scheduled).toBe(1);
  });

  it("does not enqueue a schedule outside its slot or for a paused workflow", async () => {
    const world = createWorld("2026-12-01T12:00:00.000Z");
    world.addWorkflow(WF, { trigger: { type: "schedule", frequency: "daily", time: "09:00" }, conditions: [], actions: [{ type: "create_draft_post", content: "x" }] });
    world.addWorkflow(uuid(2, "22222222"), { trigger: { type: "schedule", frequency: "daily", time: "12:00" }, conditions: [], actions: [{ type: "create_draft_post", content: "x" }] }, { status: "paused" });
    expect((await world.pass()).scheduled).toBe(0);
  });
});

describe("helpers", () => {
  it("reads only well-formed stored events", () => {
    expect(readStoredEvent(null)).toBeNull();
    expect(readStoredEvent({ type: "comment_received", workspaceId: WORKSPACE, entityId: comment(1), occurredAt: "nope" })).toBeNull();
    expect(readStoredEvent({ type: "http", workspaceId: WORKSPACE, entityId: comment(1), occurredAt: "2026-11-30T12:00:00Z" })).toBeNull();
    expect(readStoredEvent({ type: "comment_received", workspaceId: WORKSPACE, entityId: comment(1), occurredAt: "2026-11-30T12:00:00Z" })).toMatchObject({
      type: "comment_received",
      socialAccountId: null,
      payload: {},
    });
  });

  it("reads the stored payload, so the error code of a failed post is available", () => {
    const base = { type: "post_failed", workspaceId: WORKSPACE, entityId: comment(1), occurredAt: "2026-11-30T12:00:00Z", origin: "publisher" };

    expect(readStoredEvent({ ...base, payload: { errorCode: "rate_limit" } })?.payload).toEqual({ errorCode: "rate_limit" });
    // Stored JSON is not trusted: only short keys with plain values are kept.
    expect(
      readStoredEvent({
        ...base,
        payload: { errorCode: "auth", attempts: 3, final: true, note: null, nested: { a: 1 }, list: [1], ["k".repeat(61)]: "x", long: "y".repeat(400) },
      })?.payload,
    ).toEqual({ errorCode: "auth", attempts: 3, final: true, note: null, long: "y".repeat(300) });
    expect(readStoredEvent({ ...base, payload: "errorCode=auth" })?.payload).toEqual({});
    expect(readStoredEvent({ ...base, payload: ["auth"] })?.payload).toEqual({});
  });

  it("leaves a finished step alone", () => {
    const step: StepResult = { kind: "action", index: 0, type: "archive", status: "succeeded", message: "Archived the comment.", at: "2026-11-30T12:00:00.000Z" };
    expect(resolveWaitingStep(step, { id: "x", status: "rejected" }, "later")).toBe(step);
  });
});
