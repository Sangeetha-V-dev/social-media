/**
 * Content-Security-Policy builder. Pure and dependency-free: it is imported by
 * next.config.ts, which runs outside the app (no path aliases, no server-only).
 *
 * Why there is no per-request nonce: the app uses Cache Components, where every
 * page has a prerendered shell. Next.js documents nonce-based CSP as incompatible
 * with that, because scripts in a prerendered shell cannot carry a nonce that
 * changes per request. The policy is therefore static and set from next.config.ts.
 */

export type CspOptions = {
  /** Supabase project URL (API, Storage, Realtime). */
  supabaseUrl?: string;
  /** Development build: React needs eval for debugging, and Turbopack uses a websocket. */
  isDev: boolean;
  /** `'sha256-…'` sources for the inline scripts the app itself ships (the theme script). */
  inlineScriptHashes?: readonly string[];
  /** Allow inline scripts in general. Needed for the framework's own inline bootstrap scripts. */
  allowInlineScripts: boolean;
  /** Add `upgrade-insecure-requests` (only sensible when the app is served over https). */
  upgradeInsecureRequests?: boolean;
};

function origins(supabaseUrl: string | undefined): { http: string[]; ws: string[] } {
  if (!supabaseUrl) return { http: [], ws: [] };
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { http: [], ws: [] };
    const ws = `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
    return { http: [url.origin], ws: [ws] };
  } catch {
    return { http: [], ws: [] };
  }
}

/** The policy as an ordered list of `[directive, sources]`. Exported for tests. */
export function cspDirectives(options: CspOptions): Array<[string, string[]]> {
  const supabase = origins(options.supabaseUrl);

  const scriptSrc = ["'self'"];
  if (options.allowInlineScripts) {
    // With 'unsafe-inline' present, browsers ignore it as soon as a hash or nonce
    // is also listed, so the hashes are only added in the strict variant.
    scriptSrc.push("'unsafe-inline'");
  } else {
    scriptSrc.push(...(options.inlineScriptHashes ?? []));
  }
  if (options.isDev) scriptSrc.push("'unsafe-eval'");

  const connectSrc = ["'self'", ...supabase.http, ...supabase.ws];
  if (options.isDev) connectSrc.push("ws:", "http://localhost:*", "http://127.0.0.1:*");

  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    ["script-src", scriptSrc],
    // React and the framework write inline style attributes (charts, progress bars, fonts).
    ["style-src", ["'self'", "'unsafe-inline'"]],
    // Avatars and platform media previews come from platform CDNs, so any https image is
    // allowed; scripts, frames and connections are not.
    ["img-src", ["'self'", "data:", "blob:", "https:", ...supabase.http]],
    ["media-src", ["'self'", "blob:", ...supabase.http]],
    ["font-src", ["'self'", "data:"]],
    ["connect-src", connectSrc],
    ["worker-src", ["'self'", "blob:"]],
    ["object-src", ["'none'"]],
    ["frame-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'self'"]],
    ["form-action", ["'self'"]],
    ["manifest-src", ["'self'"]],
  ];
  if (options.upgradeInsecureRequests) directives.push(["upgrade-insecure-requests", []]);
  return directives;
}

/** The header value. */
export function buildCsp(options: CspOptions): string {
  return cspDirectives(options)
    .map(([name, sources]) => (sources.length > 0 ? `${name} ${sources.join(" ")}` : name))
    .join("; ");
}
