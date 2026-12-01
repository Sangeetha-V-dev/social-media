/**
 * Workspace slug suggestion. Pure and client-safe: the onboarding form uses it while the
 * user types, and the server uses it when no slug is sent.
 *
 * The result always satisfies the `workspaces.slug` rule `^[a-z0-9-]{3,40}$`.
 */

export const WORKSPACE_SLUG_MIN_LENGTH = 3;
export const WORKSPACE_SLUG_MAX_LENGTH = 40;

const FALLBACK_SLUG = "workspace";

// Combining diacritical marks (U+0300 to U+036F) left behind by NFKD: "é" becomes "e" plus a mark.
const COMBINING_MARKS = new RegExp(
  `[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]+`,
  "g",
);

function normalise(value: string): string {
  return value
    .normalize("NFKD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Turns a workspace name into a slug: lower-case ASCII letters, digits and single hyphens.
 *
 * @param name   What the user typed, for example "Acme Inc."  -> "acme-inc"
 * @param suffix Optional ending used to get past a taken slug, for example "x7k2" -> "acme-inc-x7k2"
 */
export function suggestWorkspaceSlug(name: string, suffix?: string): string {
  let base = normalise(name);
  const ending = suffix ? normalise(suffix).slice(0, 12) : "";

  if (base.length === 0) base = FALLBACK_SLUG;

  if (ending) {
    const room = WORKSPACE_SLUG_MAX_LENGTH - ending.length - 1;
    base = `${base.slice(0, room).replace(/-+$/g, "")}-${ending}`;
  } else {
    base = base.slice(0, WORKSPACE_SLUG_MAX_LENGTH).replace(/-+$/g, "");
  }

  // Short names ("AB") are padded so the suggestion is always usable.
  if (base.length < WORKSPACE_SLUG_MIN_LENGTH) base = `${base}-${FALLBACK_SLUG}`;
  return base;
}
