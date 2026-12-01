import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeAppUrl, parseAuthProviders } from "./env.client";

/** The module reads `process.env` when it is first evaluated, so each case loads a fresh copy. */
async function loadClientEnv(values: Record<string, string>) {
  for (const name of [
    "NEXT_PUBLIC_APP_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_AUTH_PROVIDERS",
  ]) {
    vi.stubEnv(name, values[name] ?? "");
  }
  vi.resetModules();
  const loaded = await import("./env.client");
  return loaded.clientEnv;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("clientEnv", () => {
  it("exposes the four public values", async () => {
    const clientEnv = await loadClientEnv({
      NEXT_PUBLIC_APP_URL: "https://app.example.com/",
      NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
      NEXT_PUBLIC_AUTH_PROVIDERS: "google, GitHub",
    });
    expect(clientEnv.NEXT_PUBLIC_APP_URL).toBe("https://app.example.com");
    expect(clientEnv.NEXT_PUBLIC_SUPABASE_URL).toBe("https://project.supabase.co");
    expect(clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe("sb_publishable_test");
    expect(clientEnv.NEXT_PUBLIC_AUTH_PROVIDERS).toEqual(["google", "github"]);
    expect(Object.keys(clientEnv).every((name) => name.startsWith("NEXT_PUBLIC_"))).toBe(true);
  });

  it("loads with nothing set, falls back for the app URL and throws only when a missing value is read", async () => {
    const clientEnv = await loadClientEnv({});
    expect(clientEnv.NEXT_PUBLIC_APP_URL).toBe("http://localhost:3000");
    expect(clientEnv.NEXT_PUBLIC_AUTH_PROVIDERS).toEqual([]);
    expect(() => clientEnv.NEXT_PUBLIC_SUPABASE_URL).toThrow(/NEXT_PUBLIC_SUPABASE_URL/);
    expect(() => clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toThrow(
      /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/,
    );
  });

  it("rejects an app URL that is not a bare origin", async () => {
    const clientEnv = await loadClientEnv({ NEXT_PUBLIC_APP_URL: "app.example.com" });
    expect(() => clientEnv.NEXT_PUBLIC_APP_URL).toThrow(/NEXT_PUBLIC_APP_URL/);
  });
});

describe("parseAuthProviders", () => {
  it.each([
    [undefined, []],
    [null, []],
    ["", []],
    [" , ,", []],
    ["google", ["google"]],
    ["google,github", ["google", "github"]],
    [" Google , GITHUB ,google ", ["google", "github"]],
  ])("%j -> %j", (value, expected) => {
    expect(parseAuthProviders(value)).toEqual(expected);
  });
});

describe("normalizeAppUrl", () => {
  it.each([
    ["http://localhost:3000", "http://localhost:3000"],
    ["https://app.example.com/", "https://app.example.com"],
    ["https://APP.example.com", "https://app.example.com"],
  ])("%s -> %s", (value, expected) => {
    expect(normalizeAppUrl(value)).toBe(expected);
  });

  it.each([
    "localhost:3000",
    "app.example.com",
    "https://app.example.com/path",
    "https://app.example.com/?a=1",
    "https://app.example.com/#x",
    "https://user:pass@app.example.com",
    "ftp://app.example.com",
    "javascript:alert(1)",
    "",
  ])("rejects %j", (value) => {
    expect(normalizeAppUrl(value)).toBeUndefined();
  });
});
