// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";

import { constantTimeEqual, verifyCronRequest } from "./cron-auth";

const CURRENT = "c".repeat(64);
const PREVIOUS = "p".repeat(64);

function cronRequest(authorization?: string, method = "POST"): Request {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new Request("http://localhost:3000/api/cron/publish", { method, headers });
}

describe("verifyCronRequest", () => {
  const secrets = { current: CURRENT, previous: PREVIOUS };

  it("accepts the current secret (POST from pg_net and GET from Vercel Cron)", () => {
    expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT}`), secrets)).toBe(true);
    expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT}`, "GET"), secrets)).toBe(true);
  });

  it("accepts the previous secret during rotation", () => {
    expect(verifyCronRequest(cronRequest(`Bearer ${PREVIOUS}`), secrets)).toBe(true);
  });

  it("stops accepting the previous secret once it is removed", () => {
    expect(verifyCronRequest(cronRequest(`Bearer ${PREVIOUS}`), { current: CURRENT })).toBe(false);
    expect(
      verifyCronRequest(cronRequest(`Bearer ${PREVIOUS}`), { current: CURRENT, previous: undefined }),
    ).toBe(false);
  });

  it("rejects a wrong secret of the same length", () => {
    expect(verifyCronRequest(cronRequest(`Bearer ${"x".repeat(64)}`), secrets)).toBe(false);
    expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT.slice(0, -1)}d`), secrets)).toBe(false);
  });

  it.each([
    ["shorter", CURRENT.slice(0, 10)],
    ["one character short", CURRENT.slice(0, -1)],
    ["longer", `${CURRENT}c`],
    ["much longer", CURRENT.repeat(20)],
    ["single character", "c"],
  ])("rejects a secret of a different length without throwing (%s)", (_name, presented) => {
    expect(verifyCronRequest(cronRequest(`Bearer ${presented}`), secrets)).toBe(false);
  });

  it("rejects a missing header", () => {
    expect(verifyCronRequest(cronRequest(), secrets)).toBe(false);
  });

  it.each([
    ["empty", ""],
    ["no scheme", CURRENT],
    ["scheme only", "Bearer"],
    ["scheme and space only", "Bearer "],
    ["other scheme", `Basic ${CURRENT}`],
    ["lower-case scheme", `bearer ${CURRENT}`],
    ["two spaces", `Bearer  ${CURRENT}`],
    ["secret with suffix", `Bearer ${CURRENT} extra`],
  ])("rejects a malformed header (%s)", (_name, header) => {
    expect(verifyCronRequest(cronRequest(header), secrets)).toBe(false);
  });

  it("rejects everything when no secret is configured", () => {
    expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT}`), { current: undefined })).toBe(false);
    expect(verifyCronRequest(cronRequest("Bearer undefined"), { current: undefined })).toBe(false);
    expect(verifyCronRequest(cronRequest("Bearer "), { current: "", previous: "" })).toBe(false);
    expect(verifyCronRequest(cronRequest(), { current: undefined })).toBe(false);
  });

  describe("with secrets from the environment", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      resetEnvCache();
    });

    function stub(values: Record<string, string>): void {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
      vi.stubEnv("CRON_SECRET", "");
      vi.stubEnv("CRON_SECRET_PREVIOUS", "");
      for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
      resetEnvCache();
    }

    it("reads CRON_SECRET and CRON_SECRET_PREVIOUS", () => {
      stub({ CRON_SECRET: CURRENT, CRON_SECRET_PREVIOUS: PREVIOUS });
      expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT}`))).toBe(true);
      expect(verifyCronRequest(cronRequest(`Bearer ${PREVIOUS}`))).toBe(true);
      expect(verifyCronRequest(cronRequest(`Bearer ${"x".repeat(64)}`))).toBe(false);
      expect(verifyCronRequest(cronRequest())).toBe(false);
    });

    it("rejects every request when CRON_SECRET is not set", () => {
      stub({});
      expect(verifyCronRequest(cronRequest(`Bearer ${CURRENT}`))).toBe(false);
      expect(verifyCronRequest(cronRequest("Bearer "))).toBe(false);
    });
  });
});

describe("constantTimeEqual", () => {
  it("compares values of equal and different lengths", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("", "a")).toBe(false);
    expect(constantTimeEqual("ñ", "ñ")).toBe(true);
  });
});
