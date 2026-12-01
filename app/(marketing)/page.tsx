import type { Metadata } from "next";
import Link from "next/link";

import { siteConfig } from "@/config/site";
import { featureSections, platformNotes } from "@/features/marketing/content";

export const metadata: Metadata = {
  title: { absolute: `${siteConfig.name} — social media management for teams` },
};

export default function LandingPage() {
  return (
    <>
      <section className="border-b border-border bg-surface">
        <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
          <div className="max-w-2xl">
            <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
              One workspace for every social account your team runs
            </h1>
            <p className="mt-4 text-base text-muted">{siteConfig.description}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/register"
                className="inline-flex h-10 items-center rounded-control bg-primary px-4 text-sm font-medium text-primary-fg hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Create a workspace
              </Link>
              <Link
                href="/features"
                className="inline-flex h-10 items-center rounded-control border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                See what it does
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="features-heading" className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <h2 id="features-heading" className="text-2xl font-semibold tracking-tight">
          What you can do
        </h2>
        <ul className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {featureSections.map((feature) => (
            <li key={feature.title} className="rounded-card border border-border bg-surface p-6">
              <h3 className="text-sm font-medium">{feature.title}</h3>
              <p className="mt-2 text-sm text-muted">{feature.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="platforms-heading" className="border-t border-border bg-surface">
        <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <h2 id="platforms-heading" className="text-2xl font-semibold tracking-tight">
            Platforms, and what each one allows
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            We use official platform APIs only. If an API cannot do something, the product does not
            offer it.
          </p>
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {platformNotes.map((platform) => (
              <li key={platform.name} className="rounded-card border border-border bg-bg p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{platform.name}</h3>
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted">
                    {platform.availability}
                  </span>
                </div>
                <dl className="mt-3 space-y-2 text-xs">
                  <div>
                    <dt className="text-muted">Publishing</dt>
                    <dd>{platform.publishing}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Comments and messages</dt>
                    <dd>{platform.engagement}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Good to know</dt>
                    <dd>{platform.condition}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}
