import "server-only";

import { createClient } from "@supabase/supabase-js";

import { clientEnv } from "@/config/env.client";
import { requireEnv } from "@/config/env";
import type { Database } from "@/types/database.types";

/**
 * Secret-key client. BYPASSES Row Level Security.
 *
 * Importable only from lib/**, app/api/** and features/**\/worker.ts (ESLint rule).
 * Every caller must filter by a `workspace_id` that comes from a trusted source
 * (a job row or a verified session) — never from request input.
 */
export function createAdminClient() {
  return createClient<Database>(
    clientEnv.NEXT_PUBLIC_SUPABASE_URL,
    requireEnv("SUPABASE_SECRET_KEY"),
    {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    },
  );
}

export type AdminSupabaseClient = ReturnType<typeof createAdminClient>;
