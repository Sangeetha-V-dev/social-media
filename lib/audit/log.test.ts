import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  from: vi.fn(),
  createAdminClient: vi.fn(),
  headers: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/logger", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/logger")>();
  return {
    ...original,
    logger: { ...original.logger, error: mocks.logError },
  };
});

import {
  AUDIT_OMITTED,
  AUDIT_REDACTED,
  logActivity,
  parseClientIp,
  sanitizeAuditMetadata,
} from "./log";

const WORKSPACE_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const USER_ID = "a0000000-0000-4000-8000-000000000001";
const ENTITY_ID = "cccccccc-0000-4000-8000-000000000001";
const ctx = { workspace: { id: WORKSPACE_ID }, user: { id: USER_ID } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.insert.mockResolvedValue({ error: null });
  mocks.from.mockReturnValue({ insert: mocks.insert });
  mocks.createAdminClient.mockReturnValue({ from: mocks.from });
  mocks.headers.mockResolvedValue(
    new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1", "user-agent": "Vitest/1.0" }),
  );
});

describe("sanitizeAuditMetadata", () => {
  it("removes secrets and content fields at any depth and keeps the rest", () => {
    const result = sanitizeAuditMetadata({
      role: "editor",
      access_token: "abc",
      password: "hunter2",
      nested: { refreshToken: "def", body: "the full private message", count: 3 },
      list: [{ apiKey: "k", id: 1 }],
    });

    expect(result).toEqual({
      role: "editor",
      access_token: AUDIT_REDACTED,
      password: AUDIT_REDACTED,
      nested: { refreshToken: AUDIT_REDACTED, body: AUDIT_OMITTED, count: 3 },
      list: [{ apiKey: AUDIT_REDACTED, id: 1 }],
    });
    expect(JSON.stringify(result)).not.toMatch(/hunter2|the full private message|abc|def/);
  });

  it("cuts long strings and returns an empty object for nothing", () => {
    const result = sanitizeAuditMetadata({ summary: "x".repeat(2000) });
    expect(String(result.summary).length).toBeLessThanOrEqual(501);
    expect(sanitizeAuditMetadata(null)).toEqual({});
    expect(sanitizeAuditMetadata(undefined)).toEqual({});
  });

  it("converts values that JSON cannot hold", () => {
    expect(
      sanitizeAuditMetadata({
        when: new Date("2026-01-02T03:04:05.000Z"),
        big: BigInt(10),
        nan: Number.NaN,
        fn: () => 1,
        missing: undefined,
      }),
    ).toEqual({ when: "2026-01-02T03:04:05.000Z", big: "10", nan: "NaN", fn: null, missing: null });
  });
});

describe("parseClientIp", () => {
  it("takes the first forwarded address", () => {
    expect(parseClientIp("203.0.113.7, 10.0.0.1", null)).toBe("203.0.113.7");
    expect(parseClientIp(null, "2001:db8::1")).toBe("2001:db8::1");
  });

  it("refuses values that are not IP addresses", () => {
    expect(parseClientIp("not-an-ip", null)).toBeNull();
    expect(parseClientIp("'; drop table x;--", "also bad")).toBeNull();
    expect(parseClientIp(null, null)).toBeNull();
  });
});

describe("logActivity", () => {
  it("writes the entry with actor, entity, request details and sanitised metadata", async () => {
    const written = await logActivity(
      ctx,
      "member.invited",
      { type: "workspace_invitation", id: ENTITY_ID },
      { role: "editor", token: "raw-invitation-token" },
    );

    expect(written).toBe(true);
    expect(mocks.from).toHaveBeenCalledWith("activity_logs");
    expect(mocks.insert).toHaveBeenCalledWith({
      workspace_id: WORKSPACE_ID,
      actor_id: USER_ID,
      actor_type: "user",
      action: "member.invited",
      entity_type: "workspace_invitation",
      entity_id: ENTITY_ID,
      metadata: { role: "editor", token: AUDIT_REDACTED },
      ip_address: "203.0.113.7",
      user_agent: "Vitest/1.0",
    });
  });

  it("accepts the explicit actor form and defaults to the system actor", async () => {
    await logActivity({ workspaceId: WORKSPACE_ID, actorId: null }, "job.completed");

    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace_id: WORKSPACE_ID,
        actor_id: null,
        actor_type: "system",
        entity_type: null,
        entity_id: null,
        metadata: {},
      }),
    );
  });

  it("leaves out an entity id that is not a UUID", async () => {
    await logActivity(ctx, "workspace.updated", { type: "workspace", id: "acme" });
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ entity_id: null }));
  });

  it("still writes when there is no request (worker, script)", async () => {
    mocks.headers.mockRejectedValue(new Error("headers() was called outside a request scope"));

    await expect(logActivity(ctx, "workspace.created")).resolves.toBe(true);
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({ ip_address: null, user_agent: null }),
    );
  });

  it("refuses an invalid action name without touching the database", async () => {
    await expect(logActivity(ctx, "Not An Action")).resolves.toBe(false);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("never throws when the insert fails", async () => {
    mocks.insert.mockResolvedValue({ error: { code: "23514", message: "check violation" } });
    await expect(logActivity(ctx, "member.removed")).resolves.toBe(false);
    expect(mocks.logError).toHaveBeenCalled();
  });

  it("never throws when the admin client cannot be created", async () => {
    mocks.createAdminClient.mockImplementation(() => {
      throw new Error("Missing environment variable SUPABASE_SECRET_KEY");
    });
    await expect(logActivity(ctx, "member.removed")).resolves.toBe(false);
  });

  it("never throws when the insert rejects", async () => {
    mocks.insert.mockRejectedValue(new Error("network down"));
    await expect(logActivity(ctx, "member.removed")).resolves.toBe(false);
  });
});
