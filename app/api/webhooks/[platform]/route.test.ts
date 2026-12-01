import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeEngagementDb } from "@/features/engagement/testing/fake-db";
import { installSocialTestEnv, TEST_ENV } from "@/lib/social/testing/test-env";
import { getYouTubePushSecret } from "@/lib/social/youtube";

import { GET, POST } from "./route";

const holder = vi.hoisted(() => ({
  db: undefined as unknown as { asClient(): unknown },
  after: [] as Array<() => unknown>,
}));

vi.mock("next/server", () => ({
  after: (callback: () => unknown) => {
    holder.after.push(callback);
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => holder.db.asClient() }));
vi.mock("@/lib/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
  return { logger };
});

installSocialTestEnv();

const WORKSPACE = "aaaaaaaa-0000-4000-8000-000000000001";
const META_SECRET = TEST_ENV.META_APP_SECRET ?? "";

let db: FakeEngagementDb;

const fixture = (platform: string, name: string): unknown =>
  JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", platform, `${name}.json`), "utf8"));

const metaSignature = (body: string, secret = META_SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

const context = (platform: string) =>
  ({ params: Promise.resolve({ platform }) }) as unknown as RouteContext<"/api/webhooks/[platform]">;

function post(platform: string, body: string, headers: Record<string, string> = {}) {
  return POST(
    new Request(`https://app.example.test/api/webhooks/${platform}`, { method: "POST", body, headers }),
    context(platform),
  );
}

function get(platform: string, query: Record<string, string>) {
  const url = new URL(`https://app.example.test/api/webhooks/${platform}`);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return GET(new Request(url), context(platform));
}

async function runAfter() {
  const callbacks = holder.after.splice(0);
  for (const callback of callbacks) await callback();
  return callbacks.length;
}

function seedAccount(platform: string, externalAccountId: string) {
  return db.seed("social_accounts", {
    workspace_id: WORKSPACE,
    platform,
    external_account_id: externalAccountId,
    status: "active",
    capabilities: {},
  });
}

beforeEach(() => {
  db = new FakeEngagementDb();
  holder.db = db;
  holder.after.length = 0;
});

describe("POST /api/webhooks/[platform]", () => {
  const body = JSON.stringify(fixture("facebook", "webhook-feed-comment"));

  it("stores a correctly signed delivery, answers 200 at once and processes it afterwards", async () => {
    seedAccount("facebook", "100000000000001");

    const response = await post("facebook", body, { "X-Hub-Signature-256": metaSignature(body) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true });
    // Stored before the answer; nothing processed yet.
    expect(db.rows("webhook_events")).toHaveLength(2);
    expect(db.rows("webhook_events").every((row) => row.status === "received")).toBe(true);
    expect(db.rows("comments")).toHaveLength(0);

    expect(await runAfter()).toBe(1);

    expect(db.rows("comments")).toHaveLength(1);
    expect(db.rows("comments")[0]).toMatchObject({ workspace_id: WORKSPACE, body: "Is this gluten free? é" });
    expect(db.rows("webhook_events").every((row) => row.status === "processed")).toBe(true);
  });

  it.each([
    ["a signature made with another secret", () => ({ "X-Hub-Signature-256": metaSignature(body, "wrong-secret") })],
    ["a signature of a different body", () => ({ "X-Hub-Signature-256": metaSignature(`${body} `) })],
    ["no signature header", () => ({})],
    ["a malformed signature", () => ({ "X-Hub-Signature-256": "sha256=zz" })],
    ["the wrong algorithm", () => ({ "X-Hub-Signature-256": metaSignature(body).replace("sha256=", "sha1=") })],
  ])("answers 401 and stores nothing for %s", async (_label, headers) => {
    seedAccount("facebook", "100000000000001");

    const response = await post("facebook", body, headers());

    expect(response.status).toBe(401);
    expect(db.rows("webhook_events")).toHaveLength(0);
    expect(db.rows("comments")).toHaveLength(0);
    expect(holder.after).toHaveLength(0);
  });

  it("answers 401 when the body was changed after signing", async () => {
    const response = await post("facebook", body.replace("gluten", "sugar"), {
      "X-Hub-Signature-256": metaSignature(body),
    });

    expect(response.status).toBe(401);
    expect(db.rows("webhook_events")).toHaveLength(0);
  });

  it("acknowledges a duplicate delivery with 200 and keeps one row per event", async () => {
    seedAccount("facebook", "100000000000001");
    const headers = { "X-Hub-Signature-256": metaSignature(body) };

    const first = await post("facebook", body, headers);
    await runAfter();
    const second = await post("facebook", body, headers);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(db.rows("webhook_events")).toHaveLength(2);
    // Nothing new was stored, so nothing is processed a second time.
    expect(holder.after).toHaveLength(0);
    expect(db.rows("comments")).toHaveLength(1);
  });

  it("verifies the signature over the bytes as sent, not over re-serialised JSON", async () => {
    // Meta sends non-ASCII characters as \u escapes and signs that form.
    const escaped = body.replace("é", "\\u00e9");
    expect(escaped).not.toBe(body);

    const response = await post("facebook", escaped, { "X-Hub-Signature-256": metaSignature(escaped) });

    expect(response.status).toBe(200);
    expect(db.rows("webhook_events")).toHaveLength(2);
  });

  it("stores a verified delivery without usable events once, as ignored", async () => {
    const empty = JSON.stringify({ object: "page", entry: [] });
    const headers = { "X-Hub-Signature-256": metaSignature(empty) };

    expect((await post("facebook", empty, headers)).status).toBe(200);
    expect((await post("facebook", empty, headers)).status).toBe(200);

    expect(db.rows("webhook_events")).toHaveLength(1);
    expect(db.rows("webhook_events")[0]?.status).toBe("ignored");
    expect(holder.after).toHaveLength(0);
  });

  it("ignores an event for an account nobody connected", async () => {
    const response = await post("facebook", body, { "X-Hub-Signature-256": metaSignature(body) });
    await runAfter();

    expect(response.status).toBe(200);
    expect(db.rows("comments")).toHaveLength(0);
    expect(db.rows("webhook_events").every((row) => row.status === "ignored")).toBe(true);
  });

  it("accepts an Instagram delivery signed with the Instagram app secret", async () => {
    seedAccount("instagram", "17840000000000001");
    const instagram = JSON.stringify(fixture("instagram", "webhook-comment"));

    const response = await post("instagram", instagram, {
      "X-Hub-Signature-256": metaSignature(instagram, TEST_ENV.INSTAGRAM_APP_SECRET),
    });
    await runAfter();

    expect(response.status).toBe(200);
    expect(db.rows("comments")[0]).toMatchObject({ platform: "instagram", body: "Where is your shop?" });
  });

  it("accepts a LinkedIn delivery with LinkedIn's own signature scheme and rejects a Meta-style one", async () => {
    const linkedin = JSON.stringify(fixture("linkedin", "webhook-notification"));
    const secret = TEST_ENV.LINKEDIN_CLIENT_SECRET ?? "";
    const signature = createHmac("sha256", secret).update(`hmacsha256=${linkedin}`, "utf8").digest("hex");

    expect((await post("linkedin", linkedin, { "X-LI-Signature": signature })).status).toBe(200);
    expect(db.rows("webhook_events")).toHaveLength(2);

    const rejected = await post("linkedin", linkedin, { "X-Hub-Signature-256": metaSignature(linkedin, secret) });
    expect(rejected.status).toBe(401);
  });

  it("accepts a signed YouTube push (XML) and ignores it: comments are polled", async () => {
    seedAccount("youtube", "UCfake0000000000000000001");
    const push = fixture("youtube", "push-notification") as { body: string };
    const signature = `sha1=${createHmac("sha1", getYouTubePushSecret() ?? "").update(push.body, "utf8").digest("hex")}`;

    const response = await post("youtube", push.body, { "X-Hub-Signature": signature });
    await runAfter();

    expect(response.status).toBe(200);
    expect(db.rows("webhook_events")).toHaveLength(1);
    expect(db.rows("webhook_events")[0]?.status).toBe("ignored");
    expect((await post("youtube", push.body, { "X-Hub-Signature": "sha1=" + "0".repeat(40) })).status).toBe(401);
  });

  it.each(["myspace", "threads", "FACEBOOK", "..", ""])("answers 404 for the unknown platform %j", async (platform) => {
    const response = await post(platform, body, { "X-Hub-Signature-256": metaSignature(body) });

    expect(response.status).toBe(404);
    expect(db.rows("webhook_events")).toHaveLength(0);
  });

  it("answers 404 for a platform that is switched off, even with a valid signature", async () => {
    vi.stubEnv("ENABLED_PLATFORMS", "instagram,youtube");
    const { resetEnvCache } = await import("@/config/env");
    resetEnvCache();

    const response = await post("facebook", body, { "X-Hub-Signature-256": metaSignature(body) });

    expect(response.status).toBe(404);
    expect(db.rows("webhook_events")).toHaveLength(0);
  });

  it("answers 413 from the declared size alone, before the body is read or the signature is checked", async () => {
    const request = new Request("https://app.example.test/api/webhooks/facebook", {
      method: "POST",
      body,
      headers: { "X-Hub-Signature-256": metaSignature(body), "content-length": "2000001" },
    });
    const read = vi.spyOn(request, "text");

    const response = await POST(request, context("facebook"));

    expect(response.status).toBe(413);
    expect(read).not.toHaveBeenCalled();
    expect(db.rows("webhook_events")).toHaveLength(0);
  });

  it("still answers 413 after reading when the declared size was understated", async () => {
    const huge = "x".repeat(2_000_001);
    const request = new Request("https://app.example.test/api/webhooks/facebook", {
      method: "POST",
      body: huge,
      headers: { "X-Hub-Signature-256": metaSignature(huge), "content-length": "10" },
    });

    const response = await POST(request, context("facebook"));

    expect(response.status).toBe(413);
    expect(db.rows("webhook_events")).toHaveLength(0);
  });

  it("answers 503 when the delivery could not be stored, so the platform sends it again", async () => {
    db.failNext.set("webhook_events:upsert", "connection lost");

    const response = await post("facebook", body, { "X-Hub-Signature-256": metaSignature(body) });

    expect(response.status).toBe(503);
    expect(holder.after).toHaveLength(0);
  });
});

describe("GET /api/webhooks/[platform] (subscription handshake)", () => {
  const meta = { "hub.mode": "subscribe", "hub.challenge": "1158201444", "hub.verify_token": "fake-verify-token" };

  it.each(["facebook", "instagram"])("echoes the challenge for %s when the verify token matches", async (platform) => {
    const response = await get(platform, meta);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("1158201444");
    expect(response.headers.get("content-type")).toContain("text/plain");
  });

  it.each([
    ["a wrong verify token", { ...meta, "hub.verify_token": "guess" }],
    ["no verify token", { "hub.mode": "subscribe", "hub.challenge": "1" }],
    ["another mode", { ...meta, "hub.mode": "unsubscribe" }],
    ["no parameters", {}],
  ])("answers 403 without echoing anything for %s", async (_label, query) => {
    const response = await get("facebook", query);

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("1158201444");
  });

  it("answers the LinkedIn challenge with the HMAC of the code", async () => {
    const response = await get("linkedin", { challengeCode: "abc-123" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      challengeCode: "abc-123",
      challengeResponse: createHmac("sha256", TEST_ENV.LINKEDIN_CLIENT_SECRET ?? "").update("abc-123").digest("hex"),
    });
    expect((await get("linkedin", {})).status).toBe(403);
  });

  it("never signs a challenge that could pass as a delivery signature", async () => {
    // Deliveries are signed over "hmacsha256=" + body with the same secret.
    const body = JSON.stringify({ type: "x", notifications: [] });
    const oracle = await get("linkedin", { challengeCode: `hmacsha256=${body}` });

    expect(oracle.status).toBe(403);
    for (const challengeCode of ["a=b", "with space", "{}", "x".repeat(129)]) {
      expect((await get("linkedin", { challengeCode })).status).toBe(403);
    }
  });

  it("confirms a YouTube subscription only for a connected channel and its own topic", async () => {
    seedAccount("youtube", "UCfake0000000000000000001");
    const topic = (channel: string) => `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${channel}`;
    const query = { "hub.mode": "subscribe", "hub.challenge": "yt-challenge", "hub.topic": topic("UCfake0000000000000000001") };

    const confirmed = await get("youtube", query);
    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toBe("yt-challenge");

    expect((await get("youtube", { ...query, "hub.topic": topic("UCsomeoneElse000000000001") })).status).toBe(403);
    expect((await get("youtube", { ...query, "hub.topic": "https://evil.test/?channel_id=UCfake0000000000000000001" })).status).toBe(403);
    expect((await get("youtube", { "hub.mode": "subscribe", "hub.challenge": "x" })).status).toBe(403);
    // Nobody can switch the push of a connected channel off; a channel that is gone can be released.
    expect((await get("youtube", { ...query, "hub.mode": "unsubscribe" })).status).toBe(403);
    const gone = { ...query, "hub.mode": "unsubscribe", "hub.topic": topic("UCsomeoneElse000000000001") };
    expect((await get("youtube", gone)).status).toBe(200);
  });

  it.each(["myspace", "threads"])("answers 404 for the unknown platform %s", async (platform) => {
    expect((await get(platform, meta)).status).toBe(404);
  });
});
