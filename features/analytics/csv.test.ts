import { describe, expect, it } from "vitest";

import { escapeCsvCell, toCsv, toCsvRow } from "./csv";

describe("escapeCsvCell", () => {
  it("leaves plain text and numbers alone", () => {
    expect(escapeCsvCell("2026-11-01")).toBe("2026-11-01");
    expect(escapeCsvCell(1234)).toBe("1234");
    expect(escapeCsvCell(0)).toBe("0");
    expect(escapeCsvCell(0.05123)).toBe("0.05123");
    expect(escapeCsvCell(true)).toBe("true");
  });

  it("writes a missing value as an empty cell, never as 0", () => {
    expect(escapeCsvCell(null)).toBe("");
    expect(escapeCsvCell(undefined)).toBe("");
    expect(escapeCsvCell(Number.NaN)).toBe("");
  });

  it("quotes commas, quotes and line breaks, doubling the quotes", () => {
    expect(escapeCsvCell("Acme, Inc")).toBe('"Acme, Inc"');
    expect(escapeCsvCell('He said "hi"')).toBe('"He said ""hi"""');
    expect(escapeCsvCell("line one\nline two")).toBe('"line one\nline two"');
    expect(escapeCsvCell("line one\r\nline two")).toBe('"line one\r\nline two"');
    expect(escapeCsvCell(" padded ")).toBe('" padded "');
  });

  it.each([
    ["=HYPERLINK(\"http://evil.test\")", "\"'=HYPERLINK(\"\"http://evil.test\"\")\""],
    ["+1+1", "'+1+1"],
    ["-2+3", "'-2+3"],
    ["@SUM(A1:A2)", "'@SUM(A1:A2)"],
    ["\t=1+1", "'\t=1+1"],
    ["\r=1+1", "\"'\r=1+1\""],
  ])("neutralises the formula trigger in %j", (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it("keeps a negative NUMBER a number", () => {
    expect(escapeCsvCell(-5)).toBe("-5");
  });

  it("does not touch a trigger character that is not first", () => {
    expect(escapeCsvCell("a=b")).toBe("a=b");
    expect(escapeCsvCell("me@example.test")).toBe("me@example.test");
  });
});

describe("toCsv", () => {
  it("joins cells with commas and lines with CRLF, ending with a line break", () => {
    const csv = toCsv(["date", "name", "likes"], [
      ["2026-11-01", "Acme, Inc", 3],
      ["2026-11-02", "=cmd", null],
    ]);
    expect(csv).toBe('date,name,likes\r\n2026-11-01,"Acme, Inc",3\r\n2026-11-02,\'=cmd,\r\n');
  });

  it("escapes headers too", () => {
    expect(toCsvRow(["=a", "b,c"])).toBe("'=a,\"b,c\"");
  });

  it("gives only the header line for no rows", () => {
    expect(toCsv(["a", "b"], [])).toBe("a,b\r\n");
  });
});
