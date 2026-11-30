import "server-only";

import { createServerClient } from "@supabase/ssr";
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
