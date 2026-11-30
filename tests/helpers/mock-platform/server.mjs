// Mock of the four Tier 1 platforms' OAuth and publishing endpoints, for end-to-end and
// integration tests. Plain node:http, no dependency. It never talks to a real platform (it
// never fetches a media URL either) and every id, name and token it hands out is fake.
//
// The app reaches it through SOCIAL_API_BASE_URL_OVERRIDE, which turns
//   https://graph.facebook.com/v27.0/me/accounts
// into
//   http://127.0.0.1:4571/graph.facebook.com/v27.0/me/accounts
// so every route below is "/<real host>/<real path>".
//
// Switches. A test chooses what happens by setting two cookies for this server's origin
// before the browser is sent to the authorisation page:
//   mock_scenario = single        one account comes back (default)
//                   multi         several Pages / channels come back (Facebook, YouTube)
//                   none          the login manages no account
//                   cancel        the person presses "Cancel" at the platform
//                   exchange_fail the platform refuses the authorization code
//   mock_seed     = digits        makes the fake ids unique, so parallel tests do not collide
// The scenario travels inside the fake code and the fake tokens ("mock-<what>.<scenario>.<seed>.<n>"),
// so the server keeps no per-flow state and parallel tests cannot affect each other.
//
// Token refresh and revoke read the scenario from the token they are given:
//   "mock-youtube-refresh.refresh_revoked.<seed>.0"  -> Google answers invalid_grant
//   "mock-instagram-long.refresh_revoked.<seed>.0"   -> Instagram answers error 190
//
// Publishing. The scenario is read from the ACCESS TOKEN the adapter sends, so one social
// account has one scenario: "mock-facebook-page.publish_timeout.<seed>.0". Every scenario that
// is not in the list below (single, multi, …) publishes successfully.
//   publish_validation    the platform's 400 "invalid parameter" answer          (early)
//   publish_auth          the token is expired: Meta error 190, Google/LinkedIn 401; every
//                         publishing route answers this, reads included
//   publish_rate_limit    throttled, retry in 120 seconds: Meta error 80001/80002 with
//                         X-Business-Use-Case-Usage, LinkedIn and Google 429 + Retry-After (early)
//   publish_server_error  HTTP 500, nothing is created                            (late)
//   publish_timeout       the post IS created and recorded, then the socket is destroyed
//                         without an answer ("timeout after accept")              (late)
//   publish_timeout_lost  the socket is destroyed and NO post is created         (late)
//   publish_slow          asynchronous processing reports "in progress" twice before it is
//                         ready: Instagram container status, Facebook Reel status. Everything
//                         else behaves like success.
//   publish_upload        YouTube only: the upload session reports "nothing received", so the
//                         adapter really sends the file bytes (it needs a media URL it can
//                         read, see /__media). In every other scenario the session pretends
//                         the bytes have arrived when it is first asked for its status.
// "early" = the first writing request of the flow (Facebook feed/photos/videos/video_reels
// start, Instagram POST /media, LinkedIn images + posts, YouTube session start).
// "late"  = the request that makes the post public (Facebook feed, published photo, video,
// video_reels finish; Instagram media_publish; LinkedIn POST /rest/posts; the YouTube session
// request that completes the upload).
// Created posts are kept in memory and answer the "recent posts" reads the adapters use to
// verify an unknown outcome (Facebook /published_posts, Instagram GET /media, YouTube session).
//
// Control routes (never logged, no tokens in any answer):
//   GET  /__health                    { ok, mock, publish: true }
//   GET  /__requests?seed=<seed>      { requests: [{ method, path, seed }] }
//   GET  /__posts?seed=<seed>         { posts: [{ seed, platform, accountId, externalPostId, text, title, createdAt }] }
//   POST /__reset?seed=<seed>         (or DELETE) forgets the posts, requests and unfinished
//                                     uploads of one seed: { ok, seed, cleared: { posts, requests } }
//   GET  /__media?size=<bytes>        a fake file of that size (honours Range), for flows in
//                                     which the adapter itself reads the media file

import { createServer } from "node:http";

import {
  MOCK_PLATFORM_HOST,
  MOCK_PLATFORM_PORT,
  MOCK_PLATFORM_URL,
  SCENARIO_COOKIE,
  SEED_COOKIE,
} from "./env.mjs";

/** Scenarios of the publishing routes, chosen by the scenario segment of the access token. */
export const MOCK_PUBLISH_SCENARIOS = /** @type {const} */ ([
  "publish_validation",
  "publish_auth",
  "publish_rate_limit",
  "publish_server_error",
  "publish_timeout",
  "publish_timeout_lost",
  "publish_slow",
  "publish_upload",
]);
const SCENARIOS = [
  "single",
  "multi",
  "none",
  "cancel",
  "exchange_fail",
  "refresh_revoked",
  ...MOCK_PUBLISH_SCENARIOS,
];
/** Seconds a throttled account is told to wait (`publish_rate_limit`). */
const RATE_LIMIT_SECONDS = 120;
/** How often asynchronous processing answers "in progress" in `publish_slow`. */
const SLOW_CHECKS = 2;
const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
const MAX_REMEMBERED_POSTS = 10_000;
const YT_SCOPE = "https://www.googleapis.com/auth/";
const YOUTUBE_SCOPES = ["youtube.upload", "youtube.force-ssl", "youtube.readonly", "yt-analytics.readonly"]
  .map((scope) => `${YT_SCOPE}${scope}`)
  .join(" ");
