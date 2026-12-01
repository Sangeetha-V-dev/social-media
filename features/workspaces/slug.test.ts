import { describe, expect, it } from "vitest";

import { workspaceSlugSchema } from "@/lib/validations/common";

import { suggestWorkspaceSlug } from "./slug";

describe("suggestWorkspaceSlug", () => {
  it.each([
    ["Acme Inc.", "acme-inc"],
    ["  Globex   Corporation  ", "globex-corporation"],
    ["Café Zoë", "cafe-zoe"],
    ["R&D / Marketing_2026", "r-d-marketing-2026"],
    ["---Hello---World---", "hello-world"],
    ["UPPER lower 123", "upper-lower-123"],
  ])("turns %j into %j", (name, expected) => {
    expect(suggestWorkspaceSlug(name)).toBe(expected);
  });

  it("pads names that are too short", () => {
    expect(suggestWorkspaceSlug("AB")).toBe("ab-workspace");
    expect(suggestWorkspaceSlug("x")).toBe("x-workspace");
  });

  it("falls back when nothing usable is left", () => {
    expect(suggestWorkspaceSlug("")).toBe("workspace");
    expect(suggestWorkspaceSlug("!!!")).toBe("workspace");
    expect(suggestWorkspaceSlug("日本語")).toBe("workspace");
  });

  it("cuts long names to 40 characters without a trailing hyphen", () => {
    const slug = suggestWorkspaceSlug("a".repeat(39) + " b" + "c".repeat(30));
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("adds a suffix and still fits in 40 characters", () => {
    expect(suggestWorkspaceSlug("Acme Inc", "x7k2")).toBe("acme-inc-x7k2");
    const long = suggestWorkspaceSlug("a".repeat(60), "x7k2");
    expect(long).toHaveLength(40);
    expect(long.endsWith("-x7k2")).toBe(true);
  });

  it("always produces a slug the database accepts", () => {
    const names = ["", "A", "AB", "Acme", "é", "x".repeat(200), "a - b", "--", "Ünïcödé Ñame", "123"];
    for (const name of names) {
      expect(workspaceSlugSchema.safeParse(suggestWorkspaceSlug(name)).success).toBe(true);
      expect(workspaceSlugSchema.safeParse(suggestWorkspaceSlug(name, "ab12")).success).toBe(true);
    }
  });
});
