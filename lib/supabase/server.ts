import "server-only";

import { createServerClient } from "@supabase/ssr";
import { createClient as createPlainClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { connection } from "next/server";

import { clientEnv } from "@/config/env.client";
import type { Database } from "@/types/database.types";

/**
 * Server client bound to the caller's session cookies. RLS applies.
 * Create a new one per request — never keep it in a module-level variable.
 */
export async function createClient() {
  const cookieStore = await cookies();
  // Session reads use the clock and the network, which Next.js does not allow
  // while it prerenders a prefetch (cookies are available there, the rest is not).
  // connection() defers everything below to the real request.
  await connection();

  return createServerClient<Database>(
    clientEnv.NEXT_PUBLIC_SUPABASE_URL,
    clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) {
              cookieStore.set(name, value, options);
            }
          } catch {
            // Called from a Server Component, where cookies are read-only.
            // The session is refreshed by proxy.ts, so this can be ignored.
          }
        },
      },
    },
  );
}

export type ServerSupabaseClient = Awaited<ReturnType<typeof createClient>>;

/**
 * A client with the publishable key and NO session storage: it reads no cookie and writes
 * none. Only for checking a password with `signInWithPassword` (re-authentication before a
 * password change), so the caller's own session cookies are not replaced by the check.
 * The session such a check creates must be signed out by the caller (`scope: "local"`).
 * Never use it for data: it carries no user, so Row Level Security shows it nothing.
 */
export function createPasswordCheckClient() {
  return createPlainClient<Database>(
    clientEnv.NEXT_PUBLIC_SUPABASE_URL,
    clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    },
  );
}
