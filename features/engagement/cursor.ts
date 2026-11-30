import { z } from "zod";

/**
 * Opaque keyset cursor for lists ordered by a timestamp and then the id
 * (docs/API_DOCUMENTATION.md 2.4). The value comes back from the browser, so it is validated
 * before any part of it reaches a query.
 */

export type KeysetCursor = { at: string; id: string };

const cursorSchema = z.object({
  // Exactly what `Date.toISOString()` produces; nothing else can reach the filter string.
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  id: z.uuid(),
});

export function encodeCursor(at: string, id: string): string | null {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return null;
  return Buffer.from(JSON.stringify({ at: new Date(time).toISOString(), id }), "utf8").toString("base64url");
}

/** Null for a missing, damaged or forged cursor: the list then starts from the top. */
export function decodeCursor(value: string | null | undefined): KeysetCursor | null {
  if (!value) return null;
  try {
    const parsed = cursorSchema.safeParse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** PostgREST `or` filter for "rows after the cursor" in `column DESC, id DESC` order. */
export function keysetAfter(column: string, cursor: KeysetCursor): string {
  return `${column}.lt."${cursor.at}",and(${column}.eq."${cursor.at}",id.lt.${cursor.id})`;
}
