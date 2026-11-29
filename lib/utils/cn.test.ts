import { describe, expect, it } from "vitest";

import { cn } from "./cn";

describe("cn", () => {
  it("joins truthy class names and drops falsy ones", () => {
    expect(cn("a", false, null, undefined, "b", { c: true, d: false })).toBe("a b c");
  });

  it("lets a later Tailwind utility override an earlier conflicting one", () => {
    expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4");
    expect(cn("bg-surface", "bg-primary")).toBe("bg-primary");
  });

  it("treats the custom radius tokens as one conflict group", () => {
    expect(cn("rounded-control", "rounded-full")).toBe("rounded-full");
    expect(cn("rounded-full", "rounded-card")).toBe("rounded-card");
  });

  it("treats the custom shadow tokens as one conflict group", () => {
    expect(cn("shadow-card", "shadow-popover")).toBe("shadow-popover");
  });
});
