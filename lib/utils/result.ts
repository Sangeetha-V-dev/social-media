/** Error codes returned by Server Actions. Keep in sync with docs/API_DOCUMENTATION.md. */
export type ActionErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "LIMIT_REACHED"
  | "NOT_SUPPORTED"
  | "PLATFORM_ERROR"
  | "INTERNAL";

export type ActionError = {
  code: ActionErrorCode;
  message: string;
  fieldErrors?: Record<string, string[]>;
  /** Seconds until the caller may retry (RATE_LIMITED). */
  retryAfterSeconds?: number;
};

export type ActionResult<T = void> = { ok: true; data: T } | { ok: false; error: ActionError };

export function ok(): ActionResult<void>;
export function ok<T>(data: T): ActionResult<T>;
export function ok<T>(data?: T): ActionResult<T | void> {
  return { ok: true, data };
}

export function fail<T = never>(
  code: ActionErrorCode,
  message: string,
  extra?: Pick<ActionError, "fieldErrors" | "retryAfterSeconds">,
): ActionResult<T> {
  return { ok: false, error: { code, message, ...extra } };
}
