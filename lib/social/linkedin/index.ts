import "server-only";

import { getPlatformCapabilities } from "../capabilities";
import type { SocialAdapter } from "../types";

import { deleteLinkedInComment, fetchLinkedInComments, replyToLinkedInComment } from "./comments";
import { fetchLinkedInAccountMetrics, fetchLinkedInPostMetrics } from "./insights";
import {
  exchangeLinkedInCode,
  getLinkedInAuthorizationUrl,
  listLinkedInAccounts,
  refreshLinkedInToken,
} from "./oauth";
import { publishToLinkedIn, validateLinkedInPost } from "./publish";
import { parseLinkedInWebhook, verifyLinkedInWebhook } from "./webhooks";

/**
 * LinkedIn adapter. Absent on purpose: `revoke` (no documented endpoint), `findRecentPost`
 * (a member's posts cannot be listed), `setCommentHidden` (no such endpoint), messaging
 * (the Messages API is partner-only and forbids automated sends).
 */
export const linkedinAdapter: SocialAdapter = {
  platform: "linkedin",
  capabilities: getPlatformCapabilities("linkedin"),

  getAuthorizationUrl: getLinkedInAuthorizationUrl,
  exchangeCode: exchangeLinkedInCode,
  refreshToken: refreshLinkedInToken,
  listConnectableAccounts: listLinkedInAccounts,

  validatePost: validateLinkedInPost,
  publish: publishToLinkedIn,

  fetchComments: fetchLinkedInComments,
  replyToComment: replyToLinkedInComment,
  deleteComment: deleteLinkedInComment,

  fetchAccountMetrics: fetchLinkedInAccountMetrics,
  fetchPostMetrics: fetchLinkedInPostMetrics,

  verifyWebhook: verifyLinkedInWebhook,
  parseWebhook: parseLinkedInWebhook,
};

export { linkedinOptionsSchema } from "./publish";
export { buildLinkedInChallengeResponse } from "./webhooks";
