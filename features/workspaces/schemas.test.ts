import { describe, expect, it } from "vitest";

import { createWorkspaceSchema, deleteWorkspaceSchema, updateWorkspaceSchema } from "./schemas";

describe("createWorkspaceSchema", () => {
  it("trims the name and accepts a valid slug and time zone", () => {
    const parsed = createWorkspaceSchema.parse({
      name: "  Acme Inc  ",
      slug: "acme-inc",
      timezone: "Europe/London",
    });
    expect(parsed).toEqual({ name: "Acme Inc", slug: "acme-inc", timezone: "Europe/London" });
  });

  it("treats a missing or empty slug as not chosen", () => {
    expect(createWorkspaceSchema.parse({ name: "Acme", timezone: "UTC" }).slug).toBeUndefined();
    expect(createWorkspaceSchema.parse({ name: "Acme", slug: "  ", timezone: "UTC" }).slug).toBeUndefined();
  });

  it.each([
    ["a name that is too short", { name: "A", slug: "acme", timezone: "UTC" }, "name"],
    ["a name that is too long", { name: "x".repeat(81), slug: "acme", timezone: "UTC" }, "name"],
    ["a name of spaces", { name: "    ", slug: "acme", timezone: "UTC" }, "name"],
    ["an upper-case slug", { name: "Acme", slug: "Acme", timezone: "UTC" }, "slug"],
    ["a slug with a slash", { name: "Acme", slug: "acme/evil", timezone: "UTC" }, "slug"],
    ["a slug that is too short", { name: "Acme", slug: "ab", timezone: "UTC" }, "slug"],
    ["an unknown time zone", { name: "Acme", slug: "acme", timezone: "Mars/Olympus" }, "timezone"],
    ["a fixed offset", { name: "Acme", slug: "acme", timezone: "+05:30" }, "timezone"],
    ["a missing time zone", { name: "Acme", slug: "acme" }, "timezone"],
    ["a number as name", { name: 42, slug: "acme", timezone: "UTC" }, "name"],
  ])("refuses %s", (_label, input, field) => {
    const parsed = createWorkspaceSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0]?.path[0]).toBe(field);
  });
});

describe("updateWorkspaceSchema", () => {
  const valid = {
    workspaceSlug: "acme",
    name: "Acme Inc",
    timezone: "America/New_York",
    approvalRequired: true,
  };

  it("accepts the form values, with the logo left out, set or removed", () => {
    expect(updateWorkspaceSchema.parse(valid).logoPath).toBeUndefined();
    expect(updateWorkspaceSchema.parse({ ...valid, logoPath: null }).logoPath).toBeNull();
    expect(
      updateWorkspaceSchema.parse({ ...valid, logoPath: "aaaaaaaa-0000-4000-8000-000000000001/logo.png" })
        .logoPath,
    ).toBe("aaaaaaaa-0000-4000-8000-000000000001/logo.png");
  });

  it.each([
    ["a text flag", { ...valid, approvalRequired: "yes" }],
    ["a missing flag", { ...valid, approvalRequired: undefined }],
    ["a path that climbs out of the folder", { ...valid, logoPath: "a/../../other/logo.png" }],
    ["an absolute URL as path", { ...valid, logoPath: "https://evil.example/x.png" }],
    ["a path that starts with a slash", { ...valid, logoPath: "/etc/passwd" }],
    ["a bad workspace slug", { ...valid, workspaceSlug: "../globex" }],
  ])("refuses %s", (_label, input) => {
    expect(updateWorkspaceSchema.safeParse(input).success).toBe(false);
  });
});

describe("deleteWorkspaceSchema", () => {
  it("needs the slug and the typed name", () => {
    expect(deleteWorkspaceSchema.safeParse({ workspaceSlug: "acme", confirmName: "Acme Inc" }).success).toBe(true);
    expect(deleteWorkspaceSchema.safeParse({ workspaceSlug: "acme" }).success).toBe(false);
    expect(deleteWorkspaceSchema.safeParse({ workspaceSlug: "acme", confirmName: 1 }).success).toBe(false);
  });
});
