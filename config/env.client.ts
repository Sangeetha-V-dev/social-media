/**
 * Browser-safe environment values. Only `NEXT_PUBLIC_*` variables belong here.
 *
 * Each variable is written as a literal `process.env.NEXT_PUBLIC_X` so Next.js can
 * inline it into the client bundle; a dynamic lookup would be `undefined` in the browser.
 *
 * Nothing throws at import time. The two Supabase values throw a clear error when
 * they are read while missing, so a page that does not need them still renders.
 */

export const DEFAULT_APP_URL = "http://localhost:3000";

const raw = {
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  NEXT_PUBLIC_AUTH_PROVIDERS: process.env.NEXT_PUBLIC_AUTH_PROVIDERS,
};

type PublicName = keyof typeof raw;

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function required(name: PublicName): string {
  const value = clean(raw[name]);
  if (value === undefined) {
    throw new Error(`Missing environment variable ${name}. Add it to .env.local (see .env.example).`);
  }
  return value;
}

/** Parses the comma-separated `NEXT_PUBLIC_AUTH_PROVIDERS` value into lower-case provider ids. */
export function parseAuthProviders(value: string | undefined | null): string[] {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  return [...new Set(entries)];
}

/**
 * Returns the origin of an http(s) URL without a trailing slash, or `undefined`
 * when the value is not an http(s) URL or carries a path, query or fragment.
 */
export function normalizeAppUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  return url.origin;
}

export type ClientEnv = {
  /** Canonical origin of the app, no trailing slash. Falls back to `http://localhost:3000`. */
  readonly NEXT_PUBLIC_APP_URL: string;
  /** Throws when missing. */
  readonly NEXT_PUBLIC_SUPABASE_URL: string;
  /** Throws when missing. */
  readonly NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string;
  /** OAuth login providers enabled in Supabase Auth; may be empty. */
  readonly NEXT_PUBLIC_AUTH_PROVIDERS: readonly string[];
};

const authProviders: readonly string[] = Object.freeze(
  parseAuthProviders(raw.NEXT_PUBLIC_AUTH_PROVIDERS),
);

export const clientEnv: ClientEnv = {
  get NEXT_PUBLIC_APP_URL() {
    const value = clean(raw.NEXT_PUBLIC_APP_URL);
    if (value === undefined) return DEFAULT_APP_URL;
    const normalized = normalizeAppUrl(value);
    if (normalized === undefined) {
      throw new Error(
        "Invalid environment variable NEXT_PUBLIC_APP_URL: expected an http(s) origin without a path.",
      );
    }
    return normalized;
  },
  get NEXT_PUBLIC_SUPABASE_URL() {
    return required("NEXT_PUBLIC_SUPABASE_URL");
  },
  get NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY() {
    return required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  },
  get NEXT_PUBLIC_AUTH_PROVIDERS() {
    return authProviders;
  },
};
