import type { Role } from "@/lib/dal/permissions";

/** Roles an invitation or a role change can give. Ownership moves only by transfer. */
export const INVITABLE_ROLES = ["admin", "editor", "contributor", "viewer"] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  owner: "Owner",
  admin: "Admin",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

/** One line per role, shown where a role is chosen. Mirrors the permission matrix. */
export const ROLE_DESCRIPTIONS: Readonly<Record<Role, string>> = {
  owner: "Full access, including billing, deleting the workspace and transferring ownership.",
  admin: "Manages the team, accounts, automations and settings.",
  editor: "Creates, schedules, publishes and approves posts, and replies to comments and messages.",
  contributor: "Writes posts and submits them for approval.",
  viewer: "Read-only access to posts, the inbox and analytics.",
};

export type MemberStatus = "active" | "suspended";

export type MemberDto = {
  memberId: string;
  userId: string;
  role: Role;
  status: MemberStatus;
  /** ISO timestamp. */
  joinedAt: string;
  fullName: string | null;
  avatarUrl: string | null;
  /** Only for owners and admins; null for everyone else. */
  email: string | null;
  /** True for the row of the signed-in user. */
  isSelf: boolean;
};

export type InvitationDto = {
  id: string;
  email: string;
  role: InvitableRole;
  /** ISO timestamps. */
  createdAt: string;
  expiresAt: string;
  /** Still pending in the database but past `expiresAt`: it can be re-sent or revoked. */
  isExpired: boolean;
};

/** What the signed-in user may do on the team page. The server re-checks every action. */
export type TeamViewerDto = {
  userId: string;
  memberId: string;
  role: Role;
  canInvite: boolean;
  canChangeRoles: boolean;
  canRemove: boolean;
  canTransferOwnership: boolean;
  /** Everyone except the owner. */
  canLeave: boolean;
};

export type SeatUsageDto = {
  /** Members plus pending invitations. */
  used: number;
  /** Null when the plan has no member limit. */
  limit: number | null;
  planName: string;
};

export type TeamDto = {
  workspace: { slug: string; name: string; timezone: string };
  viewer: TeamViewerDto;
  members: MemberDto[];
  /** Empty for roles that cannot manage invitations. */
  invitations: InvitationDto[];
  /** Null for roles that cannot invite, or when usage could not be read. */
  seats: SeatUsageDto | null;
};

/** Result of sending (or re-sending) an invitation. */
export type InvitationDeliveryDto = {
  emailSent: boolean;
  /**
   * The accept link, only when no email provider is configured on this server, so the admin
   * can pass it on by hand. Null whenever an email was sent or the provider failed.
   */
  inviteUrl: string | null;
};

export type InviteMemberResultDto = InvitationDeliveryDto & { invitation: InvitationDto };

export type AcceptInvitationResultDto = { slug: string };
