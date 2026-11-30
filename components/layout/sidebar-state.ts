/**
 * The collapsed state of the desktop sidebar lives in a cookie so the server
 * renders the right width on the first paint (docs/UI_UX_GUIDELINES.md section 5).
 * Plain module (no "use client") so the server layout can read the same names.
 */
export const SIDEBAR_COLLAPSED_COOKIE = "sidebar_collapsed";

const ONE_YEAR_SECONDS = 31_536_000;

/** Anything other than "1" means expanded, which is the default. */
export function parseSidebarCollapsed(value: string | undefined): boolean {
  return value === "1";
}

/** `document.cookie` string that stores the choice for one year. */
export function serializeSidebarCollapsed(collapsed: boolean): string {
  return `${SIDEBAR_COLLAPSED_COOKIE}=${collapsed ? "1" : "0"}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
}
