/** The small interface every email provider adapter implements. */

export type EmailMessage = {
  to: string;
  subject: string;
  /** Plain-text version. Always required. */
  text: string;
  /** Optional HTML version. Build it with escaped values only. */
  html?: string;
};

export type OutgoingEmail = EmailMessage & { from: string };

/** One provider adapter. Add a provider by implementing this and listing it in the mailer. */
export type EmailProvider = {
  readonly name: string;
  /** Sends one message. Throws `EmailProviderError` when the provider refuses it. */
  send(message: OutgoingEmail, apiKey: string): Promise<{ id: string | null }>;
};

export class EmailProviderError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "EmailProviderError";
    this.status = status;
  }
}
