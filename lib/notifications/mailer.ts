import "server-only";

import { env } from "@/config/env";
import { logger } from "@/lib/logger";

import { EmailProviderError, type EmailMessage, type EmailProvider } from "./provider";
import { resendProvider } from "./resend";

/**
 * Application email (invitations, alerts). docs/PROJECT_ARCHITECTURE.md section 11.
 *
 * Sends through the configured provider's HTTPS API with fetch. Auth emails (verification,
 * password reset) are NOT sent here: Supabase sends those through its SMTP settings.
 *
 * Without `EMAIL_PROVIDER`, `EMAIL_API_KEY` and `EMAIL_FROM` nothing is sent: the mailer
 * logs a redacted line and reports `{ sent: false, reason: "not_configured" }`. It never throws.
 */

export type { EmailMessage, EmailProvider, OutgoingEmail } from "./provider";

export type SendEmailFailureReason = "not_configured" | "unknown_provider" | "provider_error";

export type SendEmailResult =
  | { sent: true; id: string | null }
  | { sent: false; reason: SendEmailFailureReason };

const PROVIDERS: Readonly<Record<string, EmailProvider>> = {
  [resendProvider.name]: resendProvider,
};

export type MailerConfig = {
  provider?: string;
  apiKey?: string;
  from?: string;
};

function readConfig(): MailerConfig {
  return { provider: env.EMAIL_PROVIDER, apiKey: env.EMAIL_API_KEY, from: env.EMAIL_FROM };
}

/**
 * Sends one email. Returns whether it was sent; never throws.
 *
 * @param config Overrides the environment. For tests.
 */
export async function sendEmail(
  message: EmailMessage,
  config: MailerConfig = readConfig(),
): Promise<SendEmailResult> {
  const providerName = config.provider?.trim().toLowerCase();

  if (!providerName || !config.apiKey || !config.from) {
    // The logger masks the address; the subject and body are not logged at all.
    logger.info("Email not sent: no email provider is configured", { to: message.to });
    return { sent: false, reason: "not_configured" };
  }

  const provider = PROVIDERS[providerName];
  if (!provider) {
    logger.error("Email not sent: unknown EMAIL_PROVIDER", { provider: providerName });
    return { sent: false, reason: "unknown_provider" };
  }

  try {
    const { id } = await provider.send({ ...message, from: config.from }, config.apiKey);
    logger.info("Email sent", { provider: provider.name, to: message.to, messageId: id });
    return { sent: true, id };
  } catch (error) {
    logger.error("Email not sent: the provider refused or did not answer", {
      provider: provider.name,
      to: message.to,
      status: error instanceof EmailProviderError ? error.status : null,
      reason: error instanceof Error ? error.name : "unknown",
    });
    return { sent: false, reason: "provider_error" };
  }
}
