/**
 * Opaque keyset cursor: base64url of the sort value (`created_at`) and id of the last item
 * (docs/API_DOCUMENTATION.md 2.4). Decoding checks both parts strictly, because they are
 * placed in a PostgREST filter.
 */

export type KeysetCursor = { createdAt: string; id: string };

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBase64Url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  return atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
}

export function encodeCursor(cursor: KeysetCursor): string {
  return toBase64Url(`${cursor.createdAt}|${cursor.id}`);
}

/** Null for anything that is not a cursor this module produced. */
export function decodeCursor(value: string | null | undefined): KeysetCursor | null {
  if (!value) return null;
  try {
    const [createdAt, id, ...rest] = fromBase64Url(value).split("|");
    if (!createdAt || !id || rest.length > 0) return null;
    if (!TIMESTAMP.test(createdAt) || !UUID.test(id)) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

/**
 * PostgREST `or` filter for "rows after this cursor" in `created_at desc, id desc` order.
 * Safe to interpolate: both values passed the patterns above.
 */
export function cursorFilter(cursor: KeysetCursor): string {
  return `created_at.lt."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.lt."${cursor.id}")`;
}
