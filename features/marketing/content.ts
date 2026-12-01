/**
 * Static marketing copy. Platform capability notes must match
 * docs/SOCIAL_API_INTEGRATIONS.md — never promise what an official API cannot do.
 */

export const featureSections = [
  {
    title: "Compose once, tailor per platform",
    body: "Write a post, then adjust the text and media for each connected account. Validation runs as you type, using each platform's own limits.",
  },
  {
    title: "Schedule on a calendar",
    body: "Pick a date and time in your workspace timezone. Posts are published by a job queue that retries temporary failures and tells you plainly when something needs your attention.",
  },
  {
    title: "Answer comments and messages",
    body: "Comments and supported direct messages arrive in one inbox. Reply, assign and track status with your team.",
  },
  {
    title: "AI help that you approve",
    body: "Draft captions, hashtags and replies with AI. Nothing AI-written is posted publicly until a person approves it.",
  },
  {
    title: "Automations with guard rails",
    body: "Trigger, condition, action. Public replies wait in an approval queue unless an owner or admin has opted in to auto-send.",
  },
  {
    title: "Honest analytics and estimates",
    body: "Metrics come from the platforms' official APIs. Estimates show a range, the sample size and the measured error, or say that there is not enough data yet.",
  },
] as const;

export type PlatformNote = {
  name: string;
  availability: "First release" | "Planned";
  publishing: string;
  engagement: string;
  condition: string;
};

export const platformNotes: readonly PlatformNote[] = [
  {
    name: "Facebook",
    availability: "First release",
    publishing: "Pages only",
    engagement: "Comments; messages inside the 24-hour window",
    condition: "No Groups and no personal timelines.",
  },
  {
    name: "Instagram",
    availability: "First release",
    publishing: "Yes",
    engagement: "Comments; messages inside the 24-hour window",
    condition: "Business or Creator accounts only.",
  },
  {
    name: "LinkedIn",
    availability: "First release",
    publishing: "Member profile; Company Pages after LinkedIn approval",
    engagement: "Page comments after LinkedIn approval; no direct messages",
    condition: "Company Page features depend on LinkedIn's review.",
  },
  {
    name: "YouTube",
    availability: "First release",
    publishing: "Video upload",
    engagement: "Comments; no direct messages",
    condition: "A daily API quota applies. Community posts are not supported.",
  },
  {
    name: "Threads",
    availability: "Planned",
    publishing: "Yes",
    engagement: "Replies; no direct messages",
    condition: "Needs Meta app review.",
  },
  {
    name: "Pinterest",
    availability: "Planned",
    publishing: "Yes",
    engagement: "Not available through the API",
    condition: "Needs Pinterest Standard access.",
  },
  {
    name: "X",
    availability: "Planned",
    publishing: "Yes",
    engagement: "Limited",
    condition: "Every API request is paid, so a spend cap applies.",
  },
  {
    name: "Telegram",
    availability: "Planned",
    publishing: "Channels where your bot is an admin",
    engagement: "Limited",
    condition: "Uses a bot token that you provide.",
  },
] as const;

export type PlanCard = {
  name: string;
  summary: string;
  points: readonly string[];
};

/** Placeholder plans. Prices and exact limits are not decided (blueprint question Q7). */
export const planCards: readonly PlanCard[] = [
  {
    name: "Free",
    summary: "Try the product with a small workspace.",
    points: ["A few connected accounts", "Scheduling and calendar", "Limited AI credits"],
  },
  {
    name: "Pro",
    summary: "For a team that posts every day.",
    points: ["More accounts and members", "Inbox and comments", "Automations", "More AI credits"],
  },
  {
    name: "Business",
    summary: "For larger teams and several brands.",
    points: ["Highest limits", "Audit log", "Analytics export", "Priority support"],
  },
] as const;
