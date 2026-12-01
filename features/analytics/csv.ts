/**
 * CSV builder (RFC 4180). Pure.
 *
 * - A cell that contains a quote, a comma, a line break or leading/trailing white space is
 *   quoted; quotes inside are doubled.
 * - Formula injection: a TEXT cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage
 *   return is prefixed with an apostrophe, so a spreadsheet shows it as text instead of
 *   running it (OWASP "CSV Injection"). Cells given as numbers are written as numbers.
 * - `null` / `undefined` (a metric nobody reported) is an EMPTY cell, never 0.
 */

export type CsvCell = string | number | boolean | null | undefined;

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;
const LINE_BREAK = "\r\n";

export function escapeCsvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";

  const safe = FORMULA_TRIGGER.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function toCsvRow(cells: readonly CsvCell[]): string {
  return cells.map(escapeCsvCell).join(",");
}

/** Header line plus one line per row, CRLF line breaks, with a final line break. */
export function toCsv(headers: readonly string[], rows: ReadonlyArray<readonly CsvCell[]>): string {
  return [toCsvRow(headers), ...rows.map(toCsvRow)].join(LINE_BREAK) + LINE_BREAK;
}
