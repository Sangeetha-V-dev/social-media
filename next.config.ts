import { createHash } from "node:crypto";

import type { NextConfig } from "next";

import { buildCsp } from "./lib/security/csp";
import { THEME_INIT_SCRIPT } from "./lib/utils/theme";

const isDev = process.env.NODE_ENV === "development";
const appIsHttps = (process.env.NEXT_PUBLIC_APP_URL ?? "").startsWith("https://");
const themeScriptHash = `'sha256-${createHash("sha256").update(THEME_INIT_SCRIPT, "utf8").digest("base64")}'`;

const cspBase = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
  isDev,
  inlineScriptHashes: [themeScriptHash],
  upgradeInsecureRequests: appIsHttps,
};

// Static security headers.
//
// The Content-Security-Policy allows inline scripts: Next.js bootstraps every page with
// inline scripts, and with Cache Components those sit in a prerendered shell that cannot
// carry a per-request nonce (see lib/security/csp.ts). The policy still forbids scripts
// from other origins, eval, plugins, framing, <base> changes, form posts to other sites
// and connections to anything but this app and Supabase.
const securityHeaders = [
  { key: "Content-Security-Policy", value: buildCsp({ ...cspBase, allowInlineScripts: true }) },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
];

const supabaseHost = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname;
  } catch {
    return undefined;
  }
})();

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  typedRoutes: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    remotePatterns: supabaseHost
      ? [{ protocol: "https", hostname: supabaseHost, pathname: "/storage/v1/**" }]
      : [],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
