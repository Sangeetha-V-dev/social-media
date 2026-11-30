// @vitest-environment node
import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  deleteMetaUserData: vi.fn(),
  env: {
    NEXT_PUBLIC_APP_URL: "https://app.example",
    META_APP_SECRET: "fake-meta-app-secret" as string | undefined,
    INSTAGRAM_APP_SECRET: "fake-instagram-app-secret" as string | undefined,
  },
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/config/env", () => ({ env: mocks.env }));
vi.mock("@/features/accounts/worker", () => ({ deleteMetaUserData: mocks.deleteMetaUserData }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));

import { POST } from "./route";

const USER_ID = "17840000000000001";

/** Builds a `signed_request` the way Meta documents it: `<signature>.<payload>`, both base64url. */
function sign(payload: Record<string, unknown>, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${signature}.${encoded}`;
}

function post(body: string, contentType = "application/x-www-form-urlencoded") {
  return POST(
    new Request("https://app.example/api/webhooks/meta/data-deletion", {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    }),
  );
}

const payload = { algorithm: "HMAC-SHA256", user_id: USER_ID, issued_at: 1_796_000_000 };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.META_APP_SECRET = "fake-meta-app-secret";
  mocks.env.INSTAGRAM_APP_SECRET = "fake-instagram-app-secret";
  mocks.deleteMetaUserData.mockResolvedValue({ accounts: 1 });
});

describe("POST /api/webhooks/meta/data-deletion", () => {
  it.each([
    ["the Facebook app secret", "fake-meta-app-secret"],
    ["the Instagram app secret", "fake-instagram-app-secret"],
  ])("deletes the user's data for a request signed with %s and answers with url and confirmation_code", async (_l, secret) => {
    const response = await post(new URLSearchParams({ signed_request: sign(payload, secret) }).toString());

    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string; confirmation_code: string };
    expect(Object.keys(body).sort()).toEqual(["confirmation_code", "url"]);
    expect(body.confirmation_code).toMatch(/^[0-9a-f]{16}$/);
    expect(body.url).toBe(`https://app.example/data-deletion?code=${body.confirmation_code}`);
    expect(mocks.deleteMetaUserData).toHaveBeenCalledWith({ userId: USER_ID, confirmationCode: body.confirmation_code });
  });

  it("accepts a multipart form", async () => {
    const form = new FormData();
    form.set("signed_request", sign(payload, "fake-meta-app-secret"));
    const encoded = new Response(form);
    const response = await post(await encoded.text(), encoded.headers.get("content-type") ?? "");
    expect(response.status).toBe(200);
    expect(mocks.deleteMetaUserData).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a signature made with another secret", () => sign(payload, "attacker-secret")],
    [
      "a payload changed after signing",
      () => {
        const [signature] = sign(payload, "fake-meta-app-secret").split(".");
        const forged = Buffer.from(JSON.stringify({ ...payload, user_id: "999" })).toString("base64url");
        return `${signature}.${forged}`;
      },
    ],
    ["a truncated signature", () => sign(payload, "fake-meta-app-secret").slice(4)],
    ["another algorithm", () => sign({ ...payload, algorithm: "none" }, "fake-meta-app-secret")],
    ["no user id", () => sign({ algorithm: "HMAC-SHA256" }, "fake-meta-app-secret")],
    ["text that is not a signed request", () => "not-a-signed-request"],
  ])("answers 401 and deletes nothing for %s", async (_label, build) => {
    const response = await post(new URLSearchParams({ signed_request: build() }).toString());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "invalid_signed_request" });
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty body", ""],
    ["another field", "foo=bar"],
    ["JSON instead of a form", JSON.stringify({ signed_request: sign(payload, "fake-meta-app-secret") })],
  ])("answers 401 for %s", async (_label, body) => {
    const response = await post(body);
    expect(response.status).toBe(401);
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it("answers 413 for an oversized body", async () => {
    const response = await post(`signed_request=${"a".repeat(20_000)}`);
    expect(response.status).toBe(413);
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it("answers 413 from the declared size alone, before the body is read", async () => {
    const request = new Request("https://app.example/api/webhooks/meta/data-deletion", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "content-length": String(16 * 1024 + 1) },
      body: "signed_request=x",
    });
    const read = vi.spyOn(request, "text");

    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(read).not.toHaveBeenCalled();
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it("measures the body in bytes, not characters", async () => {
    // 6,000 characters of three bytes each: under the limit as characters, over it as bytes.
    const response = await post(`signed_request=${"€".repeat(6_000)}`);
    expect(response.status).toBe(413);
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it("answers 503 when no Meta app secret is configured", async () => {
    mocks.env.META_APP_SECRET = undefined;
    mocks.env.INSTAGRAM_APP_SECRET = undefined;
    const response = await post(new URLSearchParams({ signed_request: sign(payload, "fake-meta-app-secret") }).toString());
    expect(response.status).toBe(503);
    expect(mocks.deleteMetaUserData).not.toHaveBeenCalled();
  });

  it("answers 500 without a confirmation code when the deletion fails", async () => {
    mocks.deleteMetaUserData.mockRejectedValue(new Error("db down"));
    const response = await post(new URLSearchParams({ signed_request: sign(payload, "fake-meta-app-secret") }).toString());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "deletion_failed" });
  });

  it("never logs the signed request or the user id", async () => {
    const signedRequest = sign(payload, "fake-meta-app-secret");
    await post(new URLSearchParams({ signed_request: signedRequest }).toString());
    await post(new URLSearchParams({ signed_request: sign(payload, "attacker-secret") }).toString());
    const logged = JSON.stringify(
      (["debug", "info", "warn", "error"] as const).map((level) => mocks.logger[level].mock.calls),
    );
    expect(logged).not.toContain(signedRequest);
    expect(logged).not.toContain(USER_ID);
  });
});
