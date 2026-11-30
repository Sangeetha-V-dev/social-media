import { z } from "zod";

import { passwordSchema } from "@/lib/validations/common";

/**
 * Zod schemas of the settings pages. Pure and client-safe; the Server Actions always
 * validate with them again.
 */

// --- Notification preferences ------------------------------------------------------------

/**
 * Notifications are grouped so the page stays short. `types` lists the `notifications.type`
 * values of each group (docs/DATABASE_SCHEMA.md 4.25) and `prefixes` catches the dotted
 * names used by team events (`member.role_changed`).
 */
export const NOTIFICATION_CATEGORIES = [
  {
    id: "publishing",
    label: "Publishing",
    description: "A post was published, or could not be published.",
    types: ["post_published", "post_failed"],
    prefixes: ["post."],
  },
  {
    id: "approvals",
    label: "Approvals",
    description: "A post or an AI reply is waiting for your approval.",
    types: ["approval_requested", "reply_needs_approval"],
    prefixes: ["approval."],
  },
  {
    id: "accounts",
    label: "Social accounts",
    description: "An account needs reconnecting or its access is about to expire.",
    types: ["account_needs_reauth"],
    prefixes: ["account.", "social_account."],
  },
  {
    id: "team",
    label: "Team",
    description: "Invitations accepted, role changes and ownership transfers.",
    types: ["invite_accepted"],
    prefixes: ["member.", "invitation.", "workspace."],
  },
  {
    id: "limits",
    label: "Plan limits",
    description: "The workspace reached a limit of its plan.",
    types: ["limit_reached"],
    prefixes: ["limit."],
  },
] as const;

export type NotificationCategoryId = (typeof NOTIFICATION_CATEGORIES)[number]["id"];
export type NotificationChannel = "inApp" | "email";
export type NotificationChannelSettings = { inApp: boolean; email: boolean };
export type NotificationSettings = Record<NotificationCategoryId, NotificationChannelSettings>;

export const NOTIFICATION_CATEGORY_IDS = NOTIFICATION_CATEGORIES.map((category) => category.id) as [
  NotificationCategoryId,
  ...NotificationCategoryId[],
];

/** Everything on: a user who never opened the page gets every notification. */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  publishing: { inApp: true, email: true },
  approvals: { inApp: true, email: true },
  accounts: { inApp: true, email: true },
  team: { inApp: true, email: true },
  limits: { inApp: true, email: true },
};

const channelSettingsSchema = z.strictObject({
  inApp: z.boolean("Choose on or off"),
  email: z.boolean("Choose on or off"),
});

/** Input of `updateNotificationSettingsAction`: both switches of every category, nothing else. */
export const updateNotificationSettingsSchema = z.strictObject({
  settings: z.strictObject({
    publishing: channelSettingsSchema,
    approvals: channelSettingsSchema,
    accounts: channelSettingsSchema,
    team: channelSettingsSchema,
    limits: channelSettingsSchema,
  }),
});

export type UpdateNotificationSettingsInput = z.input<typeof updateNotificationSettingsSchema>;

/** One category as stored in `profiles.notification_settings` (snake_case, like the database). */
const storedChannelSchema = z.object({
  in_app: z.boolean().optional().catch(undefined),
  email: z.boolean().optional().catch(undefined),
});

/**
 * `profiles.notification_settings` jsonb → settings for every category. The column starts
 * as `{}`; a switch that was never saved, or holds something that is not a boolean, takes
 * its default.
 */
export function parseNotificationSettings(json: unknown): NotificationSettings {
  const stored: Record<string, unknown> =
    json !== null && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : {};

  const settings = structuredClone(DEFAULT_NOTIFICATION_SETTINGS);
  for (const id of NOTIFICATION_CATEGORY_IDS) {
    const parsed = storedChannelSchema.safeParse(stored[id]);
    if (!parsed.success) continue;
    settings[id] = {
      inApp: parsed.data.in_app ?? settings[id].inApp,
      email: parsed.data.email ?? settings[id].email,
    };
  }
  return settings;
}

/** Settings → the jsonb value stored in `profiles.notification_settings`. */
export function serializeNotificationSettings(
  settings: NotificationSettings,
): Record<NotificationCategoryId, { in_app: boolean; email: boolean }> {
  const stored = {} as Record<NotificationCategoryId, { in_app: boolean; email: boolean }>;
  for (const id of NOTIFICATION_CATEGORY_IDS) {
    stored[id] = { in_app: settings[id].inApp, email: settings[id].email };
  }
  return stored;
}

/** The category of a `notifications.type` value, or null for a type no category covers. */
export function notificationCategoryOf(type: string): NotificationCategoryId | null {
  for (const category of NOTIFICATION_CATEGORIES) {
    if ((category.types as readonly string[]).includes(type)) return category.id;
    if (category.prefixes.some((prefix) => type.startsWith(prefix))) return category.id;
  }
  return null;
}

/**
 * Whether a notification of `type` should be delivered on `channel` for a user with these
 * stored settings. Types outside every category are always delivered: a switch must never
 * silently swallow something the user was not asked about.
 */
export function isNotificationEnabled(
  storedSettings: unknown,
  type: string,
  channel: NotificationChannel,
): boolean {
  const category = notificationCategoryOf(type);
  if (!category) return true;
  return parseNotificationSettings(storedSettings)[category][channel];
}

// --- Password ----------------------------------------------------------------------------

export const changePasswordSchema = z
  .object({
    password: passwordSchema,
    confirmPassword: z.string("Enter the new password again"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "The two passwords are not the same",
  });

export type ChangePasswordInput = z.input<typeof changePasswordSchema>;
