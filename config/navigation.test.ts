import { describe, expect, it } from "vitest";

import { routes } from "@/lib/constants/routes";
import { PERMISSION_MATRIX, ROLES, type Role } from "@/lib/dal/permissions";

import {
  findActiveNavItem,
  getMobileTabs,
  getNavItem,
  getVisibleNavigation,
  isNavItemActive,
  NAV_ITEM_IDS,
  NAVIGATION,
  type NavItemId,
} from "./navigation";

const visibleIds = (role: Role): NavItemId[] =>
  getVisibleNavigation(role).flatMap((group) => group.items.map((item) => item.id));

describe("NAVIGATION", () => {
  it("has the four groups of the guidelines, in order", () => {
    expect(NAVIGATION.map((group) => [group.id, group.label])).toEqual([
      ["main", null],
      ["engage", "Engage"],
      ["grow", "Grow"],
      ["manage", "Manage"],
    ]);
  });

  it("lists every item id exactly once", () => {
    const ids = NAVIGATION.flatMap((group) => group.items.map((item) => item.id));
    expect([...ids].sort()).toEqual([...NAV_ITEM_IDS].sort());
  });

  it("builds each link under the workspace, starting with the item id", () => {
    const workspace = routes.workspace("acme");
    for (const id of NAV_ITEM_IDS) {
      expect(getNavItem(id).href(workspace)).toMatch(new RegExp(`^/w/acme/${id}(/|$)`));
    }
  });
});

describe("getVisibleNavigation", () => {
  it.each(ROLES)("shows %s exactly the items its permissions allow", (role) => {
    const expected = NAVIGATION.flatMap((group) => group.items)
      .filter((item) => PERMISSION_MATRIX[item.permission].includes(role))
      .map((item) => item.id);
    expect(visibleIds(role)).toEqual(expected);
  });

  it("shows owners and admins everything", () => {
    expect(visibleIds("owner")).toEqual(NAVIGATION.flatMap((g) => g.items.map((i) => i.id)));
    expect(visibleIds("admin")).toEqual(visibleIds("owner"));
  });

  it("hides automations from editors", () => {
    expect(visibleIds("editor")).not.toContain("automations");
    expect(visibleIds("editor")).toEqual(expect.arrayContaining(["create", "ai-studio"]));
  });

  it("hides automations from contributors but keeps create and AI Studio", () => {
    expect(visibleIds("contributor")).not.toContain("automations");
    expect(visibleIds("contributor")).toEqual(expect.arrayContaining(["create", "ai-studio"]));
  });

  it("hides create, AI Studio and automations from viewers", () => {
    expect(visibleIds("viewer")).toEqual([
      "dashboard",
      "calendar",
      "posts",
      "inbox",
      "comments",
      "analytics",
      "predictions",
      "media",
      "accounts",
      "team",
      "settings",
    ]);
  });

  it("never returns an empty group", () => {
    for (const role of ROLES) {
      for (const group of getVisibleNavigation(role)) expect(group.items.length).toBeGreaterThan(0);
    }
  });
});

describe("getMobileTabs", () => {
  it("gives authors the four tabs in bar order", () => {
    expect(getMobileTabs("contributor").map((tab) => tab.id)).toEqual([
      "dashboard",
      "calendar",
      "create",
      "inbox",
    ]);
  });

  it("leaves Create out for viewers", () => {
    expect(getMobileTabs("viewer").map((tab) => tab.id)).toEqual(["dashboard", "calendar", "inbox"]);
  });
});

describe("isNavItemActive", () => {
  it("matches the section page and pages below it", () => {
    expect(isNavItemActive("/w/acme/posts", "acme", "posts")).toBe(true);
    expect(isNavItemActive("/w/acme/posts/123/edit", "acme", "posts")).toBe(true);
    expect(isNavItemActive("/w/acme/settings/billing", "acme", "settings")).toBe(true);
  });

  it("does not match another section, a longer name or another workspace", () => {
    expect(isNavItemActive("/w/acme/posts", "acme", "dashboard")).toBe(false);
    expect(isNavItemActive("/w/acme/posts-archive", "acme", "posts")).toBe(false);
    expect(isNavItemActive("/w/globex/posts", "acme", "posts")).toBe(false);
  });

  it("finds the active item, or nothing outside the navigation", () => {
    expect(findActiveNavItem("/w/acme/ai-studio", "acme")?.label).toBe("AI Studio");
    expect(findActiveNavItem("/w/acme/notifications", "acme")).toBeUndefined();
  });
});
