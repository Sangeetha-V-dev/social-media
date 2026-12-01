import { randomInt } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runPublishStep, type PublishOutcome } from "@/lib/social/publish-outcome";
import { getAdapter } from "@/lib/social/registry";
import {
  Secret,
  type AdapterContext,
  type PostFingerprint,
  type PublishInput,
  type PublishMedia,
  type PublishState,
} from "@/lib/social/types";

import { MOCK_PLATFORM_URL } from "../helpers/mock-platform/env.mjs";
import { ensureMockPlatform, mockAccounts } from "../helpers/mock-platform/server.mjs";

/**
 * The publishing routes of the mock platform server, proven through the REAL adapters:
 * `runPublishStep(getAdapter(platform), ctx, input, state)` for every scenario of every
 * platform, plus `findRecentPost` after a lost answer. No database is needed: the adapter
 * context is built by hand.
 *
 * The scenario and the seed travel in the fake access token (`mock-<what>.<scenario>.<seed>.0`),
 * so every test uses its own seed and counts only its own posts in `GET /__posts?seed=`.
 *
 * `fetch` is wrapped for this file: a request that is not for the mock server fails the test,
 * so nothing here can reach a real platform. The fake media host is served by the mock's
 * `/__media` route (only LinkedIn images and YouTube uploads read the file themselves).
 */

type Tier1 = "facebook" | "instagram" | "linkedin" | "youtube";
type Kind = PublishOutcome["kind"];

const PLATFORMS = ["facebook", "instagram", "linkedin", "youtube"] as const;
const MEDIA_ORIGIN = "https://media.mock.invalid";
const MEDIA_BYTES = 4096;
const YT = "https://www.googleapis.com/auth/";
const NOW = new Date();
const RATE_LIMIT_MS = 120_000;

const TOKEN_PREFIX: Record<Tier1, string> = {
  facebook: "facebook-page",
  instagram: "instagram-long",
  linkedin: "linkedin-access",
  youtube: "youtube-access",
};

const SCOPES: Record<Tier1, readonly string[]> = {
  facebook: ["pages_show_list", "pages_manage_posts", "pages_read_engagement"],
  instagram: ["instagram_business_basic", "instagram_business_content_publish"],
  linkedin: ["openid", "profile", "w_member_social"],
  youtube: [`${YT}youtube.upload`, `${YT}youtube.readonly`],
};

const postSchema = z.object({
  seed: z.string(),
  platform: z.enum(PLATFORMS),
  accountId: z.string(),
  externalPostId: z.string(),
  text: z.string(),
  title: z.string().nullable(),
  createdAt: z.string(),
});
const postsSchema = z.object({ posts: z.array(postSchema) });

const baseSeed = String(randomInt(100_000, 999_999));
let seedCounter = 0;
/** A fresh seed per test: ids, posts and scenarios of two tests never meet. */
function nextSeed(): string {
  seedCounter += 1;
  return `${baseSeed}${String(seedCounter).padStart(3, "0")}`;
}

function externalAccountId(platform: Tier1, seed: string): string {
  const accounts = mockAccounts(seed);
  if (platform === "facebook") return accounts.facebookPages[0]?.id ?? "";
  if (platform === "instagram") return accounts.instagram.userId;
  if (platform === "linkedin") return `urn:li:person:${accounts.linkedin.sub}`;
  return accounts.youtubeChannels[0]?.id ?? "";
}

function contextFor(platform: Tier1, scenario: string, seed: string): AdapterContext {
  return {
    socialAccountId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    platform,
    externalAccountId: externalAccountId(platform, seed),
    accessToken: new Secret(`mock-${TOKEN_PREFIX[platform]}.${scenario}.${seed}.0`),
    grantedScopes: SCOPES[platform],
    metadata: {},
    now: () => NOW,
  };
}

function media(kind: "image" | "video", overrides: Partial<PublishMedia> = {}): PublishMedia {
  return {
    kind,
    url: `${MEDIA_ORIGIN}/${kind === "image" ? "photo.jpg" : "clip.mp4"}`,
    mimeType: kind === "image" ? "image/jpeg" : "video/mp4",
    sizeBytes: MEDIA_BYTES,
    width: 1080,
    height: kind === "image" ? 1080 : 1920,
    durationMs: kind === "image" ? null : 10_000,
    altText: null,
    ...overrides,
  };
}

/** The smallest post each platform accepts: text only where possible, one media otherwise. */
function inputFor(platform: Tier1, seed: string): PublishInput {
  const base = { text: `Mock post ${seed}`, linkUrl: null, idempotencyKey: `key-${seed}` };
  if (platform === "instagram") return { ...base, media: [media("image")], options: {} };
  if (platform === "youtube") return { ...base, media: [media("video")], options: { title: `Mock video ${seed}` } };
  return { ...base, media: [], options: {} };
}

