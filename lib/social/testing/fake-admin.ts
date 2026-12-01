import "server-only";

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * In-memory stand-in for the admin Supabase client. Test helper only: it implements just the
 * query shapes lib/social uses (insert, upsert, update, delete, select with eq / is / gt / lt,
 * `maybeSingle`). Each statement is applied atomically, like one SQL statement.
 */

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;
type Result = { data: unknown; error: { message: string } | null };

/** Nullable columns a real INSERT would fill with NULL (or the column default). */
const COLUMN_DEFAULTS: Readonly<Record<string, Row>> = {
  oauth_states: {
    code_verifier_ciphertext: null,
    redirect_to: null,
    pending_payload_ciphertext: null,
    consumed_at: null,
  },
  social_account_credentials: {
    refresh_token_ciphertext: null,
    access_token_expires_at: null,
    refresh_token_expires_at: null,
    last_refreshed_at: null,
    refresh_failure_count: 0,
    refresh_locked_until: null,
  },
};

class FakeQuery implements PromiseLike<Result> {
  private readonly filters: Filter[] = [];
  private returning = false;
  private single = false;

  constructor(
    private readonly db: FakeDatabase,
    private readonly table: string,
    private readonly operation: "select" | "insert" | "upsert" | "update" | "delete",
    private readonly payload: Row | Row[] | null,
    private readonly conflictColumn: string | null,
  ) {
    if (operation === "select") this.returning = true;
  }

  eq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  is(column: string, value: null): this {
    this.filters.push((row) => (row[column] ?? null) === value);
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

  select(): this {
    this.returning = true;
    return this;
  }

  maybeSingle(): this {
    this.single = true;
    return this;
  }

  private run(): Result {
    const failure = this.db.failNext.get(`${this.table}:${this.operation}`);
    if (failure) {
      this.db.failNext.delete(`${this.table}:${this.operation}`);
      return { data: null, error: { message: failure } };
    }
    const rows = this.db.rows(this.table);
    const matches = (row: Row) => this.filters.every((filter) => filter(row));
    let affected: Row[] = [];

    if (this.operation === "select") {
      affected = rows.filter(matches);
    } else if (this.operation === "insert" || this.operation === "upsert") {
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
      for (const item of incoming) {
        const key = this.conflictColumn;
        const existing = key ? rows.find((row) => row[key] === item[key]) : undefined;
        if (existing) {
          Object.assign(existing, item);
          affected.push(existing);
        } else {
          const created = { ...COLUMN_DEFAULTS[this.table], created_at: this.db.now().toISOString(), ...item };
          rows.push(created);
          affected.push(created);
        }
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

    this.db.log.push({ table: this.table, operation: this.operation, affected: affected.length });
    if (!this.returning) return { data: null, error: null };
    const copies = affected.map((row) => ({ ...row }));
    if (this.single) return { data: copies[0] ?? null, error: null };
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

export class FakeDatabase {
  readonly tables = new Map<string, Row[]>();
  readonly log: { table: string; operation: string; affected: number }[] = [];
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

  seed(table: string, row: Row): void {
    this.rows(table).push({ ...row });
  }

  /** The first row of a table matching `where`, or undefined. */
  find(table: string, where: Row): Row | undefined {
    return this.rows(table).find((row) => Object.entries(where).every(([key, value]) => row[key] === value));
  }

  from(table: string) {
    return {
      select: () => new FakeQuery(this, table, "select", null, null),
      insert: (payload: Row | Row[]) => new FakeQuery(this, table, "insert", payload, null),
      upsert: (payload: Row | Row[], options?: { onConflict?: string }) =>
        new FakeQuery(this, table, "upsert", payload, options?.onConflict ?? null),
      update: (payload: Row) => new FakeQuery(this, table, "update", payload, null),
      delete: () => new FakeQuery(this, table, "delete", null, null),
    };
  }

  /** The fake typed as the admin client, for passing as a dependency. */
  asAdmin(): AdminSupabaseClient {
    return this as unknown as AdminSupabaseClient;
  }
}
