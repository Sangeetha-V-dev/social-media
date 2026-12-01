import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
  env: {} as { EMAIL_PROVIDER?: string; EMAIL_API_KEY?: string; EMAIL_FROM?: string },
}));

vi.mock("@/config/env", () => ({ env: mocks.env }));
vi.mock("@/lib/logger", () => ({
  logger: { info: mocks.info, error: mocks.error, warn: vi.fn(), debug: vi.fn() },
}));

import { sendEmail } from "./mailer";
import { escapeHtml, invitationEmail } from "./templates";

const message = {
  to: "invitee@example.com",
  subject: "Invitation",
  text: "Secret link https://app.example/invite/raw-token",
};
const configured = { provider: "resend", apiKey: "re_test_key", from: "App <no-reply@example.com>" };

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  mocks.env.EMAIL_PROVIDER = undefined;
  mocks.env.EMAIL_API_KEY = undefined;
  mocks.env.EMAIL_FROM = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("sendEmail without a provider", () => {
  it("reports not sent, does not call the network and does not throw", async () => {
    await expect(sendEmail(message)).resolves.toEqual({ sent: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("logs the recipient only (the logger masks it) and never the subject or body", async () => {
    await sendEmail(message);

    expect(mocks.info).toHaveBeenCalledTimes(1);
    const [, context] = mocks.info.mock.calls[0] ?? [];
    expect(context).toEqual({ to: "invitee@example.com" });
    expect(JSON.stringify(mocks.info.mock.calls)).not.toContain("raw-token");
  });

  it.each([
    { provider: "resend", apiKey: undefined, from: "a@example.com" },
    { provider: "resend", apiKey: "key", from: undefined },
    { provider: undefined, apiKey: "key", from: "a@example.com" },
    { provider: "  ", apiKey: "key", from: "a@example.com" },
  ])("treats a partial configuration as not configured: %o", async (config) => {
    await expect(sendEmail(message, config)).resolves.toEqual({
      sent: false,
      reason: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown provider without calling the network", async () => {
    await expect(sendEmail(message, { ...configured, provider: "carrier-pigeon" })).resolves.toEqual({
      sent: false,
      reason: "unknown_provider",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("sendEmail through Resend", () => {
  it("posts the message with the API key and returns the provider id", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "email_123" }), { status: 200 }));

    await expect(sendEmail({ ...message, html: "<p>Hi</p>" }, configured)).resolves.toEqual({
      sent: true,
      id: "email_123",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer re_test_key" });
    expect(JSON.parse(String(init.body))).toEqual({
      from: "App <no-reply@example.com>",
      to: ["invitee@example.com"],
      subject: "Invitation",
      text: message.text,
      html: "<p>Hi</p>",
    });
  });

  it("reads the configuration from the environment by default", async () => {
    mocks.env.EMAIL_PROVIDER = "Resend";
    mocks.env.EMAIL_API_KEY = "re_env_key";
    mocks.env.EMAIL_FROM = "no-reply@example.com";
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    await expect(sendEmail(message)).resolves.toEqual({ sent: true, id: null });
  });

  it("reports a provider error without throwing and without logging the key", async () => {
    fetchMock.mockResolvedValue(new Response("forbidden for invitee@example.com", { status: 403 }));

    await expect(sendEmail(message, configured)).resolves.toEqual({
      sent: false,
      reason: "provider_error",
    });
    const logged = JSON.stringify(mocks.error.mock.calls);
    expect(logged).toContain("403");
    expect(logged).not.toContain("re_test_key");
    expect(logged).not.toContain("raw-token");
  });

  it("reports a network failure without throwing", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(sendEmail(message, configured)).resolves.toEqual({
      sent: false,
      reason: "provider_error",
    });
  });
});

describe("invitationEmail", () => {
  const input = {
    to: "invitee@example.com",
    appName: "SocialFlow AI",
    workspaceName: '<script>alert("x")</script>\nBcc: attacker@example.com',
    roleLabel: "Editor",
    acceptUrl: "https://app.example/invite/abc_DEF-123",
    expiresIn: "7 days",
  };

  it("escapes user-written values in the HTML body", () => {
    const email = invitationEmail(input);
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.html).toContain('href="https://app.example/invite/abc_DEF-123"');
  });

  it("keeps the subject on one line and puts the link in the text body", () => {
    const email = invitationEmail(input);
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.text).toContain(input.acceptUrl);
    expect(email.to).toBe(input.to);
  });

  it("escapeHtml covers the five special characters", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
});
