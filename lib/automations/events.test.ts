// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createAdminClient: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import { automationDedupeKey, enqueueAutomationEvent, originTriggersWorkflows } from "./events";
import type { AutomationEvent } from "./types";

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const ACCOUNT = "aaaaaaaa-0000-4000-8000-0000000000a1";
const COMMENT = "cccccccc-0000-4000-8000-000000000001";

type Workflow = { id: string; workspace_id: string; status: string; trigger_type: string };
type Run = { workspace_id: string; workflow_id: string; dedupe_key: string; trigger_event: unknown };

/** A tiny in-memory stand-in for the two tables, with the unique (workflow_id, dedupe_key) rule. */
function fakeAdmin(workflows: Workflow[], options: { selectError?: boolean; insertError?: boolean } = {}) {
  const runs: Run[] = [];
  const upsertOptions: unknown[] = [];
  const client = {
    from(table: string) {
      if (table === "automation_workflows") {
        const filters: Array<[string, string]> = [];
        const builder = {
          select: () => builder,
          eq: (column: string, value: string) => {
            filters.push([column, value]);
            return builder;
          },
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve(
              options.selectError
                ? { data: null, error: { code: "XX000" } }
                : {
                    data: workflows
                      .filter((workflow) => filters.every(([column, value]) => (workflow as Record<string, string>)[column] === value))
                      .map((workflow) => ({ id: workflow.id })),
                    error: null,
                  },
            ).then(resolve),
        };
        return builder;
      }
      if (table === "automation_runs") {
        return {
          upsert(rows: Run[], opts: unknown) {
            upsertOptions.push(opts);
            return {
              select: async () => {
                if (options.insertError) return { data: null, error: { code: "23503" } };
                const created = rows.filter((row) => !runs.some((run) => run.workflow_id === row.workflow_id && run.dedupe_key === row.dedupe_key));
                runs.push(...created);
                return { data: created.map((_, index) => ({ id: `run-${runs.length}-${index}` })), error: null };
              },
            };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
  return { admin: client as unknown as AdminSupabaseClient, runs, upsertOptions };
}

const event: AutomationEvent = {
  type: "comment_received",
  workspaceId: WORKSPACE,
  socialAccountId: ACCOUNT,
  entityId: COMMENT,
  occurredAt: new Date("2026-11-30T10:00:00.000Z"),
  origin: "contact",
};

const active = (id: string, overrides: Partial<Workflow> = {}): Workflow => ({
  id,
  workspace_id: WORKSPACE,
  status: "active",
  trigger_type: "comment_received",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("enqueueAutomationEvent", () => {
  it("creates one queued run per active workflow with that trigger", async () => {
    const db = fakeAdmin([active("wf-1"), active("wf-2")]);

    const result = await enqueueAutomationEvent(event, { admin: db.admin });

    expect(result).toEqual({ enqueued: 2, matched: 2, ignored: null });
    expect(db.runs.map((run) => run.workflow_id)).toEqual(["wf-1", "wf-2"]);
    expect(db.runs[0]).toMatchObject({
      workspace_id: WORKSPACE,
      dedupe_key: `comment_received:${COMMENT}`,
      trigger_event: {
        type: "comment_received",
        workspaceId: WORKSPACE,
        socialAccountId: ACCOUNT,
        entityId: COMMENT,
        occurredAt: "2026-11-30T10:00:00.000Z",
        origin: "contact",
        payload: {},
      },
    });
    expect(db.upsertOptions[0]).toEqual({ onConflict: "workflow_id,dedupe_key", ignoreDuplicates: true });
  });

  it("produces one run when the same event is delivered twice", async () => {
    const db = fakeAdmin([active("wf-1")]);

    const first = await enqueueAutomationEvent(event, { admin: db.admin });
    const second = await enqueueAutomationEvent({ ...event, occurredAt: "2026-11-30T10:00:05.000Z" }, { admin: db.admin });

    expect(first.enqueued).toBe(1);
    expect(second).toEqual({ enqueued: 0, matched: 1, ignored: null });
    expect(db.runs).toHaveLength(1);
  });

  it("ignores workflows that are not active, have another trigger or belong to another workspace", async () => {
    const db = fakeAdmin([
      active("wf-draft", { status: "draft" }),
      active("wf-paused", { status: "paused" }),
      active("wf-error", { status: "error" }),
      active("wf-message", { trigger_type: "message_received" }),
      active("wf-other", { workspace_id: "bbbbbbbb-0000-4000-8000-000000000001" }),
    ]);

    const result = await enqueueAutomationEvent(event, { admin: db.admin });

    expect(result).toEqual({ enqueued: 0, matched: 0, ignored: null });
    expect(db.runs).toHaveLength(0);
  });

  it.each([
    ["the account's own reply (or its echo)", "comment_received", "own"],
    ["a reply sent by an automation", "comment_received", "automation"],
    ["the echo of an automated message", "message_received", "automation"],
    ["a message sent by a member", "message_received", "own"],
    ["a comment event that claims to come from the publisher", "comment_received", "publisher"],
    ["a post event caused by an automation", "post_published", "automation"],
  ] as const)("loop protection: never enqueues %s, and reads nothing", async (_label, type, origin) => {
    const db = fakeAdmin([active("wf-1", { trigger_type: type })]);
    const from = vi.spyOn(db.admin, "from");

    const result = await enqueueAutomationEvent({ ...event, type, origin }, { admin: db.admin });

    expect(result).toEqual({ enqueued: 0, matched: 0, ignored: "own_activity" });
    expect(from).not.toHaveBeenCalled();
    expect(db.runs).toHaveLength(0);
  });

  it("enqueues post events from the publisher", async () => {
    const db = fakeAdmin([active("wf-1", { trigger_type: "post_failed" })]);
    const result = await enqueueAutomationEvent(
      { ...event, type: "post_failed", origin: "publisher", payload: { errorCode: "rate_limited" } },
      { admin: db.admin },
    );
    expect(result.enqueued).toBe(1);
    expect(db.runs[0]?.dedupe_key).toBe(`post_failed:${COMMENT}`);
    expect(db.runs[0]?.trigger_event).toMatchObject({ payload: { errorCode: "rate_limited" } });
  });

  it.each([
    ["a workspace id that is not a UUID", { ...event, workspaceId: "acme" }],
    ["an entity id that is not a UUID", { ...event, entityId: "1,status.eq.active" }],
    ["an unknown type", { ...event, type: "schedule" }],
    ["an invalid time", { ...event, occurredAt: "yesterday" }],
    ["an unknown origin", { ...event, origin: "webhook" }],
  ])("ignores %s without touching the database", async (_label, bad) => {
    const db = fakeAdmin([active("wf-1")]);
    const from = vi.spyOn(db.admin, "from");

    const result = await enqueueAutomationEvent(bad as unknown as AutomationEvent, { admin: db.admin });

    expect(result.ignored).toBe("invalid_event");
    expect(from).not.toHaveBeenCalled();
  });

  it("never throws into the caller", async () => {
    await expect(enqueueAutomationEvent(event, { admin: fakeAdmin([active("wf-1")], { selectError: true }).admin })).resolves.toEqual({
      enqueued: 0,
      matched: 0,
      ignored: "error",
    });
    await expect(enqueueAutomationEvent(event, { admin: fakeAdmin([active("wf-1")], { insertError: true }).admin })).resolves.toMatchObject({
      enqueued: 0,
      ignored: "error",
    });

    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("no secret key");
    });
    await expect(enqueueAutomationEvent(event)).resolves.toMatchObject({ enqueued: 0, ignored: "error" });
    await expect(enqueueAutomationEvent(null as unknown as AutomationEvent)).resolves.toMatchObject({ enqueued: 0 });
    expect(mocks.logger.error).toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("builds the dedupe key from the type and the row id", () => {
    expect(automationDedupeKey({ type: "message_received", entityId: COMMENT })).toBe(`message_received:${COMMENT}`);
  });

  it("lets only contacts and the publisher start runs", () => {
    expect(originTriggersWorkflows("comment_received", "contact")).toBe(true);
    expect(originTriggersWorkflows("message_received", "contact")).toBe(true);
    expect(originTriggersWorkflows("post_published", "publisher")).toBe(true);
    expect(originTriggersWorkflows("comment_received", "own")).toBe(false);
    expect(originTriggersWorkflows("message_received", "automation")).toBe(false);
    expect(originTriggersWorkflows("post_failed", "contact")).toBe(false);
  });
});
