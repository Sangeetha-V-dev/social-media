import type { Route } from "next";

/**
 * Single place where application paths are built.
 *
 * `typedRoutes` is on, so `<Link href>` and `redirect()` only accept paths the
 * compiler can prove exist. Dynamic paths (workspace slug, ids, query strings)
 * cannot be proven, so they are built here and cast once. Do not cast elsewhere.
 */
const route = (path: string) => path as Route;

const withQuery = (path: string, query?: Record<string, string | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== "") params.set(key, value);
  }
  const search = params.toString();
  return route(search ? `${path}?${search}` : path);
};

export const routes = {
  home: () => route("/"),
  features: () => route("/features"),
  pricing: () => route("/pricing"),
  privacy: () => route("/privacy"),
  terms: () => route("/terms"),
  dataDeletion: () => route("/data-deletion"),

  login: (query?: { next?: string; message?: string; error?: string }) => withQuery("/login", query),
  register: (query?: { next?: string }) => withQuery("/register", query),
  forgotPassword: () => route("/forgot-password"),
  resetPassword: () => route("/reset-password"),
  verifyEmail: (query?: { email?: string }) => withQuery("/verify-email", query),

  onboarding: () => route("/onboarding"),
  workspaces: () => route("/workspaces"),
  invite: (token: string) => route(`/invite/${encodeURIComponent(token)}`),

  workspace: (slug: string) => {
    const base = `/w/${slug}`;
    return {
      dashboard: () => route(`${base}/dashboard`),
      accounts: (query?: { connected?: string; error?: string }) => withQuery(`${base}/accounts`, query),
      accountsSelect: (query?: { state?: string }) => withQuery(`${base}/accounts/select`, query),
      create: (query?: { from?: string }) => withQuery(`${base}/create`, query),
      calendar: (query?: Record<string, string | undefined>) => withQuery(`${base}/calendar`, query),
      posts: (query?: Record<string, string | undefined>) => withQuery(`${base}/posts`, query),
      post: (postId: string) => route(`${base}/posts/${postId}`),
      postEdit: (postId: string) => route(`${base}/posts/${postId}/edit`),
      inbox: (query?: Record<string, string | undefined>) => withQuery(`${base}/inbox`, query),
      conversation: (conversationId: string) => route(`${base}/inbox/${conversationId}`),
      comments: (query?: Record<string, string | undefined>) => withQuery(`${base}/comments`, query),
      aiStudio: (query?: { tool?: string }) => withQuery(`${base}/ai-studio`, query),
      automations: () => route(`${base}/automations`),
      automationNew: () => route(`${base}/automations/new`),
      automation: (workflowId: string) => route(`${base}/automations/${workflowId}`),
      analytics: (query?: Record<string, string | undefined>) => withQuery(`${base}/analytics`, query),
      predictions: (query?: { account?: string }) => withQuery(`${base}/predictions`, query),
      media: (query?: Record<string, string | undefined>) => withQuery(`${base}/media`, query),
      team: () => route(`${base}/team`),
      notifications: (query?: Record<string, string | undefined>) =>
        withQuery(`${base}/notifications`, query),
      settings: {
        profile: () => route(`${base}/settings/profile`),
        workspace: () => route(`${base}/settings/workspace`),
        notifications: () => route(`${base}/settings/notifications`),
        billing: () => route(`${base}/settings/billing`),
        security: () => route(`${base}/settings/security`),
        auditLog: (query?: Record<string, string | undefined>) =>
          withQuery(`${base}/settings/audit-log`, query),
      },
    };
  },
} as const;

export type WorkspaceRoutes = ReturnType<typeof routes.workspace>;
