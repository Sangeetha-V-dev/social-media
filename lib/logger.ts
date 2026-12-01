/**
 * Structured JSON logger with redaction.
 *
 * No `import 'server-only'` here, on purpose: `instrumentation.ts` loads this module in
 * every server runtime (including Edge, before any React Server environment exists), and
 * the module holds no secrets and reads no environment variables. It is still meant for
 * server code; client components should not log through it.
 *
 * What is redacted (on a deep copy; the caller's objects are never changed):
 * - any property whose NAME contains token, secret, authorization, cookie, password,
 *   api key, credential, signature, verifier, private key or encryption key — the whole
 *   value is replaced, whatever its type. This is deliberately broad: `token_type` and
 *   `tokenExpiresAt` are redacted too. Log such fields under another name if needed.
 * - email addresses inside any string are masked (`j***@example.com`).
 * - `Bearer <value>` inside any string loses the value.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogContext = Readonly<Record<string, unknown>>;

export type LogSink = (level: LogLevel, line: string) => void;

export type Logger = {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  /** Returns a logger that adds `bindings` to every entry (for example a run ID). */
  child(bindings: LogContext): Logger;
};

export type LoggerOptions = {
  /** Where finished JSON lines go. Defaults to the matching `console` method. */
  sink?: LogSink;
  /** Clock, for tests. */
  now?: () => Date;
  /** Fixed minimum level. When omitted the logger follows `setMinLogLevel`. */
  minLevel?: LogLevel;
  /** Fields added to every entry. */
  bindings?: LogContext;
};

export const REDACTED = "[REDACTED]";

const LEVEL_ORDER: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY_PATTERN =
  /token|secret|authorization|cookie|passw(or)?d|api[-_\s]?key|credential|signature|verifier|private[-_\s]?key|encryption[-_\s]?key/i;

const EMAIL_PATTERN = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;

const MAX_DEPTH = 8;
const MAX_STRING_LENGTH = 4000;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/** Masks email addresses and bearer credentials inside a string. */
export function maskString(value: string): string {
  const masked = value
    .replace(BEARER_PATTERN, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(EMAIL_PATTERN, (_match, first: string, domain: string) => `${first}***@${domain}`);
  return masked.length > MAX_STRING_LENGTH
    ? `${masked.slice(0, MAX_STRING_LENGTH)}…[truncated]`
    : masked;
}

function redactError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const output: Record<string, unknown> = {
    name: error.name,
    message: maskString(error.message),
  };
  if (typeof error.stack === "string") output.stack = maskString(error.stack);
  if ("digest" in error && typeof error.digest === "string") output.digest = error.digest;
  if ("code" in error && (typeof error.code === "string" || typeof error.code === "number")) {
    output.code = error.code;
  }
  if (error.cause !== undefined) output.cause = redactValue(error.cause, depth + 1, seen);
  return output;
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return maskString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean" || value === null || value === undefined) return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return `[${typeof value}]`;

  if (seen.has(value)) return "[Circular]";
  if (depth >= MAX_DEPTH) return "[MaxDepth]";
  seen.add(value);
  try {
    if (value instanceof Error) return redactError(value, depth, seen);
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
    }
    if (value instanceof URL) return maskString(`${value.origin}${value.pathname}`);
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return "[Binary]";
    if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1, seen));
    if (value instanceof Map) {
      return redactEntries(
        [...value.entries()].map(([key, item]) => [String(key), item]),
        depth,
        seen,
      );
    }
    if (value instanceof Set) {
      return [...value.values()].map((item) => redactValue(item, depth + 1, seen));
    }
    if (typeof Headers !== "undefined" && value instanceof Headers) {
      return redactEntries([...value.entries()], depth, seen);
    }
    return redactEntries(Object.entries(value), depth, seen);
  } finally {
    // Only cycles are reported; the same object may appear twice as siblings.
    seen.delete(value);
  }
}

function redactEntries(
  entries: ReadonlyArray<readonly [string, unknown]>,
  depth: number,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, item] of entries) {
    output[key] = isSensitiveKey(key) ? REDACTED : redactValue(item, depth + 1, seen);
  }
  return output;
}

/** Returns a redacted, JSON-safe deep copy of `value`. The input is not modified. */
export function redact(value: unknown): unknown {
  return redactValue(value, 0, new WeakSet());
}

let globalMinLevel: LogLevel = "debug";

/** Sets the minimum level of the default logger. `instrumentation.ts` raises it to `info` in production. */
export function setMinLogLevel(level: LogLevel): void {
  globalMinLevel = level;
}

const consoleSink: LogSink = (level, line) => {
  // This module is the one place that writes to the console.
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export function createLogger(options: LoggerOptions = {}): Logger {
  const sink = options.sink ?? consoleSink;
  const now = options.now ?? (() => new Date());
  const bindings = options.bindings ?? {};

  function write(level: LogLevel, message: string, context?: LogContext): void {
    const minLevel = options.minLevel ?? globalMinLevel;
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
    try {
      const fields = redact({ ...bindings, ...context });
      // Reserved fields come first in the line and cannot be overridden by context.
      const reserved = { level, time: now().toISOString(), message: maskString(message) };
      sink(level, JSON.stringify({ ...reserved, ...(fields as object), ...reserved }));
    } catch {
      // Logging must never break the request it describes.
      sink(
        level,
        JSON.stringify({ level, time: now().toISOString(), message: "Log entry could not be serialised" }),
      );
    }
  }

  return {
    debug: (message, context) => write("debug", message, context),
    info: (message, context) => write("info", message, context),
    warn: (message, context) => write("warn", message, context),
    error: (message, context) => write("error", message, context),
    child: (childBindings) =>
      createLogger({ ...options, bindings: { ...bindings, ...childBindings } }),
  };
}

export const logger: Logger = createLogger();
