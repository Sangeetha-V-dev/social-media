// @vitest-environment node
import { describe, expect, it } from "vitest";

import { buildCsp, cspDirectives } from "./csp";

const base = { supabaseUrl: "https://abc.supabase.co", isDev: false, allowInlineScripts: true };

function sources(options: Parameters<typeof cspDirectives>[0], directive: string): string[] {
  const found = cspDirectives(options).find(([name]) => name === directive);
  if (!found) throw new Error(`Directive ${directive} is missing`);
  return found[1];
}

describe("buildCsp", () => {
  it("locks down everything that does not need to be open", () => {
    const csp = buildCsp(base);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it("never allows eval or foreign script origins in production", () => {
    const script = sources(base, "script-src");
    expect(script).toEqual(["'self'", "'unsafe-inline'"]);
    expect(script).not.toContain("'unsafe-eval'");
    expect(script.some((source) => source.startsWith("http"))).toBe(false);
  });

  it("allows eval only in development", () => {
    expect(sources({ ...base, isDev: true }, "script-src")).toContain("'unsafe-eval'");
  });

  it("uses hashes instead of 'unsafe-inline' in the strict variant", () => {
    const script = sources(
      { ...base, allowInlineScripts: false, inlineScriptHashes: ["'sha256-abc='"] },
      "script-src",
    );
    expect(script).toEqual(["'self'", "'sha256-abc='"]);
  });

  it("does not list hashes next to 'unsafe-inline', which would switch it off", () => {
    const script = sources({ ...base, inlineScriptHashes: ["'sha256-abc='"] }, "script-src");
    expect(script).not.toContain("'sha256-abc='");
  });

  it("lets the browser reach Supabase over https and wss, and nothing else", () => {
    expect(sources(base, "connect-src")).toEqual([
      "'self'",
      "https://abc.supabase.co",
      "wss://abc.supabase.co",
    ]);
  });

  it("uses ws for a local http Supabase URL and keeps the port", () => {
    const connect = sources({ ...base, supabaseUrl: "http://127.0.0.1:54321" }, "connect-src");
    expect(connect).toContain("http://127.0.0.1:54321");
    expect(connect).toContain("ws://127.0.0.1:54321");
  });

  it.each([undefined, "", "not a url", "javascript:alert(1)", "ftp://example.com"])(
    "ignores an unusable Supabase URL (%s)",
    (supabaseUrl) => {
      expect(sources({ ...base, supabaseUrl }, "connect-src")).toEqual(["'self'"]);
    },
  );

  it("adds upgrade-insecure-requests only when asked", () => {
    expect(buildCsp(base)).not.toContain("upgrade-insecure-requests");
    expect(buildCsp({ ...base, upgradeInsecureRequests: true })).toMatch(/; upgrade-insecure-requests$/);
  });

  it("produces a single-line header value", () => {
    expect(buildCsp(base)).not.toMatch(/[\r\n]/);
  });
});
