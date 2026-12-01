import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseSteps } from "@/features/automations/types";
import { runAutomations, type AutomationWorkerDeps } from "@/features/automations/worker";
import { createFakeProvider } from "@/lib/ai/providers/fake";
import { enqueueAutomationEvent } from "@/lib/automations/events";
import type { AutomationEvent } from "@/lib/automations/types";
import type { AdminSupabaseClient } from "@/lib/supabase/admin";
import type { Database, Json } from "@/types/database.types";

/**
 * The automation engine against the local Supabase stack: event → run → approval queue →
 * decision → finished run, dedupe, loop protection and two workers at the same time.
 *
 * No platform and no AI provider is called: the workflows here never send (no opt-in), and
 * the AI draft uses the fake provider. Everything is created in the seeded workspace
 * `globex` with ids of this test and removed afterwards. The secret key of the local stack
 * is used, as the worker itself does.
 */

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const seed = String(randomInt(100_000, 999_999));

type Db = SupabaseClient<Database>;

let admin: Db;
let accountId: string;
let draftWorkflowId: string;
let archiveWorkflowId: string;
let creditsBefore = 0;
const startedAt = new Date().toISOString();

function localEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local Supabase environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return { url, secretKey };
}

function jobContext() {
  const started = Date.now();
  return { runId: crypto.randomUUID(), elapsedMs: () => Date.now() - started };
}

function deps(): AutomationWorkerDeps {
  return {
    admin: admin as unknown as AdminSupabaseClient,
    aiProvider: createFakeProvider(),
    // A platform call in this test is a bug: fail loudly instead of reaching anything.
    getAdapter: () => {
      throw new Error("No adapter may be used in this test.");
    },
    getAdapterContext: async () => {
      throw new Error("No token may be read in this test.");
    },
  };
}