const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_manage_posts",
  "pages_read_engagement",
  "pages_manage_engagement",
  "pages_read_user_content",
  "pages_manage_metadata",
  "pages_messaging",
  "read_insights",
];
const INSTAGRAM_SCOPES =
  "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_manage_insights";

let counter = 0;

/** @param {string} what @param {string} scenario @param {string} seed */
export function mockToken(what, scenario, seed) {
  counter += 1;
  return `mock-${what}.${scenario}.${seed}.${counter}`;
}

/** @param {string | null | undefined} value */
function parseMockValue(value) {
  const [what, scenario, seed] = String(value ?? "").split(".");
  if (!what?.startsWith("mock-") || !SCENARIOS.includes(scenario ?? "") || !/^\d{1,12}$/.test(seed ?? "")) {
    return null;
  }
  return { what: what.slice(5), scenario: /** @type {string} */ (scenario), seed: /** @type {string} */ (seed) };
}

/** @param {string | undefined} header */
function parseCookies(header) {
  /** @type {Record<string, string>} */
  const cookies = {};
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

/** @param {import("node:http").IncomingMessage} request */
async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** @param {string} text @returns {Record<string, unknown>} */
function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** @param {unknown} value */
const str = (value) => (typeof value === "string" ? value : "");

/** Meta's date form: `2026-11-29T12:00:00+0000` (whole seconds). */
function metaTime(/** @type {string} */ iso) {
  return iso.replace(/\.\d{3}Z$/, "+0000");
}

/**
 * @typedef {"facebook" | "instagram" | "linkedin" | "youtube"} MockPlatform
 * @typedef {{ status: number; body: unknown; headers?: Record<string, string> }} MockReply
 * @typedef {{ seed: string; platform: MockPlatform; accountId: string; externalPostId: string; text: string; title: string | null; createdAt: string }} MockPost
 */

/**
 * Which publishing route a request is for. `id` is the account, container, post or session id.
 * @param {string} method @param {string} path
 * @returns {{ platform: MockPlatform; route: string; id: string } | null}
 */
function matchPublishRoute(method, path) {
  /** @type {[MockPlatform, string, string, RegExp][]} */
  const routes = [
    ["facebook", "feed", "POST", /^\/graph\.facebook\.com\/(\d+)\/feed$/],
    ["facebook", "photos", "POST", /^\/graph\.facebook\.com\/(\d+)\/photos$/],
    ["facebook", "videos", "POST", /^\/graph-video\.facebook\.com\/(\d+)\/videos$/],
    ["facebook", "reels", "POST", /^\/graph\.facebook\.com\/(\d+)\/video_reels$/],
    ["facebook", "reel_upload", "POST", /^\/rupload\.facebook\.com\/video-upload\/(\d+)$/],
    ["facebook", "list", "GET", /^\/graph\.facebook\.com\/(\d+)\/published_posts$/],
    ["facebook", "object", "GET", /^\/graph\.facebook\.com\/(\d[\d_]*)$/],
    ["instagram", "limit", "GET", /^\/graph\.instagram\.com\/(\d+)\/content_publishing_limit$/],
    ["instagram", "container", "POST", /^\/graph\.instagram\.com\/(\d+)\/media$/],
    ["instagram", "list", "GET", /^\/graph\.instagram\.com\/(\d+)\/media$/],
    ["instagram", "publish", "POST", /^\/graph\.instagram\.com\/(\d+)\/media_publish$/],
    ["instagram", "object", "GET", /^\/graph\.instagram\.com\/(\d+)$/],
    ["linkedin", "image_init", "POST", /^\/api\.linkedin\.com\/rest\/(images)$/],
    ["linkedin", "image_upload", "PUT", /^\/www\.linkedin\.com\/dms-uploads\/mock\/([\w-]+)$/],
    ["linkedin", "post", "POST", /^\/api\.linkedin\.com\/rest\/(posts)$/],
    ["youtube", "open", "POST", /^\/www\.googleapis\.com\/upload\/youtube\/v3\/(videos)$/],
    ["youtube", "session", "PUT", /^\/www\.googleapis\.com\/upload\/youtube\/v3\/(videos)$/],
  ];
  for (const [platform, route, routeMethod, pattern] of routes) {
    const match = routeMethod === method ? pattern.exec(path) : null;
    if (match) return { platform, route, id: match[1] ?? "" };
  }
  return null;
}

/**
 * The platform's own answer for a failing scenario, in the shape its adapter maps.
 * @param {MockPlatform} platform @param {string} scenario @param {string} accountId
 * @returns {MockReply | null} null when the scenario does not fail with an answer
 */
function publishFailure(platform, scenario, accountId) {
  const meta = platform === "facebook" || platform === "instagram";
  const fbtrace_id = "MOCKTRACE";
  if (scenario === "publish_validation") {
    if (meta) {
      return {
        status: 400,
        body: { error: { message: "(#100) Invalid parameter", type: "OAuthException", code: 100, fbtrace_id } },
      };
    }
    if (platform === "linkedin") {
      return {
        status: 400,
        body: { status: 400, code: "INVALID_ARGUMENT", serviceErrorCode: 100, message: "Mock: the post content is not valid." },
      };
    }
    const message = "The request metadata specifies an invalid video title.";
    return {
      status: 400,
      body: { error: { code: 400, message, errors: [{ message, domain: "youtube.video", reason: "invalidTitle" }] } },
    };
  }
  if (scenario === "publish_auth") {
    if (meta) {
      return {
        status: 400,
        body: {
          error: {
            message: "Error validating access token: Session has expired.",
            type: "OAuthException",
            code: 190,
            error_subcode: 463,
            fbtrace_id,
          },
        },
      };
    }
    if (platform === "linkedin") {
      return {
        status: 401,
        body: { status: 401, serviceErrorCode: 65601, code: "REVOKED_ACCESS_TOKEN", message: "The token used in the request has been revoked by the user." },
      };
    }
    const message = "Invalid Credentials";
    return {
      status: 401,
      body: { error: { code: 401, message, errors: [{ message, domain: "global", reason: "authError" }], status: "UNAUTHENTICATED" } },
    };
  }
  if (scenario === "publish_rate_limit") {
    if (meta) {
      // Meta sends no Retry-After: the wait is `estimated_time_to_regain_access` (minutes).
      const usage = {
        type: platform === "facebook" ? "pages" : "instagram",
        call_count: 100,
        total_cputime: 40,
        total_time: 40,
        estimated_time_to_regain_access: RATE_LIMIT_SECONDS / 60,
      };
      return {
        status: 400,
        headers: { "x-business-use-case-usage": JSON.stringify({ [accountId || "0"]: [usage] }) },
        body: {
          error: {
            message: "There have been too many calls to this account. Wait a bit and try again.",
            type: "OAuthException",
            code: platform === "facebook" ? 80001 : 80002,
            fbtrace_id,
          },
        },
      };
    }
    const headers = { "retry-after": String(RATE_LIMIT_SECONDS) };
    if (platform === "linkedin") {
      return { status: 429, headers, body: { status: 429, serviceErrorCode: 101, message: "Resource level throttle limit for calls to this resource is reached." } };
    }
    const message = "Rate limit exceeded.";
    return {
      status: 429,
      headers,
      body: { error: { code: 429, message, errors: [{ message, domain: "usageLimits", reason: "rateLimitExceeded" }] } },
    };
  }
  if (scenario === "publish_server_error") {
    if (meta) {
      return {
        status: 500,
        body: {
          error: {
            message: "An unexpected error has occurred. Please retry your request later.",
            type: "OAuthException",
            code: 2,
            is_transient: true,
            fbtrace_id,
          },
        },
      };
    }
    if (platform === "linkedin") return { status: 500, body: { status: 500, message: "Internal Server Error" } };
    const message = "Backend Error";
    return {
      status: 500,
      body: { error: { code: 500, message, errors: [{ message, domain: "global", reason: "backendError" }] } },
    };
  }
  return null;
}

/** The fake accounts of one login. Ids contain the seed. */
export function mockAccounts(seed) {
  return {
    facebookPages: [
      { id: `1000${seed}01`, name: `Mock Bakery ${seed}`, tasks: ["ANALYZE", "MODERATE", "CREATE_CONTENT"] },
      { id: `1000${seed}02`, name: `Mock Bookshop ${seed}`, tasks: ["ANALYZE", "MANAGE", "CREATE_CONTENT"] },
      { id: `1000${seed}03`, name: `Mock Read-Only Page ${seed}`, tasks: ["ANALYZE"] },
    ],
    instagram: { userId: `1784${seed}`, username: `mock_bakery_${seed}`, name: `Mock Bakery ${seed}` },
    linkedin: { sub: `mockMember${seed}`, givenName: "Mock", familyName: `Member ${seed}` },
    youtubeChannels: [
      { id: `UCmock${seed}0001`, title: `Mock Channel ${seed}`, customUrl: `@mockchannel${seed}` },
      { id: `UCmock${seed}0002`, title: `Mock Second Channel ${seed}`, customUrl: `@mocksecond${seed}` },
    ],
  };
}

const META_BAD_CODE = {
  status: 400,
  body: { error: { message: "This authorization code has expired.", type: "OAuthException", code: 100 } },
};
const META_BAD_TOKEN = {
  status: 400,
  body: { error: { message: "Error validating access token.", type: "OAuthException", code: 190 } },
};
const OAUTH_INVALID_GRANT = {
  status: 400,
  body: { error: "invalid_grant", error_description: "The grant is invalid, expired or revoked." },
};

/**
 * Starts the server. Resolves when it listens.
 * @param {{ port?: number; host?: string }} [options]
 * @returns {Promise<{ url: string; port: number; close: () => Promise<void> }>}
 */
export function startMockPlatform(options = {}) {
  const port = options.port ?? MOCK_PLATFORM_PORT;
  const host = options.host ?? MOCK_PLATFORM_HOST;
  /** @type {{ method: string; path: string; seed: string | null }[]} */
  const requests = [];
  /** Posts the mock "created", oldest first. @type {MockPost[]} */
  const posts = [];
  /** Instagram containers. @type {Map<string, { seed: string; accountId: string; caption: string; checks: number; published: boolean }>} */
  const containers = new Map();
  /** Facebook Reels between `start` and published. @type {Map<string, { seed: string; accountId: string; finished: boolean; checks: number }>} */
  const reels = new Map();
  /** YouTube upload sessions. @type {Map<string, { seed: string; title: string; description: string; size: number; received: number; videoId: string | null; expired: boolean }>} */
  const sessions = new Map();
  let nextId = 0;

  const server = createServer(async (request, response) => {
    /** @param {number} status @param {unknown} body @param {Record<string, string>} [headers] */
    const json = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
      response.end(JSON.stringify(body));
    };
    /** @param {{ status: number; body: unknown }} reply */
    const send = (reply) => json(reply.status, reply.body);

    try {
      const url = new URL(request.url ?? "/", `http://${host}:${port}`);
      const method = request.method ?? "GET";
      const path = url.pathname.replace(/\/v\d+\.\d+(?=\/)/, "");
      const bodyBytes = method === "GET" ? Buffer.alloc(0) : await readBody(request);
      // File bytes (an upload chunk) are counted, never parsed.
      const binary = /octet-stream/i.test(request.headers["content-type"] ?? "");
      const bodyText = binary ? "" : bodyBytes.toString("utf8");
      const form = new URLSearchParams(bodyText);
      const bearer = (request.headers.authorization ?? "").replace(/^(Bearer|OAuth)\s+/i, "");
      /** First parameter with that name, from the query or the form body. */
      const param = (/** @type {string} */ name) => url.searchParams.get(name) ?? form.get(name);

      if (path === "/__health") return json(200, { ok: true, mock: "socialflow-platforms", publish: true });
      if (path === "/__requests") {
        const seed = url.searchParams.get("seed");
        return json(200, { requests: seed ? requests.filter((entry) => entry.seed === seed) : requests });
      }
      if (path === "/__posts") {
        const seed = url.searchParams.get("seed");
        return json(200, { posts: seed ? posts.filter((post) => post.seed === seed) : posts });
      }
      if (path === "/__reset") {
        const seed = url.searchParams.get("seed");
        if (method !== "POST" && method !== "DELETE") return json(405, { error: "Use POST or DELETE." });
        if (!seed || !/^\d{1,12}$/.test(seed)) return json(400, { error: "A numeric seed is required." });
        const cleared = { posts: 0, requests: 0 };
        for (let index = posts.length - 1; index >= 0; index -= 1) {
          if (posts[index]?.seed === seed) cleared.posts += posts.splice(index, 1).length;
        }
        for (let index = requests.length - 1; index >= 0; index -= 1) {
          if (requests[index]?.seed === seed) cleared.requests += requests.splice(index, 1).length;
        }
        for (const store of [containers, reels, sessions]) {
          for (const [id, entry] of store) if (entry.seed === seed) store.delete(id);
        }
        return json(200, { ok: true, seed, cleared });
      }
      if (path === "/__media" && method === "GET") {
        const size = Number(url.searchParams.get("size") ?? "1024");
        if (!Number.isInteger(size) || size < 1 || size > MAX_MEDIA_BYTES) return json(400, { error: "size must be 1 to 33554432 bytes." });
        const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");
        const start = range ? Math.min(Number(range[1]), size - 1) : 0;
        const end = range ? Math.min(Number(range[2]), size - 1) : size - 1;
        const bytes = Buffer.alloc(Math.max(end - start + 1, 0), "mock-media-");
        response.writeHead(range ? 206 : 200, {
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
          "cache-control": "no-store",
          ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
        });
        return response.end(bytes);
      }

      const credential = parseMockValue(
        bearer ||
          param("access_token") ||
          param("fb_exchange_token") ||
          param("refresh_token") ||
          param("token") ||
          param("code"),
      );
      requests.push({ method, path, seed: credential?.seed ?? null });

      // -- Authorisation pages (the browser lands here) --------------------------------
      const authorizePaths = [
        "/www.facebook.com/dialog/oauth",
        "/www.instagram.com/oauth/authorize",
        "/www.linkedin.com/oauth/v2/authorization",
        "/accounts.google.com/o/oauth2/v2/auth",
      ];
      if (method === "GET" && authorizePaths.includes(path)) {
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        let target;
        try {
          target = new URL(redirectUri);
        } catch {
          return json(400, { error: "invalid redirect_uri" });
        }
        // The mock only ever sends the browser back to the app under test on this machine.
        if (!["localhost", "127.0.0.1"].includes(target.hostname)) {
          return json(400, { error: "redirect_uri must be local" });
        }
        const cookies = parseCookies(request.headers.cookie);
        const scenario = SCENARIOS.includes(cookies[SCENARIO_COOKIE] ?? "") ? cookies[SCENARIO_COOKIE] : "single";
        const seed = /^\d{1,12}$/.test(cookies[SEED_COOKIE] ?? "") ? cookies[SEED_COOKIE] : "0";
        if (scenario === "cancel") {
          target.searchParams.set("error", "access_denied");
          target.searchParams.set("error_description", "The user cancelled.");
        } else {
          target.searchParams.set("code", mockToken("code", scenario, seed));
        }
        target.searchParams.set("state", state);
        response.writeHead(302, { location: target.toString(), "cache-control": "no-store" });
        return response.end();
      }

      // Everything below is called by the app's server with a fake code or token.
      if (!credential) return json(401, { error: { message: "Not a mock credential.", type: "OAuthException", code: 190 } });
      const { scenario, seed } = credential;
      const accounts = mockAccounts(seed);

      // -- Facebook ---------------------------------------------------------------------
      if (path === "/graph.facebook.com/oauth/access_token") {
        if (scenario === "exchange_fail") return send(META_BAD_CODE);
        const longLived = url.searchParams.get("grant_type") === "fb_exchange_token";
        return json(200, {
          access_token: mockToken(longLived ? "facebook-user-long" : "facebook-user-short", scenario, seed),
          token_type: "bearer",
          expires_in: longLived ? 5_183_944 : 3600,
        });
      }
      if (path === "/graph.facebook.com/me") {
        // The login's app-scoped user id, stored for Meta data-deletion requests. Fake id.
        return json(200, { id: `77${String(seed ?? "0").replace(/\D/g, "") || "0"}` });
      }
      if (path === "/graph.facebook.com/me/permissions") {
        return json(200, { data: FACEBOOK_SCOPES.map((permission) => ({ permission, status: "granted" })) });
      }
      if (path === "/graph.facebook.com/me/accounts") {
        const count = scenario === "multi" ? 3 : scenario === "none" ? 0 : 1;
        return json(200, {
          data: accounts.facebookPages.slice(0, count).map((page) => ({
            id: page.id,
            name: page.name,
            access_token: mockToken("facebook-page", scenario, seed),
            category: "Test",
            tasks: page.tasks,
            link: `https://www.facebook.com/${page.id}`,
          })),
          paging: { cursors: { before: "MOCK_BEFORE", after: "MOCK_AFTER" } },
        });
      }
      if (/^\/graph\.(facebook|instagram)\.com\/\d+\/subscribed_apps$/.test(path)) {
        return json(200, { success: true });
      }

      // -- Instagram --------------------------------------------------------------------
      if (path === "/api.instagram.com/oauth/access_token") {
        if (scenario === "exchange_fail") return send(META_BAD_CODE);
        return json(200, {
          data: [
            {
              access_token: mockToken("instagram-short", scenario, seed),
              user_id: accounts.instagram.userId,
              permissions: INSTAGRAM_SCOPES,
            },
          ],
        });
      }
      if (path === "/graph.instagram.com/access_token" || path === "/graph.instagram.com/refresh_access_token") {
        if (scenario === "refresh_revoked" && path.endsWith("refresh_access_token")) return send(META_BAD_TOKEN);
        return json(200, {
          access_token: mockToken("instagram-long", scenario, seed),
          token_type: "bearer",
          expires_in: 5_184_000,
        });
      }
      if (path === "/graph.instagram.com/me") {
        return json(200, {
          data: [
            {
              user_id: accounts.instagram.userId,
              username: accounts.instagram.username,
              name: accounts.instagram.name,
              account_type: "Business",
              id: `9000${seed}`,
            },
          ],
        });
      }

      // -- LinkedIn ---------------------------------------------------------------------
      if (path === "/www.linkedin.com/oauth/v2/accessToken") {
        if (scenario === "exchange_fail" || scenario === "refresh_revoked") return send(OAUTH_INVALID_GRANT);
        return json(200, {
          access_token: mockToken("linkedin-access", scenario, seed),
          expires_in: 5_184_000,
          scope: "openid profile w_member_social",
        });
      }
      if (path === "/api.linkedin.com/v2/userinfo") {
        return json(200, {
          sub: accounts.linkedin.sub,
          name: `${accounts.linkedin.givenName} ${accounts.linkedin.familyName}`,
          given_name: accounts.linkedin.givenName,
          family_name: accounts.linkedin.familyName,
          locale: { country: "US", language: "en" },
        });
      }

      // -- Google / YouTube -------------------------------------------------------------
      if (path === "/oauth2.googleapis.com/token") {
        if (scenario === "exchange_fail" || scenario === "refresh_revoked") return send(OAUTH_INVALID_GRANT);
        const refreshing = form.get("grant_type") === "refresh_token";
        return json(200, {
          access_token: mockToken("youtube-access", scenario, seed),
          expires_in: 3599,
          // Google does not rotate the refresh token: it is sent only with the first exchange.
          ...(refreshing ? {} : { refresh_token: mockToken("youtube-refresh", scenario, seed) }),
          scope: YOUTUBE_SCOPES,
          token_type: "Bearer",
        });
      }
      if (path === "/oauth2.googleapis.com/revoke") return json(200, {});
      if (path === "/www.googleapis.com/youtube/v3/channels") {
        const count = scenario === "multi" ? 2 : scenario === "none" ? 0 : 1;
        return json(200, {
          kind: "youtube#channelListResponse",
          pageInfo: { totalResults: count, resultsPerPage: 50 },
          items: accounts.youtubeChannels.slice(0, count).map((channel) => ({
            kind: "youtube#channel",
            id: channel.id,
            snippet: { title: channel.title, customUrl: channel.customUrl },
          })),
        });
      }

      // -- Publishing (all four platforms) ---------------------------------------------
      const publish = matchPublishRoute(method, path);
      if (publish) {
        const { platform, route, id } = publish;
        const createdAt = () => new Date().toISOString();
        const newId = () => {
          nextId += 1;
          return `${seed}${String(nextId).padStart(4, "0")}`;
        };
        /** Destroys the connection without an answer: the caller sees a network failure. */
        const drop = () => {
          request.socket.destroy();
        };
        /** @param {string} accountId @returns {boolean} true when the scenario's error was sent */
        const fail = (accountId) => {
          const failure = publishFailure(platform, scenario, accountId);
          if (failure) json(failure.status, failure.body, failure.headers);
          return failure !== null;
        };
        const early = scenario === "publish_validation" || scenario === "publish_rate_limit";
        /**
         * The request that makes a post public. Returns the recorded post, or null when the
         * scenario already ended the request (500, or a destroyed socket).
         * @param {string} accountId @param {string} externalPostId @param {string} postText @param {string | null} [title]
         * @returns {MockPost | null}
         */
        const commit = (accountId, externalPostId, postText, title = null) => {
          if (scenario === "publish_server_error") {
            fail(accountId);
            return null;
          }
          if (scenario === "publish_timeout_lost") {
            drop();
            return null;
          }
          /** @type {MockPost} */
          const post = { seed, platform, accountId, externalPostId, text: postText, title, createdAt: createdAt() };
          posts.push(post);
          if (posts.length > MAX_REMEMBERED_POSTS) posts.shift();
          if (scenario === "publish_timeout") {
            drop();
            return null;
          }
          return post;
        };
        /** Newest first, as the platforms list them. @param {string} accountId */
        const recentPosts = (accountId) =>
          posts
            .filter((post) => post.seed === seed && post.platform === platform && post.accountId === accountId)
            .reverse()
            .slice(0, Number(url.searchParams.get("limit") ?? "25") || 25);
        const metaNotFound = () =>
          json(400, {
            error: {
              message: `Unsupported request. Object with ID '${id}' does not exist in the mock.`,
              type: "GraphMethodException",
              code: 100,
              error_subcode: 33,
            },
          });

        // An expired token is refused on every route, reads included.
        if (scenario === "publish_auth") return fail(id);

        if (platform === "facebook") {
          const facebookUrl = (/** @type {string} */ postId) => `https://www.facebook.com/${postId}`;
          if (route === "feed") {
            if (early) return fail(id);
            const post = commit(id, `${id}_${newId()}`, form.get("message") ?? "");
            return post ? json(200, { id: post.externalPostId }) : undefined;
          }
          if (route === "photos") {
            if (early) return fail(id);
            const photoId = `2000${newId()}`;
            // An unpublished photo is only an attachment for a later feed post.
            if (form.get("published") !== "true") return json(200, { id: photoId });
            const post = commit(id, `${id}_${photoId}`, form.get("caption") ?? "");
            return post ? json(200, { id: photoId, post_id: post.externalPostId }) : undefined;
          }
          if (route === "videos") {
            if (early) return fail(id);
            const post = commit(id, `3000${newId()}`, form.get("description") ?? "", form.get("title"));
            return post ? json(200, { id: post.externalPostId }) : undefined;
          }
          if (route === "reels") {
            if (form.get("upload_phase") === "start") {
              if (early) return fail(id);
              const videoId = `4000${newId()}`;
              reels.set(videoId, { seed, accountId: id, finished: false, checks: 0 });
              return json(200, { video_id: videoId, upload_url: `https://rupload.facebook.com/video-upload/v27.0/${videoId}` });
            }
            const videoId = form.get("video_id") ?? "";
            const reel = reels.get(videoId);
            if (!reel || reel.seed !== seed) return metaNotFound();
            const post = commit(id, videoId, form.get("description") ?? "", form.get("title"));
            // The Reel is on its way from the moment the request was accepted, answered or not.
            if (post || scenario === "publish_timeout") reel.finished = true;
            return post ? json(200, { success: true }) : undefined;
          }
          if (route === "reel_upload") {
            const reel = reels.get(id);
            return reel && reel.seed === seed ? json(200, { success: true }) : metaNotFound();
          }
          if (route === "list") {
            return json(200, {
              data: recentPosts(id).map((post) => ({
                id: post.externalPostId,
                ...(post.text ? { message: post.text } : {}),
                created_time: metaTime(post.createdAt),
                permalink_url: facebookUrl(post.externalPostId),
              })),
              paging: { cursors: { before: "MOCK_BEFORE", after: "MOCK_AFTER" } },
            });
          }
          // route === "object": a Reel's status, or the permalink of a post.
          const reel = reels.get(id);
          if (reel && reel.seed === seed) {
            const done = "complete";
            if (!reel.finished) {
              return json(200, {
                id,
                status: { video_status: "upload_complete", uploading_phase: { status: done }, processing_phase: { status: "not_started" }, publishing_phase: { status: "not_started", publish_status: "draft" } },
              });
            }
            reel.checks += 1;
            if (scenario === "publish_slow" && reel.checks <= SLOW_CHECKS) {
              return json(200, {
                id,
                status: { video_status: "processing", uploading_phase: { status: done }, processing_phase: { status: "in_progress" }, publishing_phase: { status: "not_started", publish_status: "draft" } },
              });
            }
            return json(200, {
              id,
              status: { video_status: "ready", uploading_phase: { status: done }, processing_phase: { status: done }, publishing_phase: { status: done, publish_status: "published" } },
              // Meta returns a path for videos and an absolute URL for posts.
              permalink_url: `/reel/${id}/`,
            });
          }
          const post = posts.find((entry) => entry.seed === seed && entry.platform === "facebook" && entry.externalPostId === id);
          return post ? json(200, { id, permalink_url: facebookUrl(id) }) : metaNotFound();
        }

        if (platform === "instagram") {
          const instagramUrl = (/** @type {string} */ mediaId) => `https://www.instagram.com/p/mock${mediaId}/`;
          if (route === "limit") {
            return json(200, {
              data: [{ quota_usage: recentPosts(id).length, config: { quota_total: 100, quota_duration: 86_400 } }],
            });
          }
          if (route === "container") {
            if (early) return fail(id);
            const containerId = `1790${newId()}`;
            containers.set(containerId, { seed, accountId: id, caption: form.get("caption") ?? "", checks: 0, published: false });
            return json(200, { id: containerId });
          }
          if (route === "publish") {
            const container = containers.get(form.get("creation_id") ?? "");
            if (!container || container.seed !== seed || container.published) {
              return json(400, {
                error: { message: "(#100) The container is not available for publishing.", type: "OAuthException", code: 100 },
              });
            }
            const post = commit(id, `1800${newId()}`, container.caption);
            // Instagram reports the container as PUBLISHED from the moment the post exists.
            if (post || scenario === "publish_timeout") container.published = true;
            return post ? json(200, { id: post.externalPostId }) : undefined;
          }
          if (route === "list") {
            return json(200, {
              data: recentPosts(id).map((post) => ({
                id: post.externalPostId,
                ...(post.text ? { caption: post.text } : {}),
                permalink: instagramUrl(post.externalPostId),
                timestamp: metaTime(post.createdAt),
              })),
              paging: { cursors: { before: "MOCK_BEFORE", after: "MOCK_AFTER" } },
            });
          }
          // route === "object": a container's status, or a published media.
          const container = containers.get(id);
          if (container && container.seed === seed) {
            if (container.published) return json(200, { status_code: "PUBLISHED", id });
            container.checks += 1;
            if (scenario === "publish_slow" && container.checks <= SLOW_CHECKS) {
              return json(200, { status_code: "IN_PROGRESS", status: "In Progress: the media is being processed.", id });
            }
            return json(200, { status_code: "FINISHED", id });
          }
          const post = posts.find((entry) => entry.seed === seed && entry.platform === "instagram" && entry.externalPostId === id);
          if (!post) return metaNotFound();
          return json(200, {
            id,
            ...(post.text ? { caption: post.text } : {}),
            permalink: instagramUrl(id),
            timestamp: metaTime(post.createdAt),
          });
        }

        if (platform === "linkedin") {
          const body = parseJsonObject(bodyText);
          if (route === "image_init") {
            if (early) return fail("");
            const imageId = newId();
            return json(200, {
              value: {
                uploadUrlExpiresAt: Date.now() + 3_600_000,
                uploadUrl: `https://www.linkedin.com/dms-uploads/mock/${imageId}`,
                image: `urn:li:image:MOCK${imageId}`,
              },
            });
          }
          if (route === "image_upload") {
            response.writeHead(201, { "cache-control": "no-store" });
            return response.end();
          }
          // route === "post": success is 201 with the post URN in `x-restli-id` and no body.
          if (early) return fail(str(body.author));
          const post = commit(str(body.author), `urn:li:share:7${newId()}`, str(body.commentary));
          if (!post) return undefined;
          response.writeHead(201, { "x-restli-id": post.externalPostId, "cache-control": "no-store" });
          return response.end();
        }

        // -- YouTube: resumable upload ---------------------------------------------------
        const channelId = accounts.youtubeChannels[0]?.id ?? "";
        if (route === "open") {
          if (early) return fail(channelId);
          const body = parseJsonObject(bodyText);
          const snippet = /** @type {Record<string, unknown>} */ (
            body.snippet !== null && typeof body.snippet === "object" ? body.snippet : {}
          );
          const sessionId = `mock-session-${newId()}`;
          sessions.set(sessionId, {
            seed,
            title: str(snippet.title),
            description: str(snippet.description),
            size: Number(request.headers["x-upload-content-length"] ?? "0") || 0,
            received: 0,
            videoId: null,
            expired: false,
          });
          response.writeHead(200, {
            location: `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus&upload_id=${sessionId}`,
            "content-length": "0",
            "cache-control": "no-store",
          });
          return response.end();
        }
        // route === "session": a status query (`bytes */size`) or a chunk (`bytes a-b/size`).
        const session = sessions.get(url.searchParams.get("upload_id") ?? "");
        if (!session || session.seed !== seed || session.expired) {
          return json(404, { error: { code: 404, message: "Upload session not found or expired.", errors: [{ reason: "notFound" }] } });
        }
        const video = () => ({
          kind: "youtube#video",
          id: session.videoId,
          snippet: { channelId, title: session.title, description: session.description },
          status: { uploadStatus: "uploaded", privacyStatus: "public" },
        });
        if (session.videoId) return json(200, video());
        const chunk = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.headers["content-range"] ?? "");
        if (chunk && Number(chunk[1]) === session.received) session.received += bodyBytes.length;
        const complete = scenario === "publish_upload" ? session.size > 0 && session.received >= session.size : true;
        if (!complete) {
          // `308 Resume Incomplete`; `Range` is absent while nothing is stored.
          response.writeHead(308, {
            "content-length": "0",
            ...(session.received > 0 ? { range: `bytes=0-${session.received - 1}` } : {}),
          });
          return response.end();
        }
        const videoId = `mock${newId()}`;
        if (scenario === "publish_timeout_lost") session.expired = true;
        // The session remembers its video from the moment it exists, answered or not.
        if (scenario !== "publish_timeout_lost" && scenario !== "publish_server_error") session.videoId = videoId;
        const post = commit(channelId, videoId, session.description, session.title);
        return post ? json(chunk ? 201 : 200, video()) : undefined;
      }

      return json(404, { error: { message: `The mock platform has no route for ${method} ${path}.`, code: 404 } });
    } catch (error) {
      return json(500, { error: { message: error instanceof Error ? error.message : "mock failure" } });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve({
        url: `http://${host}:${port}`,
        port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

/** True when a mock platform server answers on the fixed port. */
export async function isMockPlatformRunning() {
  try {
    const response = await fetch(`${MOCK_PLATFORM_URL}/__health`, { signal: AbortSignal.timeout(1000) });
    const body = await response.json();
    return response.ok && body?.mock === "socialflow-platforms";
  } catch {
    return false;
  }
}

/**
 * Starts the server on the fixed port unless one is already answering there (another
 * Playwright worker, the global setup, or `node tests/helpers/mock-platform/start.mjs`).
 * @returns {Promise<{ url: string; close: () => Promise<void> }>} `close` is a no-op when this call did not start it.
 */
export async function ensureMockPlatform() {
  if (await isMockPlatformRunning()) return { url: MOCK_PLATFORM_URL, close: async () => {} };
  try {
    return await startMockPlatform();
  } catch (error) {
    // Lost the race with another worker that bound the port a moment earlier.
    if (await isMockPlatformRunning()) return { url: MOCK_PLATFORM_URL, close: async () => {} };
    throw error;
  }
}
