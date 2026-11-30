// @vitest-environment node
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  acceptInvitationSchema,
  changeMemberRoleSchema,
  invitationActionSchema,
  invitationTokenSchema,
  inviteMemberSchema,
  memberActionSchema,
  transferOwnershipSchema,
} from "./schemas";
import { generateInvitationToken, hashInvitationToken, invitationExpiry } from "./tokens";

const MEMBER_ID = "cccccccc-0000-4000-8000-000000000001";

describe("inviteMemberSchema", () => {
  it("trims and lower-cases the email", () => {
    const parsed = inviteMemberSchema.parse({
      workspaceSlug: "acme",
      email: "  New.Person@Example.COM ",
      role: "editor",
    });
    expect(parsed.email).toBe("new.person@example.com");
  });

  it.each(["admin", "editor", "contributor", "viewer"])("accepts the role %s", (role) => {
    expect(
      inviteMemberSchema.safeParse({ workspaceSlug: "acme", email: "a@example.com", role }).success,
    ).toBe(true);
  });

  it.each([
    ["the owner role", { workspaceSlug: "acme", email: "a@example.com", role: "owner" }],
    ["an unknown role", { workspaceSlug: "acme", email: "a@example.com", role: "superuser" }],
    ["a missing role", { workspaceSlug: "acme", email: "a@example.com" }],
    ["a bad email", { workspaceSlug: "acme", email: "not-an-email", role: "viewer" }],
    ["an empty email", { workspaceSlug: "acme", email: "", role: "viewer" }],
    ["a bad slug", { workspaceSlug: "Acme Inc", email: "a@example.com", role: "viewer" }],
  ])("refuses %s", (_label, input) => {
    expect(inviteMemberSchema.safeParse(input).success).toBe(false);
  });
});

describe("member and invitation id schemas", () => {
  it("need a UUID", () => {
    expect(memberActionSchema.safeParse({ workspaceSlug: "acme", memberId: MEMBER_ID }).success).toBe(true);
    expect(memberActionSchema.safeParse({ workspaceSlug: "acme", memberId: "1" }).success).toBe(false);
    expect(invitationActionSchema.safeParse({ workspaceSlug: "acme", invitationId: "x" }).success).toBe(false);
    expect(
      invitationActionSchema.safeParse({ workspaceSlug: "acme", invitationId: MEMBER_ID }).success,
    ).toBe(true);
  });

  it("changeMemberRoleSchema never accepts owner", () => {
    const base = { workspaceSlug: "acme", memberId: MEMBER_ID };
    expect(changeMemberRoleSchema.safeParse({ ...base, role: "admin" }).success).toBe(true);
    expect(changeMemberRoleSchema.safeParse({ ...base, role: "owner" }).success).toBe(false);
  });

  it("transferOwnershipSchema needs the explicit confirmation", () => {
    const base = { workspaceSlug: "acme", memberId: MEMBER_ID };
    expect(transferOwnershipSchema.safeParse({ ...base, confirm: true }).success).toBe(true);
    expect(transferOwnershipSchema.safeParse({ ...base, confirm: false }).success).toBe(false);
    expect(transferOwnershipSchema.safeParse({ ...base, confirm: "true" }).success).toBe(false);
    expect(transferOwnershipSchema.safeParse(base).success).toBe(false);
  });
});

describe("invitation tokens", () => {
  it("generates a random base64url token that the schema accepts", () => {
    const first = generateInvitationToken();
    const second = generateInvitationToken();

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.token).not.toBe(second.token);
    expect(invitationTokenSchema.safeParse(first.token).success).toBe(true);
    expect(acceptInvitationSchema.safeParse({ token: first.token }).success).toBe(true);
  });

  it("stores the lower-case hex SHA-256 of the raw token, as accept_invitation expects", () => {
    const { token, tokenHash } = generateInvitationToken();
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(tokenHash).not.toContain(token);
    // Known vector: sha256("abc").
    expect(hashInvitationToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it.each(["", "short", "has space in the middle of the token value", "../../etc/passwd", "a".repeat(129)])(
    "refuses the malformed token %j",
    (token) => {
      expect(invitationTokenSchema.safeParse(token).success).toBe(false);
    },
  );

  it("expires seven days after it is created", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    expect(invitationExpiry(now).toISOString()).toBe("2026-01-08T00:00:00.000Z");
  });
});
