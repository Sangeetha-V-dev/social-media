import { describe, expect, it } from "vitest";

import {
  PLATFORM_IDS,
  PLATFORMS,
  getPlatform,
  isPlatformEnabled,
  isPlatformId,
  listEnabledPlatforms,
  parseEnabledPlatforms,
} from "./platforms";

describe("platform registry", () => {
  it("lists the ten platforms with a name and a tier", () => {
    expect([...PLATFORM_IDS]).toEqual([
      "facebook",
      "instagram",
      "linkedin",
      "youtube",
      "threads",
      "x",
      "pinterest",
      "telegram",
      "whatsapp",
      "reddit",
    ]);
    expect(Object.keys(PLATFORMS).sort()).toEqual([...PLATFORM_IDS].sort());
    for (const id of PLATFORM_IDS) {
      expect(PLATFORMS[id].id).toBe(id);
      expect(PLATFORMS[id].displayName.length).toBeGreaterThan(0);
      expect([1, 2, 3]).toContain(PLATFORMS[id].tier);
    }
  });

  it.each([
    ["facebook", "Facebook", 1],
    ["instagram", "Instagram", 1],
    ["linkedin", "LinkedIn", 1],
    ["youtube", "YouTube", 1],
    ["threads", "Threads", 2],
    ["x", "X", 2],
    ["pinterest", "Pinterest", 2],
    ["telegram", "Telegram", 2],
    ["whatsapp", "WhatsApp", 3],
    ["reddit", "Reddit", 3],
  ] as const)("%s is %s, tier %d", (id, displayName, tier) => {
    expect(getPlatform(id)).toEqual({ id, displayName, tier });
  });

  it("isPlatformId", () => {
    expect(isPlatformId("x")).toBe(true);
    expect(isPlatformId("twitter")).toBe(false);
    expect(isPlatformId("Facebook")).toBe(false);
    expect(isPlatformId(undefined)).toBe(false);
  });
});

describe("ENABLED_PLATFORMS", () => {
  it.each([
    [undefined, [], []],
    [null, [], []],
    ["", [], []],
    ["facebook,instagram,linkedin,youtube", ["facebook", "instagram", "linkedin", "youtube"], []],
    [" YouTube , facebook,,facebook ", ["facebook", "youtube"], []],
    ["facebook,myspace,tiktok,myspace", ["facebook"], ["myspace", "tiktok"]],
  ])("parseEnabledPlatforms(%j)", (raw, platforms, unknown) => {
    expect(parseEnabledPlatforms(raw)).toEqual({ platforms, unknown });
  });

  it("isPlatformEnabled is driven by the enabled list", () => {
    const { platforms } = parseEnabledPlatforms("facebook,youtube");
    expect(isPlatformEnabled("facebook", platforms)).toBe(true);
    expect(isPlatformEnabled("youtube", platforms)).toBe(true);
    expect(isPlatformEnabled("instagram", platforms)).toBe(false);
    expect(isPlatformEnabled("reddit", platforms)).toBe(false);
    expect(isPlatformEnabled("facebook", [])).toBe(false);
  });

  it("listEnabledPlatforms returns definitions in registry order", () => {
    expect(listEnabledPlatforms(["x", "facebook"]).map((platform) => platform.displayName)).toEqual([
      "Facebook",
      "X",
    ]);
    expect(listEnabledPlatforms([])).toEqual([]);
  });
});
