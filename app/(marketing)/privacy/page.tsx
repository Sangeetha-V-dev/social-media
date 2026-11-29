import type { Metadata } from "next";

import { siteConfig } from "@/config/site";

export const metadata: Metadata = { title: "Privacy policy" };

const sections = [
  {
    title: "What we store",
    body: [
      "Your account details: name, email address and password hash (managed by our authentication provider).",
      "Workspace content: drafts, scheduled posts, media you upload, comments and messages that the connected platforms send to us, and analytics figures from those platforms.",
      "Access tokens for the social accounts you connect. They are encrypted before they are stored and are never shown in the product.",
      "An audit log of important actions in your workspace.",
    ],
  },
  {
    title: "How we use it",
    body: [
      "To provide the product: publish what you schedule, show your inbox and analytics, and notify you when something needs attention.",
      "We use official platform APIs only and request only the permissions needed for the features you turn on.",
    ],
  },
  {
    title: "AI features",
    body: [
      "When you use an AI tool, the text you submit for that request is sent to our AI provider to produce the result. No other workspace content is sent.",
      "AI-written public replies and direct messages are not sent until a person approves them, unless an owner or admin has explicitly enabled auto-send for a workflow.",
    ],
  },
  {
    title: "Your choices",
    body: [
      "You can disconnect a social account at any time. We revoke the token at the platform where the platform supports it and delete the stored credentials.",
      "You can ask for your workspace data to be exported or deleted. See the data deletion page for the steps.",
    ],
  },
] as const;

export default function PrivacyPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Privacy policy</h1>
      <p className="mt-2 text-sm text-muted">
        This page describes how {siteConfig.name} handles data. It is a working draft and has not
        yet been reviewed by a lawyer.
      </p>
      {sections.map((section) => (
        <section key={section.title} className="mt-10">
          <h2 className="text-lg font-semibold">{section.title}</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm">
            {section.body.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
