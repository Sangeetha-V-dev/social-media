import "server-only";

import { z } from "zod";

import { EmailProviderError, type EmailProvider } from "./provider";

/**
 * Resend adapter: one HTTPS call with fetch, no SDK.
 * API reference: https://resend.com/docs/api-reference/emails/send-email
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

const responseSchema = z.object({ id: z.string().optional() });

export const resendProvider: EmailProvider = {
  name: "resend",

  async send(message, apiKey) {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: message.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });

    if (!response.ok) {
      // The response body can repeat the recipient address, so only the status is kept.
      throw new EmailProviderError(`Resend answered with status ${response.status}`, response.status);
    }

    const parsed = responseSchema.safeParse(await response.json().catch(() => null));
    return { id: parsed.success ? (parsed.data.id ?? null) : null };
  },
};
