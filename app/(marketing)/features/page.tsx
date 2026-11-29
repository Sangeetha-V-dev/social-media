import type { Metadata } from "next";

import { featureSections, platformNotes } from "@/features/marketing/content";

export const metadata: Metadata = { title: "Features" };

export default function FeaturesPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Features</h1>
      <ul className="mt-8 grid gap-6 sm:grid-cols-2">
        {featureSections.map((feature) => (
          <li key={feature.title} className="rounded-card border border-border bg-surface p-6">
            <h2 className="text-lg font-semibold">{feature.title}</h2>
            <p className="mt-2 text-sm text-muted">{feature.body}</p>
          </li>
        ))}
      </ul>

      <h2 id="platform-support-heading" className="mt-16 text-lg font-semibold">
        Platform support
      </h2>
      {/* Scrolls sideways on narrow screens, so it must be reachable by keyboard. */}
      <div
        role="region"
        aria-labelledby="platform-support-heading"
        tabIndex={0}
        className="mt-4 overflow-x-auto rounded-card border border-border bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="bg-surface-2 text-xs text-muted">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                Platform
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Availability
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Publishing
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Comments and messages
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                Good to know
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {platformNotes.map((platform) => (
              <tr key={platform.name}>
                <th scope="row" className="px-4 py-3 font-medium">
                  {platform.name}
                </th>
                <td className="px-4 py-3">{platform.availability}</td>
                <td className="px-4 py-3">{platform.publishing}</td>
                <td className="px-4 py-3">{platform.engagement}</td>
                <td className="px-4 py-3 text-muted">{platform.condition}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
