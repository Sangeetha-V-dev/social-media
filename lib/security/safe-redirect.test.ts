import { describe, expect, it } from "vitest";

import { isSafeRedirectPath, safeRedirectPath } from "./safe-redirect";

const FALLBACK = "/fallback";

describe("safeRedirectPath", () => {
  it.each([
    "/",
    "/dashboard",
    "/w/acme/posts",
    "/w/acme/posts?tab=scheduled&page=2",
    "/w/acme/posts#latest",
    "/w/acme/calendar?date=2025-06-15",
    "/search?q=a%20b",
    "/path/with.dots/and-dashes_and~tilde",
    "/login?next=/w/acme",
    "/a//b",
    "/@handle",
    "/%2F%2Fevil.example",
    "/redirect?to=https://evil.example",
  ])("keeps the safe path %j", (value) => {
    expect(safeRedirectPath(value, FALLBACK)).toBe(value);
    expect(isSafeRedirectPath(value)).toBe(true);
  });

  it.each([
    ["protocol-relative", "//evil.example"],
    ["protocol-relative with path", "//evil.example/login"],
    ["triple slash", "///evil.example"],
    ["slash backslash", "/\\evil.example"],
    ["slash backslash slash", "/\\/evil.example"],
    ["backslash later in the path", "/ok\\..\\evil"],
    ["backslash pair", "\\\\evil.example"],
    ["absolute https", "https://evil.example"],
    ["absolute http", "http://evil.example/path"],
    ["own origin as absolute URL", "http://localhost:3000/dashboard"],
    ["javascript scheme", "javascript:alert(1)"],
    ["data scheme", "data:text/html,<script>alert(1)</script>"],
    ["mailto scheme", "mailto:someone@example.com"],
    ["scheme without slashes", "https:evil.example"],
    ["relative without slash", "dashboard"],
    ["dot relative", "./dashboard"],
    ["parent relative", "../dashboard"],
    ["query only", "?next=/dashboard"],
    ["fragment only", "#top"],
    ["empty", ""],
    ["space first", " /dashboard"],
    ["tab before second slash", "/\t/evil.example"],
    ["newline before second slash", "/\n/evil.example"],
    ["carriage return", "/dashboard\r\nSet-Cookie: a=b"],
    ["null byte", "/dashboard\u0000"],
    ["leading tab", "\t/dashboard"],
    ["escape character", "/dash\u001bboard"],
    ["delete character", "/dash\u007fboard"],
    ["C1 control", "/dash\u0085board"],
    ["too long", `/${"a".repeat(3000)}`],
  ])("replaces %s with the fallback", (_name, value) => {
    expect(safeRedirectPath(value, FALLBACK)).toBe(FALLBACK);
    expect(isSafeRedirectPath(value)).toBe(false);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["number", 42],
    ["array (repeated query parameter)", ["/a", "/b"]],
    ["object", { toString: () => "/dashboard" }],
  ])("replaces a non-string (%s) with the fallback", (_name, value) => {
    expect(safeRedirectPath(value, FALLBACK)).toBe(FALLBACK);
  });

  it("falls back to / by default", () => {
    expect(safeRedirectPath("//evil.example")).toBe("/");
    expect(safeRedirectPath(undefined)).toBe("/");
  });
});
