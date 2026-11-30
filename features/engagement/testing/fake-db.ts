import { randomUUID } from "node:crypto";

import type { EngagementDb } from "../ingest";

/**
 * In-memory stand-in for the Supabase client. Test helper only (imported by `*.test.ts`):
 * it implements the query shapes the engagement code uses and enforces the unique keys the
 * idempotency rules depend on, so "the same event twice gives one row" is really exercised.
 */

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Result = { data: unknown; error: { code: string; message: string } | null };

/** Unique keys of the engagement tables (supabase/migrations/…_engagement.sql). */
const UNIQUE_KEYS: Readonly<Record<string, readonly string[]>> = {
  comments: ["social_account_id", "external_comment_id"],
  conversations: ["social_account_id", "external_conversation_id"],
  messages: ["conversation_id", "external_message_id"],
  webhook_events: ["platform", "dedupe_key"],
};

/** Column defaults a real INSERT would apply. */
const DEFAULTS: Readonly<Record<string, Row>> = {
  comments: { status: "new", is_hidden: false, assigned_to: null, replied_by: null, sentiment: null },
  conversations: {
    status: "open",
    unread_count: 0,
    last_message_at: null,
    last_message_preview: null,
    last_inbound_at: null,
    reply_window_expires_at: null,
    assigned_to: null,
  },
  messages: {},
  webhook_events: {
    status: "received",
    workspace_id: null,
    social_account_id: null,
    error_message: null,
    processed_at: null,
    attempts: 0,
    next_attempt_at: null,
  },
};

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  return a < b ? -1 : 1;
}

