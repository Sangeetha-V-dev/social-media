import { randomInt } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { ensureConversation, ingestMessage, type IngestAccount } from "@/features/engagement/ingest";
import { refundCredits, tryConsumeCredits } from "@/lib/ai/usage";
import type { NormalisedMessage } from "@/lib/social/types";
import type { Database } from "@/types/database.types";

/**
 * What only a real database can show: the functions of the follow-up migration under
 * concurrent calls, against the local Supabase stack.
 *
 * - `ensure_conversation`: many deliveries for one person give one conversation.
 * - `ingest_message`: parallel deliveries lose no unread increment, and a repeated delivery
 *   counts once.
 * - `consume_ai_credits`: parallel requests cannot spend past the limit together.
 * - `promote_prediction_model`: an account ends with exactly one active model.
 *
 * Everything is keyed to one account that only this run uses, in the seeded workspace
 * `globex`; the secret key of the local stack creates and removes the rows of this test only.
 */

vi.mock("@/lib/logger", () => {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => logger };
  return { logger };
});

const GLOBEX_ID = "bbbbbbbb-0000-4000-8000-000000000001";
const seed = String(randomInt(100_000, 999_999));
const PAGE_ID = `9100${seed}00001`;

type Db = SupabaseClient<Database>;

let admin: Db;
let account: IngestAccount;

function localAdmin(): Db {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secretKey) throw new Error("The local environment is not set.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error("Refusing to run against a Supabase URL that is not local.");
  }
  return createClient<Database>(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

function message(id: string, at: Date, direction: "inbound" | "outbound" = "inbound"): NormalisedMessage {
  return {
    externalMessageId: id,
    direction,
    messageType: "text",
    body: `Message ${id}`,
    attachments: [],
    senderExternalId: direction === "inbound" ? "person" : PAGE_ID,
    platformCreatedAt: at,
  };
}

async function conversationRow(id: string) {
  const { data, error } = await admin
    .from("conversations")
    .select("unread_count, last_message_at, last_message_preview, last_inbound_at, external_conversation_id")
    .eq("workspace_id", GLOBEX_ID)
    .eq("id", id)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  admin = localAdmin();
  const created = await admin
    .from("social_accounts")
    .insert({
      workspace_id: GLOBEX_ID,
      platform: "facebook",
      account_type: "page",
      external_account_id: PAGE_ID,
      display_name: `Integration follow-ups ${seed}`,
      status: "active",
    })
    .select("id")
    .single();
  if (created.error) throw new Error(`Could not create the test account: ${created.error.message}`);
  account = { id: created.data.id, workspaceId: GLOBEX_ID, platform: "facebook", externalAccountId: PAGE_ID };
});

afterAll(async () => {
  if (!admin || !account) return;
  // Conversations (with their messages) and prediction models go with the account.
  await admin.from("social_accounts").delete().eq("id", account.id).eq("workspace_id", GLOBEX_ID);
});

describe("ensure_conversation under concurrent deliveries", () => {
  it("gives one conversation for one person, whoever arrives first", async () => {
    const person = `person-${seed}-a`;
    // Webhook deliveries (no thread id) and sync reads (with it), all at once.
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        ensureConversation(admin, account, {
          externalConversationId: index % 3 === 0 ? `t_${seed}_a` : null,
          participantExternalId: person,
        }),
      ),
    );

    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);

    const { data, error } = await admin
      .from("conversations")
      .select("id, external_conversation_id")
      .eq("workspace_id", GLOBEX_ID)
      .eq("social_account_id", account.id)
      .eq("participant_external_id", person);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    // The real thread id won over the synthetic one, in whatever order the calls landed.
    expect(data?.[0]?.external_conversation_id).toBe(`t_${seed}_a`);
  });

  it("refuses an account that is not in the given workspace", async () => {
    const foreign = { ...account, workspaceId: "aaaaaaaa-0000-4000-8000-000000000001" };
    await expect(
      ensureConversation(admin, foreign, { externalConversationId: null, participantExternalId: `person-${seed}-x` }),
    ).rejects.toMatchObject({ name: "IngestError", step: "conversations.ensure", dbCode: "P0002" });
  });
});

