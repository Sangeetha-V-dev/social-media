import { createBrowserClient } from "@supabase/ssr";

import { clientEnv } from "@/config/env.client";
import type { Database } from "@/types/database.types";

/** Browser client (publishable key). RLS applies. Used for Realtime and direct Storage uploads. */
export function createClient() {
  return createBrowserClient<Database>(
    clientEnv.NEXT_PUBLIC_SUPABASE_URL,
    clientEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
