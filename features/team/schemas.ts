import { z } from "zod";

import { emailSchema, uuidSchema, workspaceSlugSchema } from "@/lib/validations/common";

import { INVITABLE_ROLES } from "./types";

/**
 * Zod schemas of the team feature. Pure and client-safe; the Server Actions always
 * validate with them again.
 */

/** Never `owner`: ownership moves only through `transferOwnershipAction`. */
export const invitableRoleSchema = z.enum(INVITABLE_ROLES, "Choose a role");

/**
 * Raw invitation token from the email link: 32 random bytes as base64url (43 characters).
 * The range leaves room to change the length later without breaking old links.
 */
export const invitationTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{32,128}$/, "Invalid invitation link");

export const inviteMemberSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  email: emailSchema,
  role: invitableRoleSchema,
});

export const invitationActionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  invitationId: uuidSchema,
});

export const acceptInvitationSchema = z.object({
  token: invitationTokenSchema,
});

export const changeMemberRoleSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  memberId: uuidSchema,
  role: invitableRoleSchema,
});

export const memberActionSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  memberId: uuidSchema,
});

export const transferOwnershipSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
  memberId: uuidSchema,
  /** The owner confirmed the transfer in the dialog. */
  confirm: z.literal(true, "Confirm the transfer"),
});

export const leaveWorkspaceSchema = z.object({
  workspaceSlug: workspaceSlugSchema,
});

export type InviteMemberInput = z.input<typeof inviteMemberSchema>;
export type InvitationActionInput = z.input<typeof invitationActionSchema>;
export type AcceptInvitationInput = z.input<typeof acceptInvitationSchema>;
export type ChangeMemberRoleInput = z.input<typeof changeMemberRoleSchema>;
export type MemberActionInput = z.input<typeof memberActionSchema>;
export type TransferOwnershipInput = z.input<typeof transferOwnershipSchema>;
export type LeaveWorkspaceInput = z.input<typeof leaveWorkspaceSchema>;
