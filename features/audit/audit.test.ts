import { describe, expect, it } from "vitest";

import { auditActionLabel, auditActorFallback, auditEntityLabel } from "./labels";
import {
  auditActionLikePattern,
  auditFiltersSchema,
  auditFiltersToQuery,
  hasAuditFilters,
  parseAuditCursor,
  parseAuditFilters,
} from "./schemas";
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetFilter,
  toKeysetPage,
  type KeysetCursor,
} from "./types";

const ACTOR = "a0000000-0000-4000-8000-000000000001";

/** base64url, as the cursor codec writes it. */
function b64url(value: string): string {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function row(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    createdAt: `2026-11-${String(30 - index).padStart(2, "0")}T10:00:00.123456+00:00`,
  };
}

describe("audit filter schemas", () => {
  it("accepts every filter", () => {
    const parsed = auditFiltersSchema.safeParse({
      actor: ACTOR,
      action: "member.",
      entity: "workspace_member",
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(parsed.success).toBe(true);
  });

  it.each([
    ["an actor that is not a UUID", { actor: "owner" }],
    ["an action with upper case", { action: "Member." }],
    ["an action with a LIKE wildcard", { action: "member%" }],
    ["an action with filter syntax", { action: "a,b.eq.c" }],
    ["an entity with a dot", { entity: "workspace.member" }],
    ["a date in another format", { from: "30/11/2026" }],
    ["a date that does not exist", { to: "2026-02-30" }],
  ])("refuses %s", (_label, input) => {
    expect(auditFiltersSchema.safeParse(input).success).toBe(false);
  });

  it("reads filters from search params and drops what is not valid", () => {
    expect(
      parseAuditFilters({
        actor: ACTOR,
        action: "post.published",
        entity: "DROP TABLE",
        from: "not-a-date",
        to: ["2026-11-30", "2026-12-01"],
        other: "ignored",
      }),
    ).toEqual({ actor: ACTOR, action: "post.published", to: "2026-11-30" });
  });

  it("treats empty form fields as no filter", () => {
    const filters = parseAuditFilters({ actor: "", action: "", entity: "", from: "", to: "" });
    expect(filters).toEqual({});
    expect(hasAuditFilters(filters)).toBe(false);
  });

  it("swaps a range given backwards", () => {
    expect(parseAuditFilters({ from: "2026-11-30", to: "2026-11-01" })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  it("builds the query for a page link, keeping the filters", () => {
    expect(auditFiltersToQuery({ action: "member.", from: "2026-11-01" }, "abc")).toEqual({
      actor: undefined,
      action: "member.",
      entity: undefined,
      from: "2026-11-01",
      to: undefined,
      cursor: "abc",
    });
    expect(auditFiltersToQuery({}, null).cursor).toBeUndefined();
  });

  it("escapes LIKE wildcards in the action prefix", () => {
    expect(auditActionLikePattern("member.")).toBe("member.%");
    expect(auditActionLikePattern("ai_reply.")).toBe("ai\\_reply.%");
  });

  it("accepts only cursor-shaped values", () => {
    expect(parseAuditCursor({ cursor: "bnwyMDI2" })).toBe("bnwyMDI2");
    expect(parseAuditCursor({ cursor: "a b" })).toBeUndefined();
    expect(parseAuditCursor({ cursor: "x".repeat(600) })).toBeUndefined();
    expect(parseAuditCursor({})).toBeUndefined();
  });
});

describe("keyset cursor", () => {
  const cursor: KeysetCursor = { direction: "next", ...row(1) };

  it("round-trips through its opaque form", () => {
    const encoded = encodeKeysetCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeKeysetCursor(encoded)).toEqual(cursor);
    expect(decodeKeysetCursor(encodeKeysetCursor({ ...cursor, direction: "prev" }))?.direction).toBe(
      "prev",
    );
  });

  it.each([
    ["nothing", undefined],
    ["an empty string", ""],
    ["text that is not base64url", "not a cursor!"],
    ["base64url of something else", b64url("hello")],
    ["an unknown direction", b64url(`x|${cursor.createdAt}|${cursor.id}`)],
    ["a timestamp carrying filter syntax", b64url(`n|2026-11-29T10:00:00Z",id.neq.x|${cursor.id}`)],
    ["an id that is not a UUID", b64url(`n|${cursor.createdAt}|1 or 1=1`)],
    ["extra parts", b64url(`n|${cursor.createdAt}|${cursor.id}|more`)],
  ])("refuses %s", (_label, value) => {
    expect(decodeKeysetCursor(value)).toBeNull();
  });

  it("selects older rows for next and newer rows for prev", () => {
    expect(keysetFilter(cursor)).toBe(
      `created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.lt.${cursor.id})`,
    );
    expect(keysetFilter({ ...cursor, direction: "prev" })).toContain(`id.gt.${cursor.id}`);
  });

  it("first page: next only when one more row exists, never previous", () => {
    const full = toKeysetPage([row(1), row(2), row(3)], 2, null);
    expect(full.items).toEqual([row(1), row(2)]);
    expect(full.previousCursor).toBeNull();
    expect(decodeKeysetCursor(full.nextCursor)).toEqual({ direction: "next", ...row(2) });

    const last = toKeysetPage([row(1), row(2)], 2, null);
    expect(last.nextCursor).toBeNull();
    expect(last.previousCursor).toBeNull();
  });

  it("a following page always links back", () => {
    const page = toKeysetPage([row(3), row(4)], 2, { direction: "next", ...row(2) });
    expect(page.nextCursor).toBeNull();
    expect(decodeKeysetCursor(page.previousCursor)).toEqual({ direction: "prev", ...row(3) });
  });

  it("walking back: rows arrive oldest first and are shown newest first", () => {
    // Query for "newer than row 5", ascending: 4, 3, and 2 as the extra row.
    const page = toKeysetPage([row(4), row(3), row(2)], 2, { direction: "prev", ...row(5) });
    expect(page.items).toEqual([row(3), row(4)]);
    expect(decodeKeysetCursor(page.nextCursor)).toEqual({ direction: "next", ...row(4) });
    expect(decodeKeysetCursor(page.previousCursor)).toEqual({ direction: "prev", ...row(3) });

    const firstAgain = toKeysetPage([row(2), row(1)], 2, { direction: "prev", ...row(3) });
    expect(firstAgain.items).toEqual([row(1), row(2)]);
    expect(firstAgain.previousCursor).toBeNull();
    expect(firstAgain.nextCursor).not.toBeNull();
  });

  it("an empty page has no cursors", () => {
    expect(toKeysetPage([], 2, null)).toEqual({ items: [], nextCursor: null, previousCursor: null });
  });
});

describe("audit labels", () => {
  it("names known actions in plain language", () => {
    expect(auditActionLabel("member.role_changed")).toBe("Changed the role of a member");
    expect(auditActionLabel("workspace.updated")).toBe("Changed the workspace settings");
  });

  it("turns an unknown action into words instead of hiding it", () => {
    expect(auditActionLabel("prediction.model_promoted")).toBe("Prediction: model promoted");
  });

  it("names entities, and keeps unknown ones readable", () => {
    expect(auditEntityLabel("workspace_member")).toBe("Team member");
    expect(auditEntityLabel("prediction_model")).toBe("Prediction model");
    expect(auditEntityLabel(null)).toBeNull();
  });

  it("names an actor without a member name", () => {
    expect(auditActorFallback("system", null)).toBe("System");
    expect(auditActorFallback("webhook", null)).toBe("Platform webhook");
    expect(auditActorFallback("user", ACTOR)).toBe("Former member");
    expect(auditActorFallback("user", null)).toBe("Deleted account");
  });
});
