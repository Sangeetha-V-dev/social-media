import { describe, expect, it } from "vitest";

import { declaredBodyTooLarge } from "./body-size";

function headers(contentLength?: string): Headers {
  return new Headers(contentLength === undefined ? {} : { "content-length": contentLength });
}

describe("declaredBodyTooLarge", () => {
  it("refuses a declared size above the limit", () => {
    expect(declaredBodyTooLarge(headers("16385"), 16 * 1024)).toBe(true);
    expect(declaredBodyTooLarge(headers("999999999999"), 2_000_000)).toBe(true);
  });

  it("lets a declared size up to the limit through", () => {
    expect(declaredBodyTooLarge(headers("16384"), 16 * 1024)).toBe(false);
    expect(declaredBodyTooLarge(headers("0"), 16 * 1024)).toBe(false);
    expect(declaredBodyTooLarge(headers(" 120 "), 16 * 1024)).toBe(false);
  });

  it.each([undefined, "", "abc", "-1", "1e9", "12.5", "0x10"])(
    "leaves a missing or malformed header (%s) to the check after reading",
    (value) => {
      expect(declaredBodyTooLarge(headers(value), 10)).toBe(false);
    },
  );
});
