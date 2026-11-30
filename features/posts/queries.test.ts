// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspace: vi.fn(),
  listWorkspaceMembers: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/dal/workspace", () => ({ requireWorkspace: mocks.requireWorkspace }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/features/team/queries", () => ({ listWorkspaceMembers: mocks.listWorkspaceMembers }));
vi.mock("@/lib/social/registry", () => ({ isPlatformAvailable: () => true }));

import { fakeContext, fakeSupabase, TEST_IDS, type FakeResult } from "@/features/workspaces/test-support";
import type { Role } from "@/lib/dal/permissions";

import { fetchPost, getPost } from "./queries";

const POST = "dddddddd-0000-4000-8000-000000000101";
const AT = "2026-11-30T10:00:00.000000+00:00";
const REJECTED_AT = "2026-11-30T09:00:00.000000+00:00";

function postRow(overrides: Record<string, unknown> = {}): FakeResult {
  return {
    data: {
      id: POST,
      author_id: TEST_IDS.otherUser,
      title: "Launch",
      content: "Shared text",
      link_url: null,
      status: "draft",
      scheduled_at: null,
      timezone: null,
      source: "manual",
      campaign_label: null,
      approved_by: null,
      approved_at: null,
      rejection_reason: "Shorten the first paragraph.",
      rejected_by: TEST_IDS.user,
      rejected_at: REJECTED_AT,
      published_at: null,
      created_at: AT,
      updated_at: AT,
      ...overrides,
    },
  };
}

const tables = (post: FakeResult) => ({ posts: post, post_variants: { data: [] }, post_media: { data: [] } });

const authors = new Map([
  [TEST_IDS.user, { id: TEST_IDS.user, name: "Avery Approver", avatarUrl: null }],
  [TEST_IDS.otherUser, { id: TEST_IDS.otherUser, name: "Casey Contributor", avatarUrl: null }],
]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listWorkspaceMembers.mockResolvedValue([]);
});

describe("fetchPost: the rejection reason", () => {
  it("reads the rejection columns with the post, scoped to the workspace", async () => {
    const supabase = fakeSupabase(tables(postRow()));
    await fetchPost(fakeContext("viewer", supabase.client), POST, authors);

    const query = supabase.queriesFor("posts")[0];
    expect(String(query?.argsOf("select")?.[0])).toContain("rejection_reason, rejected_by, rejected_at");
    expect(query?.has("eq", "workspace_id", TEST_IDS.workspace)).toBe(true);
    expect(query?.has("is", "deleted_at", null)).toBe(true);
  });

  it("is left out for a member who neither wrote the post nor may approve posts", async () => {
    const supabase = fakeSupabase(tables(postRow()));
    const post = await fetchPost(fakeContext("viewer", supabase.client), POST, authors);

    expect(post).toMatchObject({ id: POST, isOwn: false, rejection: null });
  });

  it("is given to the author", async () => {
    const supabase = fakeSupabase(tables(postRow({ author_id: TEST_IDS.user, rejected_by: TEST_IDS.otherUser })));
    const post = await fetchPost(fakeContext("contributor", supabase.client), POST, authors);

    expect(post?.rejection).toEqual({
      reason: "Shorten the first paragraph.",
      by: { id: TEST_IDS.otherUser, name: "Casey Contributor", avatarUrl: null },
      at: REJECTED_AT,
    });
  });

  it("is given to a caller who may approve posts", async () => {
    const supabase = fakeSupabase(tables(postRow()));
    const post = await fetchPost(fakeContext("editor", supabase.client), POST, authors, { includeRejection: true });

    expect(post?.rejection).toMatchObject({ reason: "Shorten the first paragraph.", by: { name: "Avery Approver" } });
  });

  it("is null for a post that was never sent back, and survives a rejecting member who left", async () => {
    const never = fakeSupabase(tables(postRow({ rejection_reason: null, rejected_by: null, rejected_at: null })));
    expect((await fetchPost(fakeContext("owner", never.client), POST, authors, { includeRejection: true }))?.rejection).toBeNull();

    const left = fakeSupabase(tables(postRow({ rejected_by: null })));
    expect((await fetchPost(fakeContext("owner", left.client), POST, authors, { includeRejection: true }))?.rejection).toEqual({
      reason: "Shorten the first paragraph.",
      by: null,
      at: REJECTED_AT,
    });
  });
});

describe("getPost: who sees the rejection reason", () => {
  it.each<[Role, boolean]>([
    ["owner", true],
    ["admin", true],
    ["editor", true],
    ["contributor", false],
    ["viewer", false],
  ])("a(n) %s who did not write the post sees it: %s", async (role, visible) => {
    const supabase = fakeSupabase(tables(postRow()));
    mocks.requireWorkspace.mockResolvedValue(fakeContext(role, supabase.client));

    const post = await getPost("acme", POST);

    expect(post?.rejection === null).toBe(!visible);
  });

  it("a contributor sees the reason on the own post", async () => {
    const supabase = fakeSupabase(tables(postRow({ author_id: TEST_IDS.user })));
    mocks.requireWorkspace.mockResolvedValue(fakeContext("contributor", supabase.client));

    expect((await getPost("acme", POST))?.rejection?.reason).toBe("Shorten the first paragraph.");
  });
});
