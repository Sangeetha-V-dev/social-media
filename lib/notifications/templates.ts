import type { EmailMessage } from "./provider";

/**
 * Email bodies. Pure functions: every value that comes from a user (workspace name,
 * inviter) is escaped before it goes into HTML.
 */

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// CR, LF and the Unicode line and paragraph separators (U+2028, U+2029).
const LINE_BREAKS = new RegExp("[\r\n" + String.fromCharCode(0x2028, 0x2029) + "]+", "g");

/** Removes line breaks so a value cannot add lines to a subject. */
function singleLine(value: string): string {
  return value.replace(LINE_BREAKS, " ").trim();
}

export type NotificationEmailInput = {
  to: string;
  appName: string;
  /** The notification's title; becomes the subject. */
  title: string;
  /** A short summary. Never a token, and never the full text of a private message. */
  body: string | null;
  /** Absolute https link into the app, or null. */
  actionUrl: string | null;
};

/** The email form of an in-app notification (`notify()` with `email: true`). */
export function notificationEmail(input: NotificationEmailInput): EmailMessage {
  const title = singleLine(input.title);
  const appName = singleLine(input.appName);
  const body = input.body?.trim() ?? "";

  const text = [
    title,
    ...(body ? ["", body] : []),
    ...(input.actionUrl ? ["", `Open in ${appName}:`, input.actionUrl] : []),
    "",
    `You can choose which emails ${appName} sends you in Settings, under Notifications.`,
  ].join("\n");

  const html = [
    `<p><strong>${escapeHtml(title)}</strong></p>`,
    ...(body ? [`<p>${escapeHtml(body)}</p>`] : []),
    ...(input.actionUrl
      ? [`<p><a href="${escapeHtml(input.actionUrl)}">Open in ${escapeHtml(appName)}</a></p>`]
      : []),
    `<p>You can choose which emails ${escapeHtml(appName)} sends you in Settings, under Notifications.</p>`,
  ].join("\n");

  return { to: input.to, subject: `${appName}: ${title}`, text, html };
}

export type InvitationEmailInput = {
  to: string;
  appName: string;
  workspaceName: string;
  /** Role as shown to people, for example "Editor". */
  roleLabel: string;
  /** Absolute link to `/invite/<token>`. */
  acceptUrl: string;
  /** For example "7 days". */
  expiresIn: string;
};

/**
 * Invitation email. The text is the same whether or not the address already has an
 * account, so the email (like the action) does not reveal who is registered.
 */
export function invitationEmail(input: InvitationEmailInput): EmailMessage {
  const workspace = singleLine(input.workspaceName);
  const appName = singleLine(input.appName);
  const role = singleLine(input.roleLabel);

  const text = [
    `You have been invited to join the workspace "${workspace}" on ${appName} as ${role}.`,
    "",
    "Accept the invitation:",
    input.acceptUrl,
    "",
    `Sign in, or create an account, with this email address (${input.to}) to accept.`,
    `The link works once and expires in ${input.expiresIn}.`,
    "",
    "If you did not expect this invitation, you can ignore this email.",
  ].join("\n");

  const html = [
    `<p>You have been invited to join the workspace <strong>${escapeHtml(workspace)}</strong> on ${escapeHtml(appName)} as <strong>${escapeHtml(role)}</strong>.</p>`,
    `<p><a href="${escapeHtml(input.acceptUrl)}">Accept the invitation</a></p>`,
    `<p>Sign in, or create an account, with this email address (${escapeHtml(input.to)}) to accept. The link works once and expires in ${escapeHtml(input.expiresIn)}.</p>`,
    "<p>If you did not expect this invitation, you can ignore this email.</p>",
  ].join("\n");

  return {
    to: input.to,
    subject: `Invitation to join ${workspace} on ${appName}`,
    text,
    html,
  };
}