function unquote(value: string): string {
  return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

/** Splits `a,b,and(c,d)` at the commas that are not inside brackets. */
function splitTopLevel(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const char of expression) {
    if (char === '"') quoted = !quoted;
    if (!quoted && char === "(") depth += 1;
    if (!quoted && char === ")") depth -= 1;
    if (!quoted && depth === 0 && char === ",") {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Text comparison, except when the stored value is a number. */
function ordered(left: unknown, right: string): number {
  if (typeof left === "number" && right.trim() !== "" && Number.isFinite(Number(right))) return left - Number(right);
  return compare(String(left), right);
}

function term(expression: string): Filter {
  if (expression.startsWith("and(") && expression.endsWith(")")) {
    const filters = splitTopLevel(expression.slice(4, -1)).map(term);
    return (row) => filters.every((filter) => filter(row));
  }
  if (expression.startsWith("or(") && expression.endsWith(")")) {
    const filters = splitTopLevel(expression.slice(3, -1)).map(term);
    return (row) => filters.some((filter) => filter(row));
  }
  const [column = "", operator = "", ...rest] = expression.split(".");
  const value = unquote(rest.join("."));
  if (operator === "is" && value === "null") return (row) => (row[column] ?? null) === null;
  if (operator === "eq") return (row) => String(row[column]) === value;
  if (operator === "lt") return (row) => row[column] != null && ordered(row[column], value) < 0;
  if (operator === "lte") return (row) => row[column] != null && ordered(row[column], value) <= 0;
  if (operator === "gt") return (row) => row[column] != null && ordered(row[column], value) > 0;
  throw new Error(`Fake database: unsupported filter "${expression}"`);
}

type Operation = "select" | "insert" | "upsert" | "update" | "delete";

class FakeQuery implements PromiseLike<Result> {
  private readonly filters: Filter[] = [];
  private readonly orders: { column: string; ascending: boolean; nullsFirst: boolean }[] = [];
  private max: number | null = null;
  private returning: boolean;
  private single = false;

  constructor(
    private readonly db: FakeEngagementDb,
    private readonly table: string,
    private readonly operation: Operation,
    private readonly payload: Row | Row[] | null,
    private readonly options: { onConflict?: string; ignoreDuplicates?: boolean } = {},
  ) {
    this.returning = operation === "select";
  }

  select(): this {
    this.returning = true;
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  neq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] !== value);
    return this;
  }
  in(column: string, values: readonly unknown[]): this {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }
  is(column: string, value: null): this {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }
  not(column: string, operator: string, value: unknown): this {
    if (operator !== "is" || value !== null) throw new Error("Fake database: only not(column, 'is', null) is supported");
    this.filters.push((row) => (row[column] ?? null) !== null);
    return this;
  }
  gt(column: string, value: string | number): this {
    this.filters.push((row) => row[column] != null && (row[column] as string | number) > value);
    return this;
  }
  lt(column: string, value: string | number): this {
    this.filters.push((row) => row[column] != null && (row[column] as string | number) < value);
    return this;
  }
  or(expression: string): this {
    const alternatives = splitTopLevel(expression).map(term);
    this.filters.push((row) => alternatives.some((filter) => filter(row)));
    return this;
  }
  order(column: string, options: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    const ascending = options.ascending ?? true;
    this.orders.push({ column, ascending, nullsFirst: options.nullsFirst ?? !ascending });
    return this;
  }
  limit(count: number): this {
    this.max = count;
    return this;
  }
  maybeSingle(): this {
    this.single = true;
    return this;
  }

  private sort(rows: Row[]): Row[] {
    if (this.orders.length === 0) return rows;
    return [...rows].sort((a, b) => {
      for (const { column, ascending, nullsFirst } of this.orders) {
        const left = a[column] ?? null;
        const right = b[column] ?? null;
        if (left === right) continue;
        if (left === null) return nullsFirst ? -1 : 1;
        if (right === null) return nullsFirst ? 1 : -1;
        return ascending ? compare(left, right) : compare(right, left);
      }
      return 0;
    });
  }

  private run(): Result {
    const failure = this.db.failNext.get(`${this.table}:${this.operation}`);
    if (failure) {
      this.db.failNext.delete(`${this.table}:${this.operation}`);
      return { data: null, error: { code: "XX000", message: failure } };
    }

    const rows = this.db.rows(this.table);
    const matches = (row: Row) => this.filters.every((filter) => filter(row));
    let affected: Row[] = [];

    if (this.operation === "select") {
      affected = this.sort(rows.filter(matches));
      if (this.max !== null) affected = affected.slice(0, this.max);
    } else if (this.operation === "insert" || this.operation === "upsert") {
      const key = this.options.onConflict?.split(",").map((column) => column.trim()) ?? UNIQUE_KEYS[this.table] ?? [];
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
      for (const item of incoming) {
        // NULLs are distinct in a unique index, as in Postgres.
        const existing =
          key.length > 0 && key.every((column) => item[column] != null)
            ? rows.find((row) => key.every((column) => row[column] === item[column]))
            : undefined;
        if (existing) {
          if (this.operation === "insert") {
            return { data: null, error: { code: "23505", message: "duplicate key value" } };
          }
          if (this.options.ignoreDuplicates) continue;
          Object.assign(existing, item);
          affected.push(existing);
          continue;
        }
        const now = this.db.now().toISOString();
        const created = {
          id: randomUUID(),
          created_at: now,
          updated_at: now,
          ...(this.table === "webhook_events" ? { received_at: now } : {}),
          ...DEFAULTS[this.table],
          ...item,
        };
        rows.push(created);
        this.db.inserts.push({ table: this.table, row: created });
        affected.push(created);
      }
    } else if (this.operation === "update") {
      affected = rows.filter(matches);
      for (const row of affected) Object.assign(row, this.payload);
    } else {
      affected = rows.filter(matches);
      this.db.tables.set(
        this.table,
        rows.filter((row) => !affected.includes(row)),
      );
    }

    if (!this.returning) return { data: null, error: null };
    const copies = affected.map((row) => ({ ...row }));
    if (this.single) {
      if (copies.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
      return { data: copies[0] ?? null, error: null };
    }
    return { data: copies, error: null };
  }

  then<TResult1 = Result, TResult2 = never>(
    onfulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onfulfilled, onrejected);
  }
}

export class FakeEngagementDb {
  readonly tables = new Map<string, Row[]>();
  /** Every row that was really inserted (each one would fire the Realtime broadcast trigger). */
  readonly inserts: { table: string; row: Row }[] = [];
  /** `"<table>:<operation>"` → error message returned by the next such statement. */
  readonly failNext = new Map<string, string>();
  now: () => Date = () => new Date();

  rows(table: string): Row[] {
    let rows = this.tables.get(table);
    if (!rows) {
      rows = [];
      this.tables.set(table, rows);
    }
    return rows;
  }

  seed(table: string, row: Row): Row {
    const created = { id: randomUUID(), created_at: this.now().toISOString(), ...DEFAULTS[table], ...row };
    this.rows(table).push(created);
    return created;
  }

  /** The row whose `id` or external id equals `key`. */
  find(table: string, key: string): Row | undefined {
    return this.rows(table).find(
      (row) => row.id === key || row.external_comment_id === key || row.external_message_id === key,
    );
  }

  insertsInto(table: string): Row[] {
    return this.inserts.filter((entry) => entry.table === table).map((entry) => entry.row);
  }

  from(table: string) {
    return {
      select: () => new FakeQuery(this, table, "select", null),
      insert: (payload: Row | Row[]) => new FakeQuery(this, table, "insert", payload),
      upsert: (payload: Row | Row[], options?: { onConflict?: string; ignoreDuplicates?: boolean }) =>
        new FakeQuery(this, table, "upsert", payload, options),
      update: (payload: Row) => new FakeQuery(this, table, "update", payload),
      delete: () => new FakeQuery(this, table, "delete", null),
    };
  }

  /**
   * The engagement database functions, with the rules of the SQL
   * (supabase/migrations/…_followups.sql): one conversation per participant and account, a
   * message stored once, and a summary that never moves backwards.
   */
  rpc(name: string, args: Row): Promise<Result> {
    return Promise.resolve().then(() => {
      const failure = this.failNext.get(`rpc:${name}`);
      if (failure) {
        this.failNext.delete(`rpc:${name}`);
        return { data: null, error: { code: "XX000", message: failure } };
      }
      if (name === "ensure_conversation") return this.ensureConversation(args);
      if (name === "ingest_message") return this.ingestMessage(args);
      throw new Error(`Fake database: unsupported function "${name}"`);
    });
  }

  private ensureConversation(args: Row): Result {
    const real = (args.p_external_conversation_id as string | undefined) ?? null;
    const participant = (args.p_participant_external_id as string | undefined) ?? null;
    if (!real && !participant) return { data: null, error: { code: "22023", message: "VALIDATION" } };
    const account = this.rows("social_accounts").find(
      (row) => row.id === args.p_social_account_id && row.workspace_id === args.p_workspace_id,
    );
    if (!account) return { data: null, error: { code: "P0002", message: "NOT_FOUND" } };

    const own = this.rows("conversations").filter((row) => row.social_account_id === args.p_social_account_id);
    const existing =
      (real ? own.find((row) => row.external_conversation_id === real) : undefined) ??
      (participant ? own.find((row) => row.participant_external_id === participant) : undefined);
    if (existing) {
      if (args.p_participant_name) existing.participant_name = args.p_participant_name;
      if (args.p_participant_avatar_url) existing.participant_avatar_url = args.p_participant_avatar_url;
      const synthetic = String(existing.external_conversation_id).startsWith("participant:");
      if (real && synthetic && !own.some((row) => row.external_conversation_id === real)) {
        existing.external_conversation_id = real;
      }
      if (participant && existing.participant_external_id == null) existing.participant_external_id = participant;
      return { data: [{ conversation_id: existing.id, created: false }], error: null };
    }

    const now = this.now().toISOString();
    const created: Row = {
      id: randomUUID(),
      created_at: now,
      updated_at: now,
      ...DEFAULTS.conversations,
      workspace_id: args.p_workspace_id,
      social_account_id: args.p_social_account_id,
      platform: account.platform,
      external_conversation_id: real ?? `participant:${participant}`,
      participant_external_id: participant,
      participant_name: args.p_participant_name ?? null,
      participant_avatar_url: args.p_participant_avatar_url ?? null,
    };
    this.rows("conversations").push(created);
    this.inserts.push({ table: "conversations", row: created });
    return { data: [{ conversation_id: created.id, created: true }], error: null };
  }

  private ingestMessage(args: Row): Result {
    const conversation = this.rows("conversations").find(
      (row) => row.id === args.p_conversation_id && row.workspace_id === args.p_workspace_id,
    );
    if (!conversation) return { data: null, error: { code: "P0002", message: "NOT_FOUND" } };

    const inbound = args.p_direction === "inbound";
    const senderType = inbound ? "contact" : ((args.p_sender_type as string | undefined) ?? "member");
    const sentBy = inbound ? null : ((args.p_sent_by as string | undefined) ?? null);
    const stored = this.rows("messages").find(
      (row) => row.conversation_id === conversation.id && row.external_message_id === args.p_external_message_id,
    );
    if (stored) {
      if (!inbound && sentBy && stored.sent_by == null) Object.assign(stored, { sent_by: sentBy, sender_type: senderType });
      return { data: [{ message_id: stored.id, inserted: false }], error: null };
    }

    const now = this.now().toISOString();
    const at = new Date(args.p_platform_created_at as string);
    const message: Row = {
      id: randomUUID(),
      created_at: now,
      updated_at: now,
      workspace_id: args.p_workspace_id,
      conversation_id: conversation.id,
      external_message_id: args.p_external_message_id,
      direction: args.p_direction,
      sender_type: senderType,
      sent_by: sentBy,
      message_type: args.p_message_type,
      body: args.p_body ?? null,
      attachments: args.p_attachments ?? [],
      status: inbound ? "received" : "sent",
      platform_created_at: at.toISOString(),
    };
    this.rows("messages").push(message);
    this.inserts.push({ table: "messages", row: message });

    const lastMessageAt = conversation.last_message_at ? Date.parse(conversation.last_message_at as string) : null;
    const lastInboundAt = conversation.last_inbound_at ? Date.parse(conversation.last_inbound_at as string) : null;
    const newest = lastMessageAt === null || at.getTime() >= lastMessageAt;
    if (inbound && (lastInboundAt === null || at.getTime() > lastInboundAt)) {
      conversation.last_inbound_at = at.toISOString();
      conversation.reply_window_expires_at = args.p_reply_window_expires_at ?? null;
    }
    if (newest) {
      conversation.last_message_at = at.toISOString();
      conversation.last_message_preview = Array.from(String(args.p_preview ?? "")).slice(0, 140).join("");
      conversation.unread_count = inbound ? (conversation.unread_count as number) + 1 : 0;
      if (inbound && conversation.status === "closed") conversation.status = "open";
    }
    return { data: [{ message_id: message.id, inserted: true }], error: null };
  }

  /** The fake typed as the Supabase client, for passing as a dependency. */
  asClient(): EngagementDb {
    return this as unknown as EngagementDb;
  }
}