type Run = { outcome: PublishOutcome; continues: number; state: PublishState | null };

/** Runs steps like the scheduler does: on `continue`, the returned state goes into the next step. */
async function publish(
  platform: Tier1,
  ctx: AdapterContext,
  input: PublishInput,
  startState: PublishState | null = null,
): Promise<Run> {
  let state = startState;
  let continues = 0;
  for (let step = 0; step < 12; step += 1) {
    const outcome = await runPublishStep(getAdapter(platform), ctx, input, state);
    if (outcome.kind !== "continue") return { outcome, continues, state };
    state = outcome.state;
    continues += 1;
  }
  throw new Error(`${platform} did not finish within 12 steps.`);
}

async function mockPosts(seed: string) {
  const response = await fetch(`${MOCK_PLATFORM_URL}/__posts?seed=${seed}`);
  return postsSchema.parse(await response.json()).posts;
}

function fingerprint(seed: string, input: PublishInput, state: PublishState | null): PostFingerprint {
  const title = typeof input.options.title === "string" ? input.options.title : null;
  // Meta reports creation times in whole seconds, so the window starts a little earlier.
  return { text: input.text, title, notBefore: new Date(Date.now() - 5000), state };
}

function errorOf(outcome: PublishOutcome) {
  if (outcome.kind === "done" || outcome.kind === "continue") throw new Error(`Expected a failure, got ${outcome.kind}.`);
  return outcome.error;
}

let mock: { close: () => Promise<void> };
const realFetch = globalThis.fetch;

