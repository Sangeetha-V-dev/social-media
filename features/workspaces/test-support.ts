import { vi, type Mock } from "vitest";

import { can, type Permission, type Role } from "@/lib/dal/permissions";
import type { WorkspaceContext } from "@/lib/dal/workspace";
import type { ServerSupabaseClient } from "@/lib/supabase/server";

/**
 * Test doubles for Server Action tests (imported by `*.test.ts` files only).
 * A tiny stand-in for the Supabase query builder: every filter method returns the builder,
 * awaiting it gives the queued result, and every call is recorded for assertions.
 */

export type FakeResult = {
  data?: unknown;
  error?: { message: string; details?: string | null; code?: string | null } | null;
  count?: number | null;
};

export type RecordedCall = { method: string; args: unknown[] };

export type FakeQuery = PromiseLike<Required<FakeResult>> & {
  calls: RecordedCall[];
  /** Arguments of the first call to `method`, or undefined when it was never called. */
  argsOf(method: string): unknown[] | undefined;
  /** True when `.eq(column, value)` (or another filter) was called with these arguments. */
  has(method: string, ...args: unknown[]): boolean;
};

const BUILDER_METHODS = [
  "select",
  "insert",
  "update",
  "upsert",
  "delete",
  "eq",
  "neq",
  "is",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "order",
  "limit",
  "maybeSingle",
  "single",
] as const;

export function fakeQuery(result: FakeResult = {}): FakeQuery {
  const calls: RecordedCall[] = [];
  const settled = { data: null, error: null, count: null, ...result };
  const builder: Record<string, unknown> = {
    calls,
    argsOf: (method: string) => calls.find((call) => call.method === method)?.args,
    has: (method: string, ...args: unknown[]) =>
      calls.some(
        (call) => call.method === method && JSON.stringify(call.args) === JSON.stringify(args),
      ),
    then: (
      onFulfilled?: (value: typeof settled) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(settled).then(onFulfilled, onRejected),
  };
  for (const method of BUILDER_METHODS) {
    builder[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return builder;
    };
  }
  return builder as unknown as FakeQuery;
}

export type FakeSupabase = {
  client: ServerSupabaseClient;
  from: Mock<(table: string) => FakeQuery>;
  rpc: Mock<(name: string, args?: unknown) => Promise<Required<FakeResult>>>;
  /** Every builder handed out, in order, with its table. */
  queries: Array<{ table: string; query: FakeQuery }>;
  /** Builders handed out for one table, in order. */
  queriesFor(table: string): FakeQuery[];
};

/**
 * @param tables Result per table. An array is consumed one result per `from(table)` call
 *               (the last one repeats); a single result is used for every call.
 * @param rpcs   Result per database function, with the same array rule.
 */
export function fakeSupabase(
  tables: Record<string, FakeResult | FakeResult[]> = {},
  rpcs: Record<string, FakeResult | FakeResult[]> = {},
): FakeSupabase {
  const queries: FakeSupabase["queries"] = [];
  const used = new Map<string, number>();

  function next(source: Record<string, FakeResult | FakeResult[]>, kind: string, name: string) {
    const configured = source[name];
    if (configured === undefined) {
      throw new Error(`Unexpected ${kind} in test: ${name}`);
    }
    if (!Array.isArray(configured)) return configured;
    const key = `${kind}:${name}`;
    const index = used.get(key) ?? 0;
    used.set(key, index + 1);
    return configured[Math.min(index, configured.length - 1)] ?? {};
  }

  const from = vi.fn((table: string) => {
    const query = fakeQuery(next(tables, "table", table));
    queries.push({ table, query });
    return query;
  });
  const rpc = vi.fn(async (name: string) => ({
    data: null,
    error: null,
    count: null,
    ...next(rpcs, "rpc", name),
  }));

  return {
    client: { from, rpc } as unknown as ServerSupabaseClient,
    from,
    rpc,
    queries,
    queriesFor: (table) => queries.filter((entry) => entry.table === table).map((entry) => entry.query),
  };
}

export const TEST_IDS = {
  workspace: "aaaaaaaa-0000-4000-8000-000000000001",
  otherWorkspace: "bbbbbbbb-0000-4000-8000-000000000001",
  plan: "dddddddd-0000-4000-8000-000000000001",
  user: "a0000000-0000-4000-8000-000000000001",
  otherUser: "a0000000-0000-4000-8000-000000000002",
  member: "cccccccc-0000-4000-8000-000000000001",
  otherMember: "cccccccc-0000-4000-8000-000000000002",
  invitation: "eeeeeeee-0000-4000-8000-000000000001",
} as const;

/** A workspace context as `authorizeAction` returns it. */
export function fakeContext(
  role: Role,
  supabase: ServerSupabaseClient,
  overrides: Partial<WorkspaceContext["workspace"]> = {},
): WorkspaceContext {
  return {
    user: { id: TEST_IDS.user, email: "owner@acme.test", aal: "aal1" },
    workspace: {
      id: TEST_IDS.workspace,
      slug: "acme",
      name: "Acme Inc",
      timezone: "Europe/London",
      logoPath: null,
      planId: TEST_IDS.plan,
      approvalRequired: false,
      ...overrides,
    },
    role,
    memberId: TEST_IDS.member,
    supabase,
  };
}

export type AuthState = {
  /** False = signed out. */
  signedIn: boolean;
  /** Null = signed in but not a member of any workspace. */
  ctx: WorkspaceContext | null;
};

/**
 * Stand-in for `authorizeAction` that keeps its contract and uses the real permission
 * matrix: UNAUTHENTICATED when signed out, NOT_FOUND for a workspace the caller is not in,
 * FORBIDDEN when the role lacks the permission.
 */
export function authorizeWith(state: AuthState) {
  return async (slug: string, permission: Permission) => {
    if (!state.signedIn) {
      return { ok: false, error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } };
    }
    if (!state.ctx || state.ctx.workspace.slug !== slug) {
      return { ok: false, error: { code: "NOT_FOUND", message: "Workspace not found." } };
    }
    if (!can(state.ctx.role, permission)) {
      return {
        ok: false,
        error: { code: "FORBIDDEN", message: "Your role does not allow this action." },
      };
    }
    return { ok: true, ctx: state.ctx };
  };
}

/** Thrown by the mocked `redirect()` so a test can see where an action redirected to. */
export class RedirectSignal extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}
