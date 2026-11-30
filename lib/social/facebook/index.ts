import "server-only";

import { getPlatformCapabilities } from "../capabilities";
import type { SocialAdapter } from "../types";

import { deleteFacebookComment, fetchFacebookComments, replyToFacebookComment, setFacebookCommentHidden } from "./comments";
import { fetchFacebookAccountMetrics, fetchFacebookPostMetrics } from "./insights";
import { fetchFacebookConversations, sendFacebookMessage } from "./messages";
import { exchangeFacebookCode, getFacebookAuthorizationUrl, listFacebookPages } from "./oauth";
import { findRecentFacebookPost, publishToFacebook, validateFacebookPost } from "./publish";
import { parseFacebookWebhook, verifyFacebookWebhook } from "./webhooks";

/** Facebook Pages adapter. No `refreshToken` (Page tokens do not expire) and no `revoke` (see oauth.ts). */
export const facebookAdapter: SocialAdapter = {
  platform: "facebook",
  capabilities: getPlatformCapabilities("facebook"),

  getAuthorizationUrl: getFacebookAuthorizationUrl,
  exchangeCode: exchangeFacebookCode,
  listConnectableAccounts: listFacebookPages,

  validatePost: validateFacebookPost,
  publish: publishToFacebook,
  findRecentPost: findRecentFacebookPost,

  fetchComments: fetchFacebookComments,
  replyToComment: replyToFacebookComment,
  setCommentHidden: setFacebookCommentHidden,
  deleteComment: deleteFacebookComment,
  fetchConversations: fetchFacebookConversations,
  sendMessage: sendFacebookMessage,

  fetchAccountMetrics: fetchFacebookAccountMetrics,
  fetchPostMetrics: fetchFacebookPostMetrics,

  verifyWebhook: verifyFacebookWebhook,
  parseWebhook: parseFacebookWebhook,
};

export { checkFacebookPageToken } from "./oauth";
export { facebookOptionsSchema } from "./publish";
export {
  subscribeFacebookPageWebhooks,
  unsubscribeFacebookPageWebhooks,
  verifyFacebookWebhookChallenge,
} from "./webhooks";
