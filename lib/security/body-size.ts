/**
 * Size check for public endpoints that must read a raw body (webhooks).
 *
 * `Content-Length` is the sender's claim, so this is only the cheap first line: a request
 * that declares too much is refused before a byte is read. A missing, malformed or
 * understated header passes here, and the route checks the real size after reading.
 */

/** True when the request declares a body larger than `maxBytes`. */
export function declaredBodyTooLarge(headers: Headers, maxBytes: number): boolean {
  const raw = headers.get("content-length");
  if (raw === null) return false;
  const value = raw.trim();
  // Digits only: anything else is not a length (the platform's server rejects it anyway).
  if (!/^\d{1,15}$/.test(value)) return false;
  return Number(value) > maxBytes;
}
