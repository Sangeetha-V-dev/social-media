import "server-only";

import { getPlatformCapabilities } from "../capabilities";
import type { SocialAdapter } from "../types";

import {
  deleteYouTubeComment,
  fetchYouTubeComments,
  replyToYouTubeComment,
  setYouTubeCommentHidden,
} from "./comments";
import { fetchYouTubeAccountMetrics, fetchYouTubePostMetrics } from "./insights";
import {
  exchangeYouTubeCode,
  getYouTubeAuthorizationUrl,
  listYouTubeChannels,
  refreshYouTubeToken,
  revokeYouTubeToken,
} from "./oauth";
import { findRecentYouTubeVideo, publishToYouTube, validateYouTubePost } from "./publish";
import { parseYouTubeWebhook, verifyYouTubeWebhook } from "./webhooks";

/** YouTube adapter. No messaging: YouTube has no messaging API. */
export const youtubeAdapter: SocialAdapter = {
  platform: "youtube",
  capabilities: getPlatformCapabilities("youtube"),

  getAuthorizationUrl: getYouTubeAuthorizationUrl,
  exchangeCode: exchangeYouTubeCode,
  refreshToken: refreshYouTubeToken,
  listConnectableAccounts: listYouTubeChannels,
  revoke: revokeYouTubeToken,

  validatePost: validateYouTubePost,
  publish: publishToYouTube,
  findRecentPost: findRecentYouTubeVideo,

  fetchComments: fetchYouTubeComments,
  replyToComment: replyToYouTubeComment,
  setCommentHidden: setYouTubeCommentHidden,
  deleteComment: deleteYouTubeComment,

  fetchAccountMetrics: fetchYouTubeAccountMetrics,
  fetchPostMetrics: fetchYouTubePostMetrics,

  verifyWebhook: verifyYouTubeWebhook,
  parseWebhook: parseYouTubeWebhook,
};

export { youtubeOptionsSchema } from "./publish";
export { YOUTUBE_PUSH_HUB_URL, youtubePushTopic } from "./constants";
export { getYouTubePushSecret, verifyYouTubePushChallenge } from "./webhooks";
