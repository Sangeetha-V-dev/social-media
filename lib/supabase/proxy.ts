import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { clientEnv } from "@/config/env.client";
import type { Database } from "@/types/database.types";

export type SessionUpdate = {
  /** Response carrying any refreshed auth cookies. Return it (or copy its cookies). */
  response: NextResponse;
  /** User id from verified claims, or null when signed out. */
  userId: string | null;
};

/**
 * Refreshes the Supabase session for one request and reports who is signed in.
 * Uses getClaims(), which verifies the token; getSession() is never trusted on the server.
 */
export async function updateSession(request: NextRequest): Promise<SessionUpdate> {
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(
    clientEnv.NEXT_PUBLIC_SUPABASE_URL,
    clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
          // Responses that set auth cookies must not be cached by a CDN.
          for (const [key, value] of Object.entries(headers)) {
            response.headers.set(key, value);
          }
        },
      },
    },
  );

  // Do not run code between createServerClient and getClaims: a refreshed
  // token must be written to the response before anything else happens.
  const { data } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;

  return { response, userId: typeof subject === "string" ? subject : null };
}
