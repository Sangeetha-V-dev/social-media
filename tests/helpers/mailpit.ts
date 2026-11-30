/**
 * Reads auth emails from the LOCAL mail catcher (Mailpit, started by `npx supabase start`).
 * Test-only. Nothing here talks to a real mailbox.
 *
 * Mailpit REST API used: GET /api/v1/search?query=to:"<address>" and GET /api/v1/message/{id}.
 */

const MAILPIT_URL = (process.env.MAILPIT_URL ?? "http://127.0.0.1:54324").replace(/\/$/, "");

/** Which email to look for; matched on the `type` parameter of the link. */
export type AuthLinkKind = "confirmation" | "recovery" | "invite";

const LINK_TYPES: Readonly<Record<AuthLinkKind, readonly string[]>> = {
  confirmation: ["email", "signup"],
  recovery: ["recovery"],
  invite: ["invite"],
};

type MailpitSummary = { ID: string; Created: string };
type MailpitSearchResult = { messages?: MailpitSummary[] };
type MailpitMessage = { HTML?: string; Text?: string };

export type WaitForAuthLinkOptions = {
  /** How long to keep polling. Default 20 seconds. */
  timeoutMs?: number;
  /** Ignore emails received before this moment. */
  since?: Date;
};

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${MAILPIT_URL}${path}`);
  if (!response.ok) throw new Error(`Mailpit answered ${response.status} for ${path}`);
  return (await response.json()) as T;
}

/** All `/auth/confirm` links in an email body, with HTML entities in the query decoded. */
export function extractAuthLinks(message: MailpitMessage): URL[] {
  const body = `${message.HTML ?? ""}\n${message.Text ?? ""}`.replaceAll("&amp;", "&");
  const links: URL[] = [];
  for (const match of body.matchAll(/https?:\/\/[^\s"'<>)\]]+\/auth\/confirm\?[^\s"'<>)\]]+/g)) {
    try {
      links.push(new URL(match[0]));
    } catch {
      // Not a URL after all; ignore.
    }
  }
  return links;
}

async function findAuthLink(
  address: string,
  kind: AuthLinkKind,
  since: Date | undefined,
): Promise<URL | null> {
  const query = encodeURIComponent(`to:"${address}"`);
  const result = await getJson<MailpitSearchResult>(`/api/v1/search?query=${query}&limit=20`);

  // Mailpit lists the newest message first.
  for (const summary of result.messages ?? []) {
    if (since && new Date(summary.Created).getTime() < since.getTime()) continue;
    const message = await getJson<MailpitMessage>(`/api/v1/message/${summary.ID}`);
    const link = extractAuthLinks(message).find((url) =>
      LINK_TYPES[kind].includes(url.searchParams.get("type") ?? ""),
    );
    if (link) return link;
  }
  return null;
}

/**
 * Waits for the newest confirmation, recovery or invitation email sent to `address`
 * and returns its link as a path with query (`/auth/confirm?token_hash=…`), so the
 * test opens it on its own base URL.
 */
export async function waitForAuthLink(
  address: string,
  kind: AuthLinkKind,
  { timeoutMs = 20_000, since }: WaitForAuthLinkOptions = {},
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const link = await findAuthLink(address.toLowerCase(), kind, since);
    if (link) return `${link.pathname}${link.search}`;
    if (Date.now() >= deadline) {
      throw new Error(
        `No ${kind} email for ${address} arrived in Mailpit (${MAILPIT_URL}) within ${timeoutMs} ms.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
