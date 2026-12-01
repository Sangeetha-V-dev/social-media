// @vitest-environment node
import { describe, expect, it } from "vitest";

import { ROLES, type Role } from "@/lib/dal/permissions";

import { cursorFilter, decodeCursor, encodeCursor } from "./cursor";
import { canApprovePostNow, canDeletePostNow, canEditPostNow, canSubmitPostNow, getPostPermissions } from "./permissions";
import {
  createPostSchema,
  postFiltersSchema,
  postIdSchema,
  approvePostSchema,
  rejectPostSchema,
  updatePostSchema,
  validatePostSchema,
} from "./schemas";
import { POST_STATUSES, POST_TAB_STATUSES, POST_TABS } from "./types";

const FB = "aaaaaaaa-0000-4000-8000-0000000000a1";
const LI = "aaaaaaaa-0000-4000-8000-0000000000a2";
const ASSET = "cccccccc-0000-4000-8000-000000000009";
const POST = "dddddddd-0000-4000-8000-000000000101";

describe("createPostSchema", () => {
  it("accepts an empty draft and fills the defaults", () => {
    expect(createPostSchema.parse({ workspaceSlug: "acme" })).toEqual({
      workspaceSlug: "acme",
      title: null,
      content: "",
      linkUrl: null,
      campaignLabel: null,
      variants: [],
      media: [],
      source: "manual",
    });
  });

  it("normalises empty text to null and keeps variant text that is empty on purpose", () => {
    const parsed = createPostSchema.parse({
      workspaceSlug: "acme",
      title: "  ",
      linkUrl: "",
      variants: [
        { accountId: FB, content: "" },
        { accountId: LI, content: null, platformOptions: { articleTitle: "T" } },
      ],
      media: [{ assetId: ASSET, altText: "  " }],
    });
    expect(parsed.title).toBeNull();
    expect(parsed.linkUrl).toBeNull();
    expect(parsed.variants).toEqual([
      { accountId: FB, content: "", platformOptions: {} },
      { accountId: LI, content: null, platformOptions: { articleTitle: "T" } },
    ]);
    expect(parsed.media).toEqual([{ assetId: ASSET, altText: null, variantAccountId: null }]);
  });

  it.each(["javascript:alert(1)", "ftp://example.test/file", "not a url", "data:text/html,x"])(
    "refuses the link %j",
    (linkUrl) => {
      expect(createPostSchema.safeParse({ workspaceSlug: "acme", linkUrl }).success).toBe(false);
    },
  );

  it("refuses the same account twice", () => {
    const result = createPostSchema.safeParse({
      workspaceSlug: "acme",
      variants: [{ accountId: FB }, { accountId: FB }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["variants", 1, "accountId"]);
  });

  it("refuses a file attached to an account that is not selected, and the same file twice", () => {
    expect(
      createPostSchema.safeParse({
        workspaceSlug: "acme",
        variants: [{ accountId: FB }],
        media: [{ assetId: ASSET, variantAccountId: LI }],
      }).success,
    ).toBe(false);
    expect(
      createPostSchema.safeParse({ workspaceSlug: "acme", media: [{ assetId: ASSET }, { assetId: ASSET }] }).success,
    ).toBe(false);
  });

  it("refuses malformed ids, text over the cap, too many files and oversized options", () => {
    const base = { workspaceSlug: "acme" };
    expect(createPostSchema.safeParse({ ...base, variants: [{ accountId: "1" }] }).success).toBe(false);
    expect(createPostSchema.safeParse({ ...base, content: "x".repeat(70_001) }).success).toBe(false);
    expect(
      createPostSchema.safeParse({
        ...base,
        media: Array.from({ length: 31 }, (_, index) => ({
          assetId: `cccccccc-0000-4000-8000-${String(index).padStart(12, "0")}`,
        })),
      }).success,
    ).toBe(false);
    expect(
      createPostSchema.safeParse({
        ...base,
        variants: [{ accountId: FB, platformOptions: { title: "x".repeat(10_001) } }],
      }).success,
    ).toBe(false);
    expect(createPostSchema.safeParse({ ...base, variants: [{ accountId: FB, platformOptions: ["a"] }] }).success).toBe(false);
  });

  it("does not accept the automation source from a caller", () => {
    expect(createPostSchema.safeParse({ workspaceSlug: "acme", source: "automation" }).success).toBe(false);
    expect(createPostSchema.safeParse({ workspaceSlug: "acme", source: "ai" }).success).toBe(true);
  });

  it("does not let a caller choose the status", () => {
    const parsed = createPostSchema.parse({ workspaceSlug: "acme", status: "published", authorId: FB });
    expect(parsed).not.toHaveProperty("status");
    expect(parsed).not.toHaveProperty("authorId");
  });
});

describe("updatePostSchema", () => {
  it("needs a post id and defaults autosave to false", () => {
    expect(updatePostSchema.safeParse({ workspaceSlug: "acme" }).success).toBe(false);
    expect(updatePostSchema.parse({ workspaceSlug: "acme", postId: POST })).toMatchObject({ postId: POST, autosave: false });
  });

  it("applies the same draft rules as create", () => {
    expect(
      updatePostSchema.safeParse({ workspaceSlug: "acme", postId: POST, variants: [{ accountId: FB }, { accountId: FB }] }).success,
    ).toBe(false);
  });
});

describe("validatePostSchema", () => {
  it("lets an invalid link through as text, so the adapters can report it per platform", () => {
    const parsed = validatePostSchema.parse({ workspaceSlug: "acme", linkUrl: " notaurl " });
    expect(parsed.linkUrl).toBe("notaurl");
  });
});

describe("postIdSchema and rejectPostSchema", () => {
  it("need a valid post id", () => {
    expect(postIdSchema.safeParse({ workspaceSlug: "acme", postId: "101" }).success).toBe(false);
    expect(postIdSchema.safeParse({ workspaceSlug: "acme", postId: POST }).success).toBe(true);
  });

  it("need a reason of 1 to 500 characters", () => {
    const base = { workspaceSlug: "acme", postId: POST, expectedUpdatedAt: "2026-11-30T10:00:00.123456+00:00" };
    expect(rejectPostSchema.safeParse(base).success).toBe(false);
    expect(rejectPostSchema.safeParse({ ...base, reason: "   " }).success).toBe(false);
    expect(rejectPostSchema.safeParse({ ...base, reason: "x".repeat(501) }).success).toBe(false);
    expect(rejectPostSchema.parse({ ...base, reason: "  Shorten the intro.  " }).reason).toBe("Shorten the intro.");
  });

  it("need the version the reviewer saw for a decision", () => {
    const base = { workspaceSlug: "acme", postId: POST };
    expect(approvePostSchema.safeParse(base).success).toBe(false);
    expect(approvePostSchema.safeParse({ ...base, expectedUpdatedAt: "" }).success).toBe(false);
    expect(approvePostSchema.safeParse({ ...base, expectedUpdatedAt: "2026-11-30T10:00:00.123456+00:00" }).success).toBe(true);
    expect(rejectPostSchema.safeParse({ ...base, reason: "Shorten the intro." }).success).toBe(false);
  });
});

describe("postFiltersSchema", () => {
  it("drops unknown values instead of failing the page", () => {
    expect(
      postFiltersSchema.parse({ tab: "archived", accountId: "x", authorId: FB, search: " launch ", from: "30/11/2026", to: "2026-11-30" }),
    ).toEqual({ tab: undefined, accountId: undefined, authorId: FB, search: "launch", from: undefined, to: "2026-11-30" });
  });

  it("covers every status with a tab except the ones that only appear under All", () => {
    const tabbed = POST_TABS.flatMap((tab) => POST_TAB_STATUSES[tab] ?? []);
    expect(new Set(tabbed).size).toBe(tabbed.length);
    expect(POST_STATUSES.filter((status) => !tabbed.includes(status))).toEqual(["cancelled"]);
  });
});

describe("post cursor", () => {
  const cursor = { createdAt: "2026-11-30T10:15:30.123456+00:00", id: POST };

  it("round-trips and builds a keyset filter", () => {
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(cursorFilter(cursor)).toBe(
      `created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.lt."${POST}")`,
    );
  });

  it("refuses forged values", () => {
    expect(decodeCursor(btoa(`2026-11-30T10:15:30Z"),id.gt."0|${POST}`))).toBeNull();
    expect(decodeCursor(btoa(`yesterday|${POST}`))).toBeNull();
    expect(decodeCursor("")).toBeNull();
  });
});

describe("post permissions", () => {
  const PUBLISHERS: Role[] = ["owner", "admin", "editor"];

  it("lets publishers edit any post that is not publishing or finished", () => {
    for (const role of PUBLISHERS) {
      for (const status of ["draft", "pending_approval", "approved", "scheduled"] as const) {
        expect(canEditPostNow(role, { status, isOwn: false })).toBe(true);
      }
      for (const status of ["publishing", "published", "partially_published", "failed", "cancelled"] as const) {
        expect(canEditPostNow(role, { status, isOwn: true })).toBe(false);
      }
    }
  });

  it("lets a contributor edit only their own draft or pending post", () => {
    expect(canEditPostNow("contributor", { status: "draft", isOwn: true })).toBe(true);
    expect(canEditPostNow("contributor", { status: "pending_approval", isOwn: true })).toBe(true);
    expect(canEditPostNow("contributor", { status: "approved", isOwn: true })).toBe(false);
    expect(canEditPostNow("contributor", { status: "scheduled", isOwn: true })).toBe(false);
    expect(canEditPostNow("contributor", { status: "draft", isOwn: false })).toBe(false);
  });

  it("gives a viewer nothing", () => {
    for (const status of POST_STATUSES) {
      expect(getPostPermissions("viewer", { status, isOwn: true })).toEqual({
        canEdit: false,
        canDelete: false,
        canDuplicate: false,
        canSubmit: false,
        canApprove: false,
        canSchedule: false,
      });
    }
  });

  it("lets a contributor delete only their own draft, and nobody a post that is publishing", () => {
    expect(canDeletePostNow("contributor", { status: "draft", isOwn: true })).toBe(true);
    expect(canDeletePostNow("contributor", { status: "pending_approval", isOwn: true })).toBe(false);
    expect(canDeletePostNow("contributor", { status: "draft", isOwn: false })).toBe(false);
    expect(canDeletePostNow("editor", { status: "scheduled", isOwn: false })).toBe(true);
    for (const role of ROLES) expect(canDeletePostNow(role, { status: "publishing", isOwn: true })).toBe(false);
  });

  it("allows submitting only a draft, by its author or a publisher", () => {
    expect(canSubmitPostNow("contributor", { status: "draft", isOwn: true })).toBe(true);
    expect(canSubmitPostNow("contributor", { status: "draft", isOwn: false })).toBe(false);
    expect(canSubmitPostNow("contributor", { status: "pending_approval", isOwn: true })).toBe(false);
    expect(canSubmitPostNow("editor", { status: "draft", isOwn: false })).toBe(true);
  });

  it("allows approving only a pending post, by editors and above", () => {
    for (const role of ROLES) {
      expect(canApprovePostNow(role, { status: "pending_approval" })).toBe(PUBLISHERS.includes(role));
      expect(canApprovePostNow(role, { status: "draft" })).toBe(false);
    }
  });
});
