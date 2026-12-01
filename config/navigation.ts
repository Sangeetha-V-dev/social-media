import type { Route } from "next";
import {
  CalendarDays,
  ChartColumn,
  FileText,
  Images,
  Inbox,
  LayoutDashboard,
  MessageSquare,
  Settings,
  Share2,
  Sparkles,
  SquarePen,
  TrendingUp,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import type { WorkspaceRoutes } from "@/lib/constants/routes";
import { can, type Permission, type Role } from "@/lib/dal/permissions";

/**
 * The workspace navigation (docs/UI_UX_GUIDELINES.md section 5). One definition
 * shared by the sidebar, the mobile drawer, the bottom tab bar and, later, the
 * command palette.
 *
 * To add a section: add its id to NAV_ITEM_IDS and one entry to NAVIGATION.
 * An item is shown only to roles that hold `permission`
 * (docs/SECURITY_ARCHITECTURE.md section 4.1: hidden, not disabled). Hiding is a
 * convenience; every page checks the same permission again on the server.
 */

export const NAV_ITEM_IDS = [
  "dashboard",
  "create",
  "calendar",
  "posts",
  "inbox",
  "comments",
  "ai-studio",
  "automations",
  "analytics",
  "predictions",
  "media",
  "accounts",
  "team",
  "settings",
] as const;

export type NavItemId = (typeof NAV_ITEM_IDS)[number];

export type NavGroupId = "main" | "engage" | "grow" | "manage";

export type NavItem = {
  /** Also the first path segment after `/w/<slug>/`; used to mark the active item. */
  id: NavItemId;
  label: string;
  icon: LucideIcon;
  /** Builds the link from the typed route helpers. */
  href: (workspace: WorkspaceRoutes) => Route;
  /** Permission a role needs to see the item and to open the page. */
  permission: Permission;
};

export type NavGroup = {
  id: NavGroupId;
  /** `null` for the first group, which has no heading. */
  label: string | null;
  items: readonly NavItem[];
};

export const NAVIGATION: readonly NavGroup[] = [
  {
    id: "main",
    label: null,
    items: [
      {
        id: "dashboard",
        label: "Dashboard",
        icon: LayoutDashboard,
        href: (w) => w.dashboard(),
        permission: "workspace.read",
      },
      {
        id: "create",
        label: "Create",
        icon: SquarePen,
        href: (w) => w.create(),
        permission: "posts.create",
      },
      {
        id: "calendar",
        label: "Calendar",
        icon: CalendarDays,
        href: (w) => w.calendar(),
        permission: "workspace.read",
      },
      {
        id: "posts",
        label: "Posts",
        icon: FileText,
        href: (w) => w.posts(),
        permission: "workspace.read",
      },
    ],
  },
  {
    id: "engage",
    label: "Engage",
    items: [
      {
        id: "inbox",
        label: "Inbox",
        icon: Inbox,
        href: (w) => w.inbox(),
        permission: "engagement.read",
      },
      {
        id: "comments",
        label: "Comments",
        icon: MessageSquare,
        href: (w) => w.comments(),
        permission: "engagement.read",
      },
    ],
  },
  {
    id: "grow",
    label: "Grow",
    items: [
      {
        id: "ai-studio",
        label: "AI Studio",
        icon: Sparkles,
        href: (w) => w.aiStudio(),
        permission: "ai.use",
      },
      {
        id: "automations",
        label: "Automations",
        icon: Workflow,
        href: (w) => w.automations(),
        permission: "automations.manage",
      },
      {
        id: "analytics",
        label: "Analytics",
        icon: ChartColumn,
        href: (w) => w.analytics(),
        permission: "analytics.read",
      },
      {
        id: "predictions",
        label: "Predictions",
        icon: TrendingUp,
        href: (w) => w.predictions(),
        permission: "predictions.read",
      },
    ],
  },
  {
    id: "manage",
    label: "Manage",
    items: [
      {
        id: "media",
        label: "Media",
        icon: Images,
        href: (w) => w.media(),
        permission: "workspace.read",
      },
      {
        id: "accounts",
        label: "Accounts",
        icon: Share2,
        href: (w) => w.accounts(),
        permission: "accounts.read",
      },
      {
        id: "team",
        label: "Team",
        icon: Users,
        href: (w) => w.team(),
        permission: "workspace.read",
      },
      {
        id: "settings",
        label: "Settings",
        icon: Settings,
        href: (w) => w.settings.profile(),
        permission: "workspace.read",
      },
    ],
  },
];

/** Bottom tab bar below `md`, in order. "More" (the drawer) is added by the component. */
export const MOBILE_TAB_IDS = [
  "dashboard",
  "calendar",
  "create",
  "inbox",
] as const satisfies readonly NavItemId[];

/** The tab drawn as the round primary button in the centre of the bar. */
export const MOBILE_PRIMARY_TAB_ID: NavItemId = "create";

const ALL_ITEMS: readonly NavItem[] = NAVIGATION.flatMap((group) => group.items);

export function getNavItem(id: NavItemId): NavItem {
  const item = ALL_ITEMS.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`Unknown navigation item: ${id}`);
  return item;
}

/** Groups and items the role may see. Groups left without items are dropped. */
export function getVisibleNavigation(role: Role): NavGroup[] {
  return NAVIGATION.map((group) => ({
    ...group,
    items: group.items.filter((item) => can(role, item.permission)),
  })).filter((group) => group.items.length > 0);
}

/** Bottom-bar tabs the role may see, in bar order. */
export function getMobileTabs(role: Role): NavItem[] {
  return MOBILE_TAB_IDS.map(getNavItem).filter((item) => can(role, item.permission));
}

/**
 * True when `pathname` is the item's page or a page below it
 * (`/w/acme/posts/123` marks "posts").
 */
export function isNavItemActive(pathname: string, workspaceSlug: string, id: NavItemId): boolean {
  const base = `/w/${workspaceSlug}/${id}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** The item whose section contains `pathname`, if any. */
export function findActiveNavItem(pathname: string, workspaceSlug: string): NavItem | undefined {
  return ALL_ITEMS.find((item) => isNavItemActive(pathname, workspaceSlug, item.id));
}
