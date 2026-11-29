import { afterEach, describe, expect, it, vi } from "vitest";

import {
  REDACTED,
  createLogger,
  isSensitiveKey,
  logger,
  maskString,
  redact,
  setMinLogLevel,
  type LogLevel,
} from "./logger";

function capture(minLevel: LogLevel = "debug") {
  const lines: Array<{ level: LogLevel; line: string }> = [];
  const log = createLogger({
    minLevel,
    now: () => new Date("2025-06-15T12:00:00.000Z"),
    sink: (level, line) => lines.push({ level, line }),
  });
  const entries = () => lines.map(({ line }) => JSON.parse(line) as Record<string, unknown>);
  return { log, lines, entries };
}

describe("redact", () => {
  it.each([
    "token",
    "access_token",
    "accessToken",
    "refresh_token",
    "id_token",
    "TOKEN",
    "secret",
    "client_secret",
    "clientSecret",
    "META_APP_SECRET",
    "authorization",
    "Authorization",
    "proxy-authorization",
    "cookie",
    "Cookie",
    "set-cookie",
    "cookies",
    "password",
    "newPassword",
    "passwd",
    "api_key",
    "apikey",
    "apiKey",
    "x-api-key",
    "AI_API_KEY",
    "credentials",
    "x-hub-signature-256",
    "code_verifier",
    "private_key",
    "encryptionKey",
  ])("treats the key %s as sensitive", (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect(redact({ [key]: "value-1234567890" })).toEqual({ [key]: REDACTED });
  });

  it.each(["id", "status", "platform", "key_version", "workspaceId", "message", "count", "path"])(
    "keeps the ordinary key %s",
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
      expect(redact({ [key]: "value" })).toEqual({ [key]: "value" });
    },
  );

  it("redacts in nested objects and arrays", () => {
    const output = redact({
      account: {
        id: "acc_1",
        credentials: { access_token: "AT-123", refresh_token: "RT-456" },
        oauth: { tokens: [{ access_token: "AT-789" }], scope: "pages_read" },
      },
      requests: [
        { url: "/v1/me", headers: { Authorization: "Bearer abc.def.ghi", "content-type": "application/json" } },
        { url: "/v1/posts", headers: { cookie: "sb-session=xyz" } },
      ],
      deep: { a: { b: { c: [{ password: "hunter2-hunter2", keep: 1 }] } } },
    });

    expect(output).toEqual({
      account: {
        id: "acc_1",
        credentials: REDACTED,
        oauth: { tokens: REDACTED, scope: "pages_read" },
      },
      requests: [
        { url: "/v1/me", headers: { Authorization: REDACTED, "content-type": "application/json" } },
        { url: "/v1/posts", headers: { cookie: REDACTED } },
      ],
      deep: { a: { b: { c: [{ password: REDACTED, keep: 1 }] } } },
    });
    const text = JSON.stringify(output);
    for (const secret of ["AT-123", "RT-456", "AT-789", "abc.def.ghi", "sb-session", "hunter2"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("redacts sensitive values whatever their type", () => {
    expect(redact({ token: { nested: "x" }, secret: ["a", "b"], password: 12345, cookie: null })).toEqual({
      token: REDACTED,
      secret: REDACTED,
      password: REDACTED,
      cookie: REDACTED,
    });
  });

  it("does not mutate the input", () => {
    const inner = { access_token: "AT-123", email: "jane.doe@example.com" };
    const list = [{ password: "pw-123456789" }, "contact bob@example.org"];
    const input = { inner, list, when: new Date("2025-01-01T00:00:00.000Z") };
    const snapshot = structuredClone(input);
    Object.freeze(inner);
    Object.freeze(list);
    Object.freeze(input);

    const output = redact(input) as { inner: unknown; list: unknown };

    expect(input).toEqual(snapshot);
    expect(inner.access_token).toBe("AT-123");
    expect(input.list[1]).toBe("contact bob@example.org");
    expect(output.inner).not.toBe(inner);
    expect(output.list).not.toBe(list);
    expect(output).toEqual({
      inner: { access_token: REDACTED, email: "j***@example.com" },
      list: [{ password: REDACTED }, "contact b***@example.org"],
      when: "2025-01-01T00:00:00.000Z",
    });
  });

  it("masks email addresses in strings at any depth", () => {
    expect(maskString("jane.doe+news@mail.example.co.uk signed in")).toBe(
      "j***@mail.example.co.uk signed in",
    );
    expect(maskString("a@b.io, second.person@example.com")).toBe("a***@b.io, s***@example.com");
    expect(maskString("no address here @handle 5@5")).toBe("no address here @handle 5@5");
    expect(redact({ user: { email: "jane@example.com" }, to: ["x.y@example.com"] })).toEqual({
      user: { email: "j***@example.com" },
      to: ["x***@example.com"],
    });
  });

  it("removes bearer and basic credentials from strings", () => {
    expect(maskString("failed with header Authorization: Bearer abc.DEF-123_456")).toBe(
      `failed with header Authorization: Bearer ${REDACTED}`,
    );
    expect(maskString("Basic dXNlcjpwYXNz")).toBe(`Basic ${REDACTED}`);
  });

  it("handles errors, causes, dates, maps, sets, headers, binary data and odd values", () => {
    const cause = new Error("refresh failed for owner@example.com");
    const error = Object.assign(new Error("publish failed", { cause }), { digest: "abc123", code: "E_PUBLISH" });
    const output = redact({
      error,
      map: new Map<string, unknown>([
        ["token", "t"],
        ["ok", 1],
      ]),
      set: new Set(["a@example.com"]),
      headers: new Headers({ authorization: "Bearer zzz", accept: "application/json" }),
      bytes: new Uint8Array([1, 2, 3]),
      url: new URL("https://api.example.com/v1/me?access_token=SECRET123#frag"),
      big: BigInt(10),
      nan: Number.NaN,
      fn: () => 1,
      nothing: undefined,
      none: null,
    }) as Record<string, unknown>;

    expect(output.error).toMatchObject({
      name: "Error",
      message: "publish failed",
      digest: "abc123",
      code: "E_PUBLISH",
      cause: { name: "Error", message: "refresh failed for o***@example.com" },
    });
    expect(output.map).toEqual({ token: REDACTED, ok: 1 });
    expect(output.set).toEqual(["a***@example.com"]);
    expect(output.headers).toEqual({ authorization: REDACTED, accept: "application/json" });
    expect(output.bytes).toBe("[Binary]");
    expect(output.url).toBe("https://api.example.com/v1/me");
    expect(output.big).toBe("10");
    expect(output.nan).toBe("NaN");
    expect(output.fn).toBe("[function]");
    expect(output.none).toBeNull();
    expect(JSON.stringify(output)).not.toContain("SECRET123");
  });

  it("survives circular references and very deep objects", () => {
    const node: Record<string, unknown> = { name: "root" };
    node.self = node;
    expect(redact(node)).toEqual({ name: "root", self: "[Circular]" });

    let deep: Record<string, unknown> = { leaf: true };
    for (let index = 0; index < 20; index += 1) deep = { child: deep };
    expect(JSON.stringify(redact(deep))).toContain("[MaxDepth]");

    const shared = { id: 1 };
    expect(redact({ a: shared, b: shared })).toEqual({ a: { id: 1 }, b: { id: 1 } });
  });
});

describe("logger", () => {
  afterEach(() => {
    setMinLogLevel("debug");
  });

  it("writes one JSON line per entry with level, time and message", () => {
    const { log, lines, entries } = capture();
    log.info("Publish run finished", { runId: "run_1", claimed: 3, succeeded: 2, failed: 1 });

    expect(lines).toHaveLength(1);
    expect(lines[0]?.level).toBe("info");
    expect(lines[0]?.line).not.toContain("\n");
    expect(entries()[0]).toEqual({
      level: "info",
      time: "2025-06-15T12:00:00.000Z",
      message: "Publish run finished",
      runId: "run_1",
      claimed: 3,
      succeeded: 2,
      failed: 1,
    });
  });

  it("supports the four levels and a minimum level", () => {
    const all = capture("debug");
    all.log.debug("d");
    all.log.info("i");
    all.log.warn("w");
    all.log.error("e");
    expect(all.lines.map(({ level }) => level)).toEqual(["debug", "info", "warn", "error"]);

    const quiet = capture("warn");
    quiet.log.debug("d");
    quiet.log.info("i");
    quiet.log.warn("w");
    quiet.log.error("e");
    expect(quiet.lines.map(({ level }) => level)).toEqual(["warn", "error"]);
  });

  it("redacts context and masks the message", () => {
    const { log, lines } = capture();
    const context = {
      user: { email: "jane@example.com", password: "correct-horse-battery" },
      headers: { authorization: "Bearer abc123", cookie: "sb=1" },
      attempts: [{ access_token: "AT-1" }],
    };
    const snapshot = structuredClone(context);

    log.error("Login failed for jane@example.com", context);

    const line = lines[0]?.line ?? "";
    for (const secret of ["jane@example.com", "correct-horse-battery", "abc123", "sb=1", "AT-1"]) {
      expect(line).not.toContain(secret);
    }
    expect(JSON.parse(line)).toMatchObject({
      message: "Login failed for j***@example.com",
      user: { email: "j***@example.com", password: REDACTED },
      headers: { authorization: REDACTED, cookie: REDACTED },
      attempts: [{ access_token: REDACTED }],
    });
    expect(context).toEqual(snapshot);
  });

  it("does not let context override level, time or message", () => {
    const { log, entries } = capture();
    log.warn("real message", { level: "debug", time: "never", message: "fake" });
    expect(entries()[0]).toEqual({
      level: "warn",
      time: "2025-06-15T12:00:00.000Z",
      message: "real message",
    });
  });

  it("child loggers add bindings to every entry", () => {
    const { log, entries } = capture();
    const child = log.child({ runId: "run_9", worker: "publish" });
    child.info("claimed", { jobs: 4 });
    child.child({ jobId: "job_1" }).warn("slow");
    expect(entries()).toMatchObject([
      { runId: "run_9", worker: "publish", jobs: 4, message: "claimed" },
      { runId: "run_9", worker: "publish", jobId: "job_1", message: "slow" },
    ]);
  });

  it("never throws, even for values JSON cannot serialise", () => {
    const { log, lines } = capture();
    const hostile = {
      get boom(): string {
        throw new Error("getter failed");
      },
    };
    expect(() => log.error("bad context", hostile)).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]?.line ?? "{}")).toMatchObject({ level: "error" });
  });

  it("the default logger writes to the console and follows setMinLogLevel", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    setMinLogLevel("info");
    logger.debug("hidden");
    logger.info("shown", { token: "abc" });
    logger.warn("careful");
    logger.error("broken");

    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(logSpy.mock.calls[0]?.[0]))).toMatchObject({
      level: "info",
      message: "shown",
      token: REDACTED,
    });
  });
});
