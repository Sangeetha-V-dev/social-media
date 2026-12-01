import type { Metadata } from "next";

import { siteConfig } from "@/config/site";

export const metadata: Metadata = { title: "Terms of service" };

const sections = [
  {
    title: "Using the service",
    body: [
      "You are responsible for the content you publish and for following the rules of each social platform you connect.",
      "You may connect only accounts that you own or are authorised to manage.",
      "Do not use the service to send spam, to mislead people, or to break a platform's automation rules.",
    ],
  },
  {
    title: "What the service can and cannot do",
    body: [
      "Features depend on what each platform's official API allows. When a platform changes or withdraws an API, the matching feature may change or stop.",
      "Scheduled posts are published by automated jobs. A post can fail, for example when a token expires or a platform rejects the content. We show failures and their reasons; we do not guarantee delivery.",
      "Analytics come from the platforms. Estimates are statistical and are not promises of results.",
    ],
  },
  {
    title: "Accounts and teams",
    body: [
      "Workspace owners control who is a member and what each role can do.",
      "Keep your sign-in details private. Tell us at once if you believe your account has been accessed by someone else.",
    ],
  },
] as const;

export default function TermsPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Terms of service</h1>
      <p className="mt-2 text-sm text-muted">
        These terms apply to {siteConfig.name}. They are a working draft and have not yet been
        reviewed by a lawyer.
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
