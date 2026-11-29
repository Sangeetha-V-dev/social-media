import { describe, expect, it } from "vitest";

import {
  cursorSchema,
  emailSchema,
  httpUrlSchema,
  pageLimitSchema,
  paginationSchema,
  passwordSchema,
  timeZoneSchema,
  uuidSchema,
  workspaceSlugSchema,
} from "./common";

const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe("uuidSchema", () => {
  it.each(["0b8f4c1e-6f0a-4a57-9a53-0d0f5b9f8a11", "0B8F4C1E-6F0A-4A57-9A53-0D0F5B9F8A11"])(
    "accepts %s",
    (value) => {
      expect(accepts(uuidSchema, value)).toBe(true);
    },
  );

  it.each([
    "",
    "123",
    "0b8f4c1e6f0a4a579a530d0f5b9f8a11",
    "0b8f4c1e-6f0a-4a57-9a53-0d0f5b9f8a1",
    "0b8f4c1e-6f0a-4a57-9a53-0d0f5b9f8a11 ",
    "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz",
    "0b8f4c1e-6f0a-4a57-9a53-0d0f5b9f8a11' or 1=1",
    42,
    null,
  ])("rejects %j", (value) => {
    expect(accepts(uuidSchema, value)).toBe(false);
  });
});

describe("workspaceSlugSchema", () => {
  it.each(["acme", "abc", "acme-inc", "team-42", "a".repeat(40), "123"])("accepts %s", (value) => {
    expect(accepts(workspaceSlugSchema, value)).toBe(true);
  });

  it.each(["", "ab", "a".repeat(41), "Acme", "acme inc", "acme_inc", "acme.inc", "acme/inc", "../etc", "ácme"])(
    "rejects %j",
    (value) => {
      expect(accepts(workspaceSlugSchema, value)).toBe(false);
    },
  );
});

describe("pagination", () => {
  it("defaults the limit to 25 and leaves the cursor out", () => {
    expect(paginationSchema.parse({})).toEqual({ limit: 25 });
    expect(pageLimitSchema.parse(undefined)).toBe(25);
  });

  it("accepts limits from 1 to 100, as numbers or numeric strings", () => {
    expect(paginationSchema.parse({ limit: 1 }).limit).toBe(1);
    expect(paginationSchema.parse({ limit: 100 }).limit).toBe(100);
    expect(paginationSchema.parse({ limit: "50" }).limit).toBe(50);
    expect(paginationSchema.parse({ cursor: "eyJ0IjoxfQ", limit: 10 })).toEqual({
      cursor: "eyJ0IjoxfQ",
      limit: 10,
    });
  });

  it.each([0, -1, 101, 1000, 2.5, "abc", Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects the limit %j",
    (limit) => {
      expect(accepts(paginationSchema, { limit })).toBe(false);
    },
  );

  it.each(["", "has space", "plus+slash/", "pad==", "a".repeat(513), 5])("rejects the cursor %j", (cursor) => {
    expect(accepts(cursorSchema, cursor)).toBe(false);
  });

  it("strips unknown keys", () => {
    expect(paginationSchema.parse({ limit: 5, workspaceId: "x" })).toEqual({ limit: 5 });
  });
});

describe("emailSchema", () => {
  it("trims and lower-cases", () => {
    expect(emailSchema.parse("  Jane.Doe@Example.COM ")).toBe("jane.doe@example.com");
    expect(emailSchema.parse("a+tag@sub.example.co")).toBe("a+tag@sub.example.co");
  });

  it.each(["", "jane", "jane@", "@example.com", "jane@example", "jane doe@example.com", "jane@@example.com", `${"a".repeat(250)}@example.com`, null])(
    "rejects %j",
    (value) => {
      expect(accepts(emailSchema, value)).toBe(false);
    },
  );
});

describe("passwordSchema", () => {
  it("needs at least 10 characters", () => {
    expect(accepts(passwordSchema, "123456789")).toBe(false);
    expect(accepts(passwordSchema, "1234567890")).toBe(true);
    expect(accepts(passwordSchema, "")).toBe(false);
    expect(accepts(passwordSchema, undefined)).toBe(false);
  });

  it("keeps spaces and refuses more than 72 bytes", () => {
    expect(passwordSchema.parse("  spaced  pass  ")).toBe("  spaced  pass  ");
    expect(accepts(passwordSchema, "a".repeat(72))).toBe(true);
    expect(accepts(passwordSchema, "a".repeat(73))).toBe(false);
    expect(accepts(passwordSchema, "é".repeat(37))).toBe(false);
  });
});

describe("timeZoneSchema", () => {
  it.each(["Asia/Kolkata", "America/New_York", "Europe/London", "UTC"])("accepts %s", (value) => {
    expect(accepts(timeZoneSchema, value)).toBe(true);
  });

  it.each(["", "Mars/Olympus_Mons", "+05:30", "IST time", 5, null])("rejects %j", (value) => {
    expect(accepts(timeZoneSchema, value)).toBe(false);
  });
});

describe("httpUrlSchema", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?x=1#y",
    "https://sub.example.co.uk:8443/a/b",
    "  https://example.com/trimmed  ",
  ])("accepts %j", (value) => {
    expect(accepts(httpUrlSchema, value)).toBe(true);
  });

  it("returns the trimmed value", () => {
    expect(httpUrlSchema.parse("  https://example.com/a  ")).toBe("https://example.com/a");
  });

  it.each([
    "",
    "example.com",
    "/relative/path",
    "//example.com",
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "ftp://example.com/file",
    "file:///etc/passwd",
    "mailto:a@example.com",
    "https://",
    `https://example.com/${"a".repeat(2100)}`,
    null,
  ])("rejects %j", (value) => {
    expect(accepts(httpUrlSchema, value)).toBe(false);
  });
});
