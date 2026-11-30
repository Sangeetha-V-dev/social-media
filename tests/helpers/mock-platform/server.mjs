// Mock of the four Tier 1 platforms' OAuth endpoints, for end-to-end and integration tests.
// Plain node:http, no dependency. It never talks to a real platform and every id, name and
// token it hands out is fake.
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
// Control routes: GET /__health, GET /__requests?seed=<seed> (method + path of calls, no tokens).

import { createServer } from "node:http";

import {
  MOCK_PLATFORM_HOST,
  MOCK_PLATFORM_PORT,
  MOCK_PLATFORM_URL,
  SCENARIO_COOKIE,
  SEED_COOKIE,
} from "./env.mjs";

const SCENARIOS = ["single", "multi", "none", "cancel", "exchange_fail", "refresh_revoked"];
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
  return Buffer.concat(chunks).toString("utf8");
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

  const server = createServer(async (request, response) => {
    /** @param {number} status @param {unknown} body */
    const json = (status, body) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(body));
    };
    /** @param {{ status: number; body: unknown }} reply */
    const send = (reply) => json(reply.status, reply.body);

    try {
      const url = new URL(request.url ?? "/", `http://${host}:${port}`);
      const method = request.method ?? "GET";
      const path = url.pathname.replace(/\/v\d+\.\d+(?=\/)/, "");
      const form = new URLSearchParams(method === "GET" ? "" : await readBody(request));
      const bearer = (request.headers.authorization ?? "").replace(/^(Bearer|OAuth)\s+/i, "");
      /** First parameter with that name, from the query or the form body. */
      const param = (/** @type {string} */ name) => url.searchParams.get(name) ?? form.get(name);

      if (path === "/__health") return json(200, { ok: true, mock: "socialflow-platforms" });
      if (path === "/__requests") {
        const seed = url.searchParams.get("seed");
        return json(200, { requests: seed ? requests.filter((entry) => entry.seed === seed) : requests });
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