beforeAll(async () => {
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${MEDIA_ORIGIN}/`)) return realFetch(`${MOCK_PLATFORM_URL}/__media?size=${MEDIA_BYTES}`, init);
    if (!url.startsWith(`${MOCK_PLATFORM_URL}/`)) {
      return Promise.reject(new Error(`A test tried to call ${new URL(url).host}, which is not the mock platform.`));
    }
    return realFetch(input, init);
  });

  mock = await ensureMockPlatform();
  const health = z
    .object({ publish: z.boolean().optional() })
    .parse(await (await fetch(`${MOCK_PLATFORM_URL}/__health`)).json());
  if (!health.publish) {
    throw new Error(
      "A mock platform server from an older server.mjs is listening on port 4571 (no publishing routes). Stop it and run again.",
    );
  }
});

afterAll(async () => {
  await mock?.close();
  vi.unstubAllGlobals();
});

type Expectation = {
  kind: Kind;
  /** `continue` results before the final outcome. */
  continues: number;
  /** Posts the mock recorded for the seed. */
  posts: number;
  category?: string;
  httpStatus?: number | null;
  code?: string;
  retryAt?: boolean;
};

const DONE = { kind: "done", posts: 1 } as const;

/** What every scenario ends as, per platform. This table is the contract the publisher is built on. */
const EXPECTED: Record<Tier1, Record<string, Expectation>> = {
  // Text-only Page post: one request, which is the commit.
  facebook: {
    single: { ...DONE, continues: 0 },
    publish_validation: { kind: "permanent", continues: 0, posts: 0, category: "validation", httpStatus: 400, code: "100" },
    publish_auth: { kind: "permanent", continues: 0, posts: 0, category: "auth", httpStatus: 400, code: "190/463" },
    publish_rate_limit: { kind: "retryable", continues: 0, posts: 0, category: "rate_limit", httpStatus: 400, code: "80001", retryAt: true },
    publish_server_error: { kind: "retryable", continues: 0, posts: 0, category: "platform", httpStatus: 500, code: "2" },
    publish_timeout: { kind: "unknown_outcome", continues: 0, posts: 1, category: "network", httpStatus: null, code: "network_error" },
    publish_timeout_lost: { kind: "unknown_outcome", continues: 0, posts: 0, category: "network", httpStatus: null, code: "network_error" },
    publish_slow: { ...DONE, continues: 0 },
    publish_upload: { ...DONE, continues: 0 },
  },
  // One image: container (continue) → status + media_publish. The commit is the second step.
  instagram: {
    single: { ...DONE, continues: 1 },
    publish_validation: { kind: "permanent", continues: 0, posts: 0, category: "validation", httpStatus: 400, code: "100" },
    publish_auth: { kind: "permanent", continues: 0, posts: 0, category: "auth", httpStatus: 400, code: "190/463" },
    publish_rate_limit: { kind: "retryable", continues: 0, posts: 0, category: "rate_limit", httpStatus: 400, code: "80002", retryAt: true },
    publish_server_error: { kind: "retryable", continues: 1, posts: 0, category: "platform", httpStatus: 500, code: "2" },
    publish_timeout: { kind: "unknown_outcome", continues: 1, posts: 1, category: "network", httpStatus: null, code: "network_error" },
    publish_timeout_lost: { kind: "unknown_outcome", continues: 1, posts: 0, category: "network", httpStatus: null, code: "network_error" },
    // Two "IN_PROGRESS" answers before the container is ready.
    publish_slow: { ...DONE, continues: 3 },
    publish_upload: { ...DONE, continues: 1 },
  },
  // Text-only member post: one request, which is the commit.
  linkedin: {
    single: { ...DONE, continues: 0 },
    publish_validation: { kind: "permanent", continues: 0, posts: 0, category: "validation", httpStatus: 400, code: "INVALID_ARGUMENT" },
    publish_auth: { kind: "permanent", continues: 0, posts: 0, category: "auth", httpStatus: 401, code: "REVOKED_ACCESS_TOKEN" },
    publish_rate_limit: { kind: "retryable", continues: 0, posts: 0, category: "rate_limit", httpStatus: 429, retryAt: true },
    publish_server_error: { kind: "retryable", continues: 0, posts: 0, category: "platform", httpStatus: 500 },
    publish_timeout: { kind: "unknown_outcome", continues: 0, posts: 1, category: "network", httpStatus: null, code: "network_error" },
    publish_timeout_lost: { kind: "unknown_outcome", continues: 0, posts: 0, category: "network", httpStatus: null, code: "network_error" },
    publish_slow: { ...DONE, continues: 0 },
    publish_upload: { ...DONE, continues: 0 },
  },
  // Session start (continue) → the session completes. No request of the YouTube adapter is
  // marked as a commit: a lost answer is `retryable`, and the retry asks the session again.
  youtube: {
    single: { ...DONE, continues: 1 },
    publish_validation: { kind: "permanent", continues: 0, posts: 0, category: "validation", httpStatus: 400, code: "invalidTitle" },
    publish_auth: { kind: "permanent", continues: 0, posts: 0, category: "auth", httpStatus: 401, code: "authError" },
    publish_rate_limit: { kind: "retryable", continues: 0, posts: 0, category: "rate_limit", httpStatus: 429, code: "rateLimitExceeded", retryAt: true },
    publish_server_error: { kind: "retryable", continues: 1, posts: 0, category: "platform", httpStatus: 500, code: "backendError" },
    publish_timeout: { kind: "retryable", continues: 1, posts: 1, category: "network", httpStatus: null, code: "network_error" },
    publish_timeout_lost: { kind: "retryable", continues: 1, posts: 0, category: "network", httpStatus: null, code: "network_error" },
    publish_slow: { ...DONE, continues: 1 },
    // `publish_upload` needs readable media: see the upload test below.
  },
};

describe.each(PLATFORMS)("%s publishing against the mock platform", (platform) => {
  it.each(Object.entries(EXPECTED[platform]))("%s", async (scenario, expected) => {
    const seed = nextSeed();
    const ctx = contextFor(platform, scenario, seed);
    const input = inputFor(platform, seed);

    const { outcome, continues } = await publish(platform, ctx, input);

    expect(outcome.kind).toBe(expected.kind);
    expect(continues).toBe(expected.continues);

    const posts = await mockPosts(seed);
    expect(posts).toHaveLength(expected.posts);
    for (const post of posts) {
      expect(post).toMatchObject({ seed, platform, accountId: ctx.externalAccountId, text: input.text });
      expect(post.externalPostId).toContain(seed);
      expect(JSON.stringify(post)).not.toContain("mock-");
    }

    if (outcome.kind === "done") {
      expect(outcome.externalPostId).toBe(posts[0]?.externalPostId);
      expect(outcome.externalPostUrl).toMatch(/^https:\/\//);
      return;
    }

    const error = errorOf(outcome);
    expect(error.category).toBe(expected.category);
    expect(error.httpStatus).toBe(expected.httpStatus);
    if (expected.code) expect(error.code).toBe(expected.code);
    expect(error.outcomeUnknown).toBe(expected.kind === "unknown_outcome");
    if (outcome.kind === "retryable") {
      // The wait the platform asked for: 120 seconds from the adapter's clock.
      expect(outcome.retryAt?.getTime() ?? null).toBe(expected.retryAt ? NOW.getTime() + RATE_LIMIT_MS : null);
    }
  });
});

describe("findRecentPost after a lost answer", () => {
  it.each(["facebook", "instagram"] as const)("%s finds the post the mock created before it dropped the connection", async (platform) => {
    const seed = nextSeed();
    const ctx = contextFor(platform, "publish_timeout", seed);
    const input = inputFor(platform, seed);
    const { outcome, state } = await publish(platform, ctx, input);
    expect(outcome.kind).toBe("unknown_outcome");

    const found = await getAdapter(platform).findRecentPost?.(ctx, fingerprint(seed, input, state));
    const posts = await mockPosts(seed);
    expect(posts).toHaveLength(1);
    expect(found?.externalPostId).toBe(posts[0]?.externalPostId);
    expect(found?.externalPostUrl).toMatch(/^https:\/\//);
    expect(found?.publishedAt).toBeInstanceOf(Date);

    // A post from before the job was first sent is not this job's post.
    const later = { ...fingerprint(seed, input, state), notBefore: new Date(Date.now() + 60_000) };
    expect(await getAdapter(platform).findRecentPost?.(ctx, later)).toBeNull();
  });

  it.each(["facebook", "instagram"] as const)("%s finds nothing when the request was lost before a post existed", async (platform) => {
    const seed = nextSeed();
    const ctx = contextFor(platform, "publish_timeout_lost", seed);
    const input = inputFor(platform, seed);
    const { outcome, state } = await publish(platform, ctx, input);
    expect(outcome.kind).toBe("unknown_outcome");

    expect(await getAdapter(platform).findRecentPost?.(ctx, fingerprint(seed, input, state))).toBeNull();
    expect(await mockPosts(seed)).toHaveLength(0);
  });

  it("instagram: running the saved step again after a lost answer is an unknown outcome, never a second post", async () => {
    const seed = nextSeed();
    const ctx = contextFor("instagram", "publish_timeout", seed);
    const input = inputFor("instagram", seed);
    const first = await publish("instagram", ctx, input);
    expect(first.outcome.kind).toBe("unknown_outcome");

    // The container now reports PUBLISHED, which the adapter refuses to publish again.
    const again = await publish("instagram", ctx, input, first.state);
    expect(again.outcome.kind).toBe("unknown_outcome");
    expect(errorOf(again.outcome).code).toBe("container_already_published");
    expect(await mockPosts(seed)).toHaveLength(1);
  });

  it("linkedin has no findRecentPost: an unknown outcome goes to a person", () => {
    expect(getAdapter("linkedin").findRecentPost).toBeUndefined();
  });

  it("youtube: the saved upload session knows the video, and a retry of the step never uploads twice", async () => {
    const seed = nextSeed();
    const ctx = contextFor("youtube", "publish_timeout", seed);
    const input = inputFor("youtube", seed);
    const first = await publish("youtube", ctx, input);
    expect(first.outcome.kind).toBe("retryable");
    expect(first.state).toMatchObject({ step: "uploading" });

    const posts = await mockPosts(seed);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.title).toBe(`Mock video ${seed}`);

    const found = await getAdapter("youtube").findRecentPost?.(ctx, fingerprint(seed, input, first.state));
    expect(found?.externalPostId).toBe(posts[0]?.externalPostId);
    // Without the saved session there is nothing to ask.
    expect(await getAdapter("youtube").findRecentPost?.(ctx, fingerprint(seed, input, null))).toBeNull();

    const retry = await publish("youtube", ctx, input, first.state);
    expect(retry.outcome).toMatchObject({ kind: "done", externalPostId: posts[0]?.externalPostId });
    expect(await mockPosts(seed)).toHaveLength(1);
  });

  it("youtube: a session whose request was lost reports no video", async () => {
    const seed = nextSeed();
    const ctx = contextFor("youtube", "publish_timeout_lost", seed);
    const input = inputFor("youtube", seed);
    const first = await publish("youtube", ctx, input);
    expect(first.outcome.kind).toBe("retryable");

    expect(await getAdapter("youtube").findRecentPost?.(ctx, fingerprint(seed, input, first.state))).toBeNull();
    expect(await mockPosts(seed)).toHaveLength(0);
  });
});

describe("media flows", () => {
  it("facebook publishes one photo with its caption (Meta reads the file, the mock does not)", async () => {
    const seed = nextSeed();
    const ctx = contextFor("facebook", "single", seed);
    const input: PublishInput = { ...inputFor("facebook", seed), media: [media("image")] };
    const { outcome, continues } = await publish("facebook", ctx, input);
    expect(outcome.kind).toBe("done");
    expect(continues).toBe(0);
    expect(await mockPosts(seed)).toMatchObject([{ text: input.text, platform: "facebook" }]);
  });

  it("facebook attaches several photos to one feed post", async () => {
    const seed = nextSeed();
    const ctx = contextFor("facebook", "single", seed);
    const input: PublishInput = { ...inputFor("facebook", seed), media: [media("image"), media("image")] };
    const { outcome, continues } = await publish("facebook", ctx, input);
    expect(outcome.kind).toBe("done");
    expect(continues).toBe(1);
    expect(await mockPosts(seed)).toHaveLength(1);
  });

  it("facebook reel: slow processing continues until Meta reports it published", async () => {
    const seed = nextSeed();
    const ctx = contextFor("facebook", "publish_slow", seed);
    const input: PublishInput = { ...inputFor("facebook", seed), media: [media("video")], options: { format: "reel" } };
    const { outcome, continues } = await publish("facebook", ctx, input);
    // start + upload, finish, then two "processing" answers.
    expect(continues).toBe(4);
    expect(outcome).toMatchObject({ kind: "done", externalPostUrl: expect.stringMatching(/^https:\/\/www\.facebook\.com\/reel\//) });
    const posts = await mockPosts(seed);
    expect(posts).toHaveLength(1);
    expect(outcome.kind === "done" && outcome.externalPostId).toBe(posts[0]?.externalPostId);
  });

  it("facebook reel: a lost answer of the finish call is found again through the saved video id", async () => {
    const seed = nextSeed();
    const ctx = contextFor("facebook", "publish_timeout", seed);
    const input: PublishInput = { ...inputFor("facebook", seed), media: [media("video")], options: { format: "reel" } };
    const { outcome, state } = await publish("facebook", ctx, input);
    expect(outcome.kind).toBe("unknown_outcome");
    expect(state).toMatchObject({ step: "reel_uploaded" });
    const found = await getAdapter("facebook").findRecentPost?.(ctx, fingerprint(seed, input, state));
    expect(found?.externalPostId).toBe((await mockPosts(seed))[0]?.externalPostId);
  });

  it("instagram publishes a carousel of two images", async () => {
    const seed = nextSeed();
    const ctx = contextFor("instagram", "single", seed);
    const input: PublishInput = { ...inputFor("instagram", seed), media: [media("image"), media("image")] };
    const { outcome, continues } = await publish("instagram", ctx, input);
    expect(outcome.kind).toBe("done");
    // children, parent container, then publish.
    expect(continues).toBe(2);
    expect(await mockPosts(seed)).toMatchObject([{ text: input.text }]);
  });

  it("linkedin uploads an image and then creates the post", async () => {
    const seed = nextSeed();
    const ctx = contextFor("linkedin", "single", seed);
    const input: PublishInput = { ...inputFor("linkedin", seed), media: [media("image")] };
    const { outcome, continues } = await publish("linkedin", ctx, input);
    expect(outcome.kind).toBe("done");
    expect(continues).toBe(1);
    expect(await mockPosts(seed)).toHaveLength(1);
  });

  it("youtube publish_upload: the adapter sends the file bytes to the session", async () => {
    const seed = nextSeed();
    const ctx = contextFor("youtube", "publish_upload", seed);
    const input = inputFor("youtube", seed);
    const { outcome, continues } = await publish("youtube", ctx, input);
    expect(outcome.kind).toBe("done");
    expect(continues).toBe(1);
    expect(await mockPosts(seed)).toMatchObject([{ title: `Mock video ${seed}`, text: input.text }]);

    const log = z
      .object({ requests: z.array(z.object({ method: z.string(), path: z.string() })) })
      .parse(await (await fetch(`${MOCK_PLATFORM_URL}/__requests?seed=${seed}`)).json());
    // Session start, status query (308), one chunk (201).
    expect(log.requests.map((entry) => entry.method)).toEqual(["POST", "PUT", "PUT"]);
  });
});

describe("control routes", () => {
  it("POST /__reset forgets the posts and requests of one seed only", async () => {
    const seed = nextSeed();
    const other = nextSeed();
    await publish("facebook", contextFor("facebook", "single", seed), inputFor("facebook", seed));
    await publish("linkedin", contextFor("linkedin", "single", other), inputFor("linkedin", other));
    expect(await mockPosts(seed)).toHaveLength(1);

    const response = await fetch(`${MOCK_PLATFORM_URL}/__reset?seed=${seed}`, { method: "POST" });
    expect(await response.json()).toMatchObject({ ok: true, seed, cleared: { posts: 1 } });
    expect(await mockPosts(seed)).toHaveLength(0);
    expect(await mockPosts(other)).toHaveLength(1);

    expect((await fetch(`${MOCK_PLATFORM_URL}/__reset`, { method: "POST" })).status).toBe(400);
  });
});
