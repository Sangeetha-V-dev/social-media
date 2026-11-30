import type { PlatformId } from "@/config/platforms";

/**
 * Types and fixed wording of the social accounts feature. Client-safe: no secrets, no I/O.
 * Nothing here ever carries a token, an authorization code or an OAuth state value.
 */

export const ACCOUNT_STATUSES = ["active", "expiring_soon", "needs_reauth", "disconnected", "error"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export function isAccountStatus(value: unknown): value is AccountStatus {
  return typeof value === "string" && (ACCOUNT_STATUSES as readonly string[]).includes(value);
}

/** What one connected account can do (stored in `social_accounts.capabilities`). */
export type AccountCapabilitiesDto = {
  publish: {
    text: boolean;
    image: boolean;
    video: boolean;
    carousel: boolean;
    story: boolean;
    poll: boolean;
    link: boolean;
  };
  comments: { read: boolean; reply: boolean; hide: boolean; delete: boolean };
  messaging: { read: boolean; send: boolean; replyWindowHours: number | null };
  analytics: { account: boolean; post: boolean };
  webhooks: boolean;
  limits: { maxTextLength: number; maxMedia: number; maxHashtags?: number };
};

export type SocialAccountDto = {
  id: string;
  platform: PlatformId;
  accountType: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  profileUrl: string | null;
  status: AccountStatus;
  grantedScopes: string[];
  /** Null when the stored value cannot be read: shown as "not known", never guessed. */
  capabilities: AccountCapabilitiesDto | null;
  /** ISO time, or null when the platform gives no expiry. */
  tokenExpiresAt: string | null;
  lastSyncedAt: string | null;
  /** Plain-language reason of the last problem. Never a token. */
  lastError: string | null;
  connectedAt: string;
  /** False when the platform is switched off in this environment: it cannot be reconnected. */
  platformEnabled: boolean;
};

/** An account the composer can post to. */
export type PublishTargetDto = {
  id: string;
  platform: PlatformId;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  status: Extract<AccountStatus, "active" | "expiring_soon">;
  publish: AccountCapabilitiesDto["publish"];
  limits: AccountCapabilitiesDto["limits"];
};

/** A platform offered in the "Connect account" dialog. Only enabled platforms are listed. */
export type ConnectablePlatformDto = {
  platform: PlatformId;
  displayName: string;
  /** False when the platform app credentials are missing in this environment. */
  configured: boolean;
  /** What the person needs before connecting. */
  requirements: string[];
  /** What this app can do on the platform (from the capability matrix). */
  supported: string[];
  /** What it cannot do, said plainly. */
  notSupported: string[];
  /** Documented limits and how long the connection lasts. */
  limits: string[];
};

/** One Page, channel or profile on the selection screen. No tokens. */
export type SelectableAccountDto = {
  externalAccountId: string;
  accountType: string;
  displayName: string;
  username: string | null;
  avatarUrl: string | null;
  /** Why it cannot be added, or null when it can. */
  unavailableReason: string | null;
  /** True when this account is already connected to the workspace (it will be reconnected). */
  alreadyConnected: boolean;
};

export type PendingSelectionDto = {
  stateId: string;
  platform: PlatformId;
  accounts: SelectableAccountDto[];
};

export type ConnectedAccountsResultDto = {
  /** Accounts that were saved. */
  connected: number;
  platform: PlatformId;
};

export type DisconnectResultDto = {
  /** True when the platform confirmed that it removed this app's access. */
  revokedAtPlatform: boolean;
};

// ---------------------------------------------------------------------------
// Short codes carried by `/accounts?error=<code>`. Details stay in the server log.
// ---------------------------------------------------------------------------

export const CONNECT_ERROR_CODES = [
  "state_invalid",
  "cancelled",
  "exchange_failed",
  "no_accounts",
  "limit_reached",
  "forbidden",
  "platform_unavailable",
  "selection_expired",
  "save_failed",
] as const;
export type ConnectErrorCode = (typeof CONNECT_ERROR_CODES)[number];

export function isConnectErrorCode(value: unknown): value is ConnectErrorCode {
  return typeof value === "string" && (CONNECT_ERROR_CODES as readonly string[]).includes(value);
}

export const CONNECT_ERROR_MESSAGES: Record<ConnectErrorCode, { title: string; description: string }> = {
  state_invalid: {
    title: "The connection could not be finished",
    description:
      "The connection request expired or was already used. Nothing was connected. Start again with “Connect account”.",
  },
  cancelled: {
    title: "Connection cancelled",
    description: "You cancelled at the platform, so nothing was connected. You can try again whenever you like.",
  },
  exchange_failed: {
    title: "The platform did not complete the connection",
    description: "Nothing was connected. Try again in a moment; if it keeps happening, check the platform's requirements.",
  },
  no_accounts: {
    title: "No account to connect was found",
    description:
      "The platform returned no Page, channel or professional account that this login can manage. Check the requirements and try again.",
  },
  limit_reached: {
    title: "Plan limit reached",
    description:
      "This workspace already has as many connected accounts as its plan allows. Disconnect an account or upgrade the plan.",
  },
  forbidden: {
    title: "You cannot connect accounts",
    description: "Only a workspace owner or admin can connect accounts.",
  },
  platform_unavailable: {
    title: "This platform is not available",
    description: "The platform is not enabled or not set up in this environment.",
  },
  selection_expired: {
    title: "The selection expired",
    description: "The list of accounts is kept for 10 minutes only. Start again with “Connect account”.",
  },
  save_failed: {
    title: "The account could not be saved",
    description: "Something went wrong on our side and nothing was connected. Try again in a moment.",
  },
};

// ---------------------------------------------------------------------------
// Requirements shown before the redirect (docs/SOCIAL_API_INTEGRATIONS.md).
// These are facts about the official APIs and about what this app has built.
// ---------------------------------------------------------------------------

export type PlatformRequirementNotes = {
  requirements: string[];
  /** Things people often expect that are not possible. */
  notSupported: string[];
  /** How long a connection lasts and what happens when it ends. */
  connection: string;
};

export const PLATFORM_REQUIREMENT_NOTES: Partial<Record<PlatformId, PlatformRequirementNotes>> = {
  facebook: {
    requirements: [
      "A Facebook Page. Personal profiles and Groups cannot be connected: Facebook's API does not allow it.",
      "A role on the Page that lets you create content or moderate.",
    ],
    notSupported: ["Polls", "Page stories"],
    connection:
      "Facebook gives no expiry date for a Page connection and there is no automatic renewal. If Facebook ends it (for example after a password change), you reconnect here.",
  },
  instagram: {
    requirements: [
      "An Instagram professional account (Business or Creator). Personal accounts cannot be connected.",
      "You sign in with Instagram; a linked Facebook Page is not needed.",
    ],
    notSupported: ["Text-only posts", "Clickable links in captions", "Polls"],
    connection: "The connection lasts 60 days and is renewed automatically while the account stays connected.",
  },
  linkedin: {
    requirements: [
      "A LinkedIn member account. Posts go to your own profile.",
      "Company Pages cannot be connected yet.",
    ],
    notSupported: [
      "Video posts and polls",
      "Comments, statistics and messages for a personal profile (LinkedIn restricts these to approved Company Page apps)",
    ],
    connection:
      "The connection lasts 60 days. LinkedIn does not let this app renew it automatically, so you reconnect when it expires.",
  },
  youtube: {
    requirements: [
      "A Google account that owns a YouTube channel.",
      "On Google's consent screen, leave all requested permissions ticked: an unticked permission switches the matching feature off.",
    ],
    notSupported: ["Community posts", "Marking a video as a Short", "Direct messages"],
    connection: "The connection is renewed automatically until you remove this app's access in your Google account.",
  },
};