describe("ingest_message under concurrent deliveries", () => {
  it("counts every parallel inbound message exactly once and keeps the newest preview", async () => {
    const { id } = await ensureConversation(admin, account, {
      externalConversationId: null,
      participantExternalId: `person-${seed}-b`,
    });
    const base = Date.UTC(2026, 10, 20, 10, 0, 0);
    const messages = Array.from({ length: 15 }, (_, index) => message(`m-${seed}-${index}`, new Date(base + index * 1000)));

    // Every message twice, shuffled together: 30 calls in flight for 15 messages.
    const calls = [...messages, ...messages].sort((a, b) => a.externalMessageId.localeCompare(b.externalMessageId) * (Math.random() < 0.5 ? 1 : -1));
    const results = await Promise.all(calls.map((item) => ingestMessage(admin, account, id, item)));

    expect(results.filter((result) => result.inserted)).toHaveLength(15);
    const { count } = await admin
      .from("messages")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", GLOBEX_ID)
      .eq("conversation_id", id);
    expect(count).toBe(15);

    // The calls ran in an arbitrary order. A message that landed after a newer one is history
    // and is not counted, so the count is between 1 and 15, and the summary is the newest.
    const row = await conversationRow(id);
    expect(row.unread_count).toBeGreaterThanOrEqual(1);
    expect(row.unread_count).toBeLessThanOrEqual(15);
    expect(new Date(row.last_message_at ?? 0).getTime()).toBe(base + 14_000);
    expect(row.last_message_preview).toBe(`Message m-${seed}-14`);
    expect(new Date(row.last_inbound_at ?? 0).getTime()).toBe(base + 14_000);
  });

  it("loses no increment when messages of the same second arrive together", async () => {
    const { id } = await ensureConversation(admin, account, {
      externalConversationId: null,
      participantExternalId: `person-${seed}-c`,
    });
    // Platform timestamps are per second: all of these are "the newest" and all count.
    const at = new Date(Date.UTC(2026, 10, 20, 11, 0, 0));
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) => ingestMessage(admin, account, id, message(`s-${seed}-${index}`, at))),
    );

    expect(results.every((result) => result.inserted)).toBe(true);
    expect((await conversationRow(id)).unread_count).toBe(20);

    // The same deliveries again change nothing.
    await Promise.all(Array.from({ length: 20 }, (_, index) => ingestMessage(admin, account, id, message(`s-${seed}-${index}`, at))));
    expect((await conversationRow(id)).unread_count).toBe(20);

    // An answer from the account clears what was waiting; an older message does not bring it back.
    await ingestMessage(admin, account, id, message(`s-${seed}-reply`, new Date(at.getTime() + 60_000), "outbound"));
    await ingestMessage(admin, account, id, message(`s-${seed}-late`, new Date(at.getTime() - 60_000)));
    const row = await conversationRow(id);
    expect(row.unread_count).toBe(0);
    expect(row.last_message_preview).toBe(`Message s-${seed}-reply`);
  });
});

describe("consume_ai_credits under concurrent requests", () => {
  it("lets exactly the remaining credits through", async () => {
    // Start from whatever the seeded workspace has used this month, and leave it as it was.
    const start = await tryConsumeCredits(GLOBEX_ID, { aiCreditsPerMonth: null }, { client: admin, cost: 0 });
    const limit = start.used + 5;
    let taken = 0;
    try {
      const results = await Promise.all(
        Array.from({ length: 16 }, () => tryConsumeCredits(GLOBEX_ID, { aiCreditsPerMonth: limit }, { client: admin })),
      );
      const allowed = results.filter((result) => result.allowed);
      taken = allowed.length;

      expect(allowed).toHaveLength(5);
      // Each allowed call saw a different total: nobody read a stale counter.
      expect(allowed.map((result) => result.used).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5].map((n) => start.used + n));
      expect(results.filter((result) => !result.allowed).every((result) => result.used === limit && result.remaining === 0)).toBe(true);

      const after = await tryConsumeCredits(GLOBEX_ID, { aiCreditsPerMonth: limit }, { client: admin });
      expect(after).toMatchObject({ allowed: false, used: limit, limit, remaining: 0 });
    } finally {
      if (taken > 0) await refundCredits(GLOBEX_ID, taken, admin);
    }

    const end = await tryConsumeCredits(GLOBEX_ID, { aiCreditsPerMonth: null }, { client: admin, cost: 0 });
    expect(end.used).toBe(start.used);
  });
});

describe("promote_prediction_model under concurrent promotions", () => {
  it("leaves exactly one active model", async () => {
    const inserted = await admin
      .from("prediction_models")
      .insert(
        [1, 2, 3, 4].map((version) => ({
          workspace_id: GLOBEX_ID,
          social_account_id: account.id,
          model_type: "baseline_bucket",
          version,
          status: version === 1 ? "active" : "retired",
          trained_at: new Date().toISOString(),
          training_sample_size: 40,
          parameters: {},
          evaluation: {},
        })),
      )
      .select("id, version");
    if (inserted.error) throw new Error(inserted.error.message);
    const candidates = inserted.data.filter((row) => row.version > 1);

    const results = await Promise.all(
      [...candidates, ...candidates].map((row) => admin.rpc("promote_prediction_model", { p_model_id: row.id })),
    );
    expect(results.map((result) => result.error)).toEqual(results.map(() => null));

    const { data, error } = await admin
      .from("prediction_models")
      .select("version, status")
      .eq("workspace_id", GLOBEX_ID)
      .eq("social_account_id", account.id)
      .order("version", { ascending: true });
    expect(error).toBeNull();
    expect(data?.filter((row) => row.status === "active")).toHaveLength(1);
    expect(data?.find((row) => row.version === 1)?.status).toBe("retired");
  });
});
