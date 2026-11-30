import type { Json } from "@/types/database.types";

export {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetFilter,
  toKeysetPage,
  type KeysetCursor,
  type KeysetDirection,
  type KeysetPage,
} from "./keyset";

export const AUDIT_ACTOR_TYPES = ["user", "system", "automation", "webhook"] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

/** One audit entry. `metadata` and `userAgent` are untrusted text: render them as plain text. */
export type ActivityLogDto = {
  id: string;
  /** Dotted machine name, for example `member.role_changed`. */
  action: string;
  actorType: AuditActorType;
  /** Null for system entries and for users whose account was deleted. */
  actorId: string | null;
  /** Name (or email) of the actor when they are still a member; otherwise null. */
  actorName: string | null;
  entityType: string | null;
  entityId: string | null;
  metadata: Json;
  ipAddress: string | null;
  userAgent: string | null;
  /** ISO timestamp, exactly as stored. */
  createdAt: string;
};

/** A person the "Person" filter can be set to. */
export type AuditActorOptionDto = {
  userId: string;
  label: string;
};

export const AUDIT_PAGE_SIZE = 25;
