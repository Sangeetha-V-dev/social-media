/**
 * Validation for post-login / post-connect redirect targets (`next`, `redirect_to`).
 * Pure, safe to import anywhere. docs/SECURITY_ARCHITECTURE.md section 3 ("Redirects").
 */

const MAX_LENGTH = 2048;
// C0 controls, DEL and C1 controls. Browsers strip tab and newlines from URLs, so
// "/\t/evil.example" would otherwise become "//evil.example".
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const PARSE_BASE = "http://redirect.invalid";

/** True when `value` is a same-site relative path that is safe to redirect to. */
export function isSafeRedirectPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_LENGTH) return false;
  // Exactly one leading slash: not "//host" (protocol-relative) and not "/\host".
  if (value[0] !== "/") return false;
  if (value[1] === "/" || value[1] === "\\") return false;
  // Browsers treat a backslash like a slash; refuse it anywhere.
  if (value.includes("\\")) return false;
  if (CONTROL_CHARACTERS.test(value)) return false;

  // Last check: a URL parser must agree that the value stays on the same origin.
  try {
    const parsed = new URL(value, PARSE_BASE);
    return parsed.origin === PARSE_BASE && parsed.pathname.startsWith("/");
  } catch {
    return false;
  }
}

/**
 * Returns `value` when it is a safe relative path, otherwise `fallback`.
 * `fallback` must be a constant chosen by the caller, never request input.
 */
export function safeRedirectPath(value: unknown, fallback = "/"): string {
  return isSafeRedirectPath(value) ? value : fallback;
}
