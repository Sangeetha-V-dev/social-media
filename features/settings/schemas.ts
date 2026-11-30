import { z } from "zod";

import { passwordSchema } from "@/lib/validations/common";

/**
 * Zod schemas of the settings pages. Pure and client-safe; the Server Actions always
 * validate with them again.
 */

// --- Notification preferences ------------------------------------------------------------

/**
 * The preference rules live in lib/notifications/preferences.ts, because `notify()` enforces
 * them and `lib/` cannot import from a feature. They are re-exported here for the settings
 * page and its Server Action.
 */
export {
  ALWAYS_DELIVERED_NOTIFICATIONS,
  DEFAULT_NOTIFICATION_SETTINGS,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_IDS,
  isAlwaysDeliveredNotification,
  isNotificationEnabled,
  notificationCategoryOf,
  parseNotificationSettings,
  resolveNotificationChannels,
  serializeNotificationSettings,
  type NotificationCategoryId,
  type NotificationChannel,
  type NotificationChannelSettings,
  type NotificationSettings,
} from "@/lib/notifications/preferences";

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

// --- Password ----------------------------------------------------------------------------

export const changePasswordSchema = z
  .object({
    /** Checked against the account before anything changes. Never stored or logged. */
    currentPassword: z
      .string("Enter your current password")
      .min(1, "Enter your current password")
      .max(200, "Enter your current password"),
    password: passwordSchema,
    confirmPassword: z.string("Enter the new password again"),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "The two passwords are not the same",
  });

export type ChangePasswordInput = z.input<typeof changePasswordSchema>;
