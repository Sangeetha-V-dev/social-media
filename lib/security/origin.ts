import "server-only";

import { env } from "@/config/env";

/**
 * Origin check for Route Handlers that change state for a signed-in user.
 * docs/SECURITY_ARCHITECTURE.md section 8. Server Actions do not need it: Next.js checks them.
 */

function toOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** True when `origin` (an `Origin` header value) is exactly the origin of `appUrl`. */
export function isSameOrigin(origin: string | null | undefined, appUrl: string): boolean {
  if (typeof origin !== "string" || origin.length === 0 || origin === "null") return false;
  const expected = toOrigin(appUrl);
  const actual = toOrigin(origin);
  // The header must be a bare origin: no path, query or credentials.
  return expected !== null && actual !== null && actual === expected && origin === actual;
}

/**
 * True when the request's `Origin` header matches `NEXT_PUBLIC_APP_URL`.
 * A missing header is refused: browsers send `Origin` on every cross-origin request and on
 * every same-origin request that is not GET or HEAD, which are the requests this protects.
 */
export function verifyRequestOrigin(
  request: Request,
  appUrl: string = env.NEXT_PUBLIC_APP_URL,
): boolean {
  return isSameOrigin(request.headers.get("origin"), appUrl);
}
