import "server-only";

import { getPlatformCapabilities } from "../capabilities";
import type { SocialAdapter } from "../types";

import {
  deleteInstagramComment,
  fetchInstagramComments,
  replyToInstagramComment,
  setInstagramCommentHidden,
} from "./comments";
import { fetchInstagramAccountMetrics, fetchInstagramPostMetrics } from "./insights";
import { fetchInstagramConversations, sendInstagramMessage } from "./messages";
import {
  exchangeInstagramCode,
  getInstagramAuthorizationUrl,
  listInstagramAccounts,
  refreshInstagramToken,
} from "./oauth";
import { findRecentInstagramPost, publishToInstagram, validateInstagramPost } from "./publish";
import { parseInstagramWebhook, verifyInstagramWebhook } from "./webhooks";

/** Instagram adapter (Instagram Login, professional accounts). No `revoke`: none is documented. */
export const instagramAdapter: SocialAdapter = {
  platform: "instagram",
  capabilities: getPlatformCapabilities("instagram"),

  getAuthorizationUrl: getInstagramAuthorizationUrl,
  exchangeCode: exchangeInstagramCode,
  refreshToken: refreshInstagramToken,
  listConnectableAccounts: listInstagramAccounts,

  validatePost: validateInstagramPost,
  publish: publishToInstagram,
  findRecentPost: findRecentInstagramPost,

  fetchComments: fetchInstagramComments,
  replyToComment: replyToInstagramComment,
  setCommentHidden: setInstagramCommentHidden,
  deleteComment: deleteInstagramComment,
  fetchConversations: fetchInstagramConversations,
  sendMessage: sendInstagramMessage,

  fetchAccountMetrics: fetchInstagramAccountMetrics,
  fetchPostMetrics: fetchInstagramPostMetrics,

  verifyWebhook: verifyInstagramWebhook,
  parseWebhook: parseInstagramWebhook,
};

export { instagramOptionsSchema } from "./publish";
export { subscribeInstagramWebhooks, verifyInstagramWebhookChallenge } from "./webhooks";