async function must<T>(label: string, result: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<NonNullable<T>> {
  const { data, error } = await result;
  if (error || data === null || data === undefined) throw new Error(`${label}: ${error?.message ?? "no row"}`);
  return data;
}

async function insertComment(tag: string, direction: "inbound" | "outbound" = "inbound"): Promise<string> {
  const row = await must(
    "comment",
    admin
      .from("comments")
      .insert({
        workspace_id: GLOBEX_ID,
        social_account_id: accountId,
        platform: "instagram",
        external_comment_id: `auto-${seed}-${tag}`,
        external_post_id: `auto-post-${seed}`,
        direction,
        author_external_id: `auto-author-${seed}`,
        author_name: "Integration Person",
        body: `Where is my order ${tag}?`,
        platform_created_at: new Date().toISOString(),
      })
      .select("id")
      .single(),
  );
  return row.id;
}

async function insertWorkflow(name: string, actions: Json): Promise<string> {
  const row = await must(
    "workflow",
    admin
      .from("automation_workflows")
      .insert({
        workspace_id: GLOBEX_ID,
        name: `${name} ${seed}`,
        status: "active",
        trigger_type: "comment_received",
        trigger_config: {},
        // Only the comments of this test's account can run these workflows.
        conditions: [{ type: "account", accountIds: [accountId] }],
        actions: actions as NonNullable<Json>,
        requires_approval: true,
      })
      .select("id")
      .single(),
  );
  return row.id;
}

function commentEvent(commentId: string, origin: AutomationEvent["origin"] = "contact"): AutomationEvent {
  return { type: "comment_received", workspaceId: GLOBEX_ID, socialAccountId: accountId, entityId: commentId, occurredAt: new Date(), origin };
}

async function runsOf(workflowId: string) {
  const { data, error } = await admin
    .from("automation_runs")
    .select("id, status, dedupe_key, steps, error_message, locked_by, finished_at")
    .eq("workflow_id", workflowId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return data;
}

async function creditsUsed(): Promise<number> {
  const period = `${new Date().toISOString().slice(0, 7)}-01`;
  const { data, error } = await admin
    .from("usage_counters")
    .select("value")
    .eq("workspace_id", GLOBEX_ID)
    .eq("metric", "ai_credits")
    .eq("period_start", period)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.value ?? 0;
}

const enqueueDeps = () => ({ admin: admin as unknown as AdminSupabaseClient });

beforeAll(async () => {
  const { url, secretKey } = localEnv();
  admin = createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const account = await must(
    "account",
    admin
      .from("social_accounts")
      .insert({
        workspace_id: GLOBEX_ID,
        platform: "instagram",
        account_type: "business",
        external_account_id: `1784${seed}0000009`,
        display_name: `Integration automations ${seed}`,
        status: "active",
      })
      .select("id")
      .single(),
  );
  accountId = account.id;
  creditsBefore = await creditsUsed();

  draftWorkflowId = await insertWorkflow("Integration AI draft", [{ type: "draft_ai_reply", tone: "friendly" }]);
  archiveWorkflowId = await insertWorkflow("Integration archive", [{ type: "archive" }]);
});

afterAll(async () => {
  if (!admin) return;
  // Workflows first (their runs go with them), then the account (comments and suggestions go with it).
  await admin.from("automation_workflows").delete().eq("workspace_id", GLOBEX_ID).like("name", `% ${seed}`);
  if (accountId) await admin.from("social_accounts").delete().eq("workspace_id", GLOBEX_ID).eq("id", accountId);
  await admin.from("ai_generations").delete().eq("workspace_id", GLOBEX_ID).is("user_id", null).eq("kind", "reply").gte("created_at", startedAt);
  const spent = (await creditsUsed()) - creditsBefore;
  if (spent > 0) await admin.rpc("increment_usage", { p_workspace_id: GLOBEX_ID, p_metric: "ai_credits", p_amount: -spent });
});

describe("event → run → approval queue → decision", () => {
  let commentId: string;
  let runId: string;

  it("the same event delivered twice produces one run per workflow", async () => {
    commentId = await insertComment("approval");
    // Pause the archive workflow for this part, so only the AI draft workflow matches.
    await admin.from("automation_workflows").update({ status: "paused" }).eq("id", archiveWorkflowId);

    const first = await enqueueAutomationEvent(commentEvent(commentId), enqueueDeps());
    const second = await enqueueAutomationEvent(commentEvent(commentId), enqueueDeps());

    expect(first).toMatchObject({ enqueued: 1, ignored: null });
    expect(second).toMatchObject({ enqueued: 0, matched: 1, ignored: null });
    const runs = await runsOf(draftWorkflowId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "queued", dedupe_key: `comment_received:${commentId}` });
    runId = runs[0]?.id ?? "";
  });

  it("an event from the workspace's own activity or from an automation creates no run", async () => {
    const own = await insertComment("own", "outbound");
    expect(await enqueueAutomationEvent(commentEvent(own, "own"), enqueueDeps())).toMatchObject({ enqueued: 0, ignored: "own_activity" });
    expect(await enqueueAutomationEvent(commentEvent(own, "automation"), enqueueDeps())).toMatchObject({ enqueued: 0, ignored: "own_activity" });
    expect(await runsOf(draftWorkflowId)).toHaveLength(1);
  });

  it("the AI draft becomes a pending suggestion and the run waits for approval; nothing is sent", async () => {
    await runAutomations(jobContext(), deps());

    const runs = await runsOf(draftWorkflowId);
    expect(runs[0]).toMatchObject({ id: runId, status: "waiting_approval", finished_at: null });

    const { data: suggestions } = await admin
      .from("ai_reply_suggestions")
      .select("id, status, target_type, comment_id, automation_run_id, ai_generation_id, suggested_text, sent_at")
      .eq("automation_run_id", runId);
    expect(suggestions).toHaveLength(1);
    expect(suggestions?.[0]).toMatchObject({ status: "pending_approval", target_type: "comment", comment_id: commentId, sent_at: null });
    expect(suggestions?.[0]?.ai_generation_id).not.toBeNull();
    expect(suggestions?.[0]?.suggested_text.length).toBeGreaterThan(0);

    const steps = parseSteps(runs[0]?.steps);
    expect(steps.map((step) => [step.type, step.status])).toEqual([
      ["conditions", "succeeded"],
      ["draft_ai_reply", "waiting_approval"],
    ]);
    expect(steps[1]?.suggestionId).toBe(suggestions?.[0]?.id);

    // The draft cost one AI credit, like a manual one, and the comment was not answered.
    expect(await creditsUsed()).toBe(creditsBefore + 1);
    const { data: comment } = await admin.from("comments").select("status").eq("id", commentId).single();
    expect(comment?.status).toBe("new");
  });

  it("another pass leaves the run waiting while the suggestion is pending", async () => {
    await runAutomations(jobContext(), deps());
    expect((await runsOf(draftWorkflowId))[0]?.status).toBe("waiting_approval");
  });

  it("once a reviewer rejects the suggestion, the next pass finishes the run", async () => {
    const { error } = await admin.from("ai_reply_suggestions").update({ status: "rejected" }).eq("automation_run_id", runId);
    expect(error).toBeNull();

    const stats = await runAutomations(jobContext(), deps());

    expect(Number(stats.approvalsResolved)).toBeGreaterThanOrEqual(1);
    const run = (await runsOf(draftWorkflowId))[0];
    expect(run?.status).toBe("succeeded");
    expect(run?.finished_at).not.toBeNull();
    expect(parseSteps(run?.steps)[1]).toMatchObject({ status: "skipped", message: "Rejected by a reviewer. Nothing was sent." });

    const { data: workflow } = await admin.from("automation_workflows").select("status, last_run_at, consecutive_failures").eq("id", draftWorkflowId).single();
    expect(workflow).toMatchObject({ status: "active", consecutive_failures: 0 });
    expect(workflow?.last_run_at).not.toBeNull();
  });
});

describe("an older draft for the same comment", () => {
  it("is closed as expired when an automation stores a newer one, like a manual draft", async () => {
    // The archive workflow is still paused here: only the AI draft workflow matches.
    const commentId = await insertComment("supersede");
    const older = await must(
      "older suggestion",
      admin
        .from("ai_reply_suggestions")
        .insert({ workspace_id: GLOBEX_ID, target_type: "comment", comment_id: commentId, suggested_text: "An older draft", status: "pending_approval" })
        .select("id")
        .single(),
    );

    expect((await enqueueAutomationEvent(commentEvent(commentId), enqueueDeps())).enqueued).toBe(1);
    await runAutomations(jobContext(), deps());

    const { data: suggestions } = await admin
      .from("ai_reply_suggestions")
      .select("id, status, automation_run_id")
      .eq("workspace_id", GLOBEX_ID)
      .eq("comment_id", commentId)
      .order("created_at");
    expect(suggestions).toHaveLength(2);
    expect(suggestions?.find((item) => item.id === older.id)?.status).toBe("expired");
    const newer = suggestions?.find((item) => item.id !== older.id);
    expect(newer).toMatchObject({ status: "pending_approval" });
    expect(newer?.automation_run_id).not.toBeNull();

    // Leave nothing waiting for the next tests.
    await admin.from("ai_reply_suggestions").update({ status: "rejected" }).eq("id", newer?.id ?? "");
    await runAutomations(jobContext(), deps());
  });
});

describe("a workflow that asks for the sentiment of a comment", () => {
  let workflowId: string;
  let commentId: string;

  async function theRun() {
    const { data, error } = await admin
      .from("automation_runs")
      .select("id, status, available_at, started_at, locked_by, error_message, steps")
      .eq("workflow_id", workflowId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  it("waits in the queue while the comment is not classified, instead of being skipped", async () => {
    await admin.from("automation_workflows").update({ status: "paused" }).eq("id", draftWorkflowId);
    const row = await must(
      "sentiment workflow",
      admin
        .from("automation_workflows")
        .insert({
          workspace_id: GLOBEX_ID,
          name: `Integration sentiment ${seed}`,
          status: "active",
          trigger_type: "comment_received",
          trigger_config: {},
          conditions: [
            { type: "account", accountIds: [accountId] },
            { type: "sentiment", sentiments: ["negative"] },
          ],
          actions: [{ type: "archive" }],
          requires_approval: true,
        })
        .select("id")
        .single(),
    );
    workflowId = row.id;
    commentId = await insertComment("sentiment");
    expect((await enqueueAutomationEvent(commentEvent(commentId), enqueueDeps())).enqueued).toBe(1);

    const before = Date.now();
    const stats = await runAutomations(jobContext(), deps());

    expect(Number(stats.deferred)).toBe(1);
    expect(Number(stats.skipped)).toBe(0);
    const run = await theRun();
    expect(run).toMatchObject({ status: "queued", started_at: null, locked_by: null, error_message: null });
    // Offered again about a minute later, by the database's own claim.
    const availableAt = Date.parse(run.available_at ?? "");
    expect(availableAt).toBeGreaterThan(before + 30_000);
    expect(availableAt).toBeLessThan(Date.now() + 90_000);
  });

  it("is not claimed again before its time, also not by a second pass right away", async () => {
    const stats = await runAutomations(jobContext(), deps());
    expect(Number(stats.claimed)).toBe(0);
    expect((await theRun()).status).toBe("queued");
  });

  it("runs once the sentiment is known and its time has come", async () => {
    await admin.from("comments").update({ sentiment: "negative" }).eq("workspace_id", GLOBEX_ID).eq("id", commentId);
    // The minute has passed.
    await admin.from("automation_runs").update({ available_at: new Date(Date.now() - 1000).toISOString() }).eq("workflow_id", workflowId);

    const stats = await runAutomations(jobContext(), deps());

    expect(Number(stats.succeeded)).toBe(1);
    const run = await theRun();
    expect(run.status).toBe("succeeded");
    expect(parseSteps(run.steps).map((step) => [step.type, step.status])).toEqual([
      ["conditions", "succeeded"],
      ["archive", "succeeded"],
    ]);
    const { data: comment } = await admin.from("comments").select("status").eq("id", commentId).single();
    expect(comment?.status).toBe("archived");
    await admin.from("automation_workflows").update({ status: "paused" }).eq("id", workflowId);
  });
});

describe("two workers at the same time", () => {
  it("process every run exactly once", async () => {
    await admin.from("automation_workflows").update({ status: "paused" }).eq("id", draftWorkflowId);
    await admin.from("automation_workflows").update({ status: "active" }).eq("id", archiveWorkflowId);

    const commentIds: string[] = [];
    for (let index = 0; index < 8; index += 1) commentIds.push(await insertComment(`race-${index}`));
    for (const id of commentIds) {
      expect((await enqueueAutomationEvent(commentEvent(id), enqueueDeps())).enqueued).toBe(1);
    }

    const [a, b] = await Promise.all([runAutomations(jobContext(), deps()), runAutomations(jobContext(), deps())]);

    const runs = await runsOf(archiveWorkflowId);
    expect(runs).toHaveLength(8);
    expect(runs.every((run) => run.status === "succeeded")).toBe(true);
    // Each run was claimed by one worker only, and no worker failed to close a run.
    expect(Number(a.claimed) + Number(b.claimed)).toBe(8);
    expect(Number(a.succeeded) + Number(b.succeeded)).toBe(8);
    expect(Number(a.failed) + Number(b.failed)).toBe(0);
    for (const run of runs) {
      expect(parseSteps(run.steps).map((step) => step.type)).toEqual(["conditions", "archive"]);
    }

    const { data: comments } = await admin.from("comments").select("status").in("id", commentIds);
    expect(comments?.every((comment) => comment.status === "archived")).toBe(true);

    // A third pass finds nothing left.
    const again = await runAutomations(jobContext(), deps());
    expect(await runsOf(archiveWorkflowId)).toHaveLength(8);
    expect(Number(again.failed)).toBe(0);
  });
});
