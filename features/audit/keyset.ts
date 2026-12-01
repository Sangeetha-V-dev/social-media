/**
 * Keyset ("cursor") pagination on `(created_at, id)`, newest first, in both directions.
 * Pure and client-safe.
 *
 * A cursor is the position of one row plus a direction:
 * - `next`: rows OLDER than the position (the following page),
 * - `prev`: rows NEWER than the position (the page before).
 * It is opaque to the browser: base64url of `<direction>|<created_at>|<id>`.
 */

export type KeysetDirection = "next" | "prev";

export type KeysetCursor = {
  direction: KeysetDirection;
  /** `created_at` of the row at the edge of the current page, exactly as the database returned it. */
  createdAt: string;
  id: string;
};

export type KeysetPage<T> = {
  items: T[];
  /** Cursor of the following (older) page, or null on the last page. */
  nextCursor: string | null;
  /** Cursor of the page before (newer rows), or null on the first page. */
  previousCursor: string | null;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ISO 8601 timestamp as PostgREST prints it: `2026-11-29T10:00:00.123456+00:00`. */
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

function toBase64Url(value: string): string {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string | null {
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/");
    return atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  } catch {
    return null;
  }
}

export function encodeKeysetCursor(cursor: KeysetCursor): string {
  return toBase64Url(`${cursor.direction === "next" ? "n" : "p"}|${cursor.createdAt}|${cursor.id}`);
}

/** Null for anything that is not a cursor this module produced. Never throws. */
export function decodeKeysetCursor(value: string | null | undefined): KeysetCursor | null {
  if (!value || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = fromBase64Url(value);
  if (decoded === null) return null;

  const [direction, createdAt, id, ...rest] = decoded.split("|");
  if (rest.length > 0 || (direction !== "n" && direction !== "p")) return null;
  if (!createdAt || !TIMESTAMP_PATTERN.test(createdAt) || Number.isNaN(Date.parse(createdAt))) {
    return null;
  }
  if (!id || !UUID_PATTERN.test(id)) return null;

  return { direction: direction === "n" ? "next" : "prev", createdAt, id };
}

/**
 * The PostgREST `or` filter that selects the rows on the far side of the cursor.
 * Both values were validated by `decodeKeysetCursor`; the timestamp is quoted because it
 * contains `:` and `+`.
 */
export function keysetFilter(cursor: KeysetCursor): string {
  const operator = cursor.direction === "next" ? "lt" : "gt";
  return `created_at.${operator}."${cursor.createdAt}",and(created_at.eq."${cursor.createdAt}",id.${operator}.${cursor.id})`;
}

/**
 * Turns the rows of one query into a page.
 *
 * @param rows   Up to `limit + 1` rows in QUERY order: newest first for a `next` cursor or no
 *               cursor, oldest first for a `prev` cursor.
 * @param cursor The cursor the query was made with, or null for the first page.
 */
export function toKeysetPage<T extends { id: string; createdAt: string }>(
  rows: readonly T[],
  limit: number,
  cursor: KeysetCursor | null,
): KeysetPage<T> {
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const items = cursor?.direction === "prev" ? [...pageRows].reverse() : [...pageRows];

  const first = items[0];
  const last = items[items.length - 1];
  // Walking forward: something older exists when the query found one row more.
  // Walking back: the page we came from is older, so "next" always exists.
  const hasNext = cursor?.direction === "prev" ? true : hasMore;
  const hasPrevious = cursor === null ? false : cursor.direction === "next" ? true : hasMore;

  return {
    items,
    nextCursor:
      hasNext && last
        ? encodeKeysetCursor({ direction: "next", createdAt: last.createdAt, id: last.id })
        : null,
    previousCursor:
      hasPrevious && first
        ? encodeKeysetCursor({ direction: "prev", createdAt: first.createdAt, id: first.id })
        : null,
  };
}
