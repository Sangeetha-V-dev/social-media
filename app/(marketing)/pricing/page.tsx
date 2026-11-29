import type { Metadata } from "next";

import { planCards } from "@/features/marketing/content";

export const metadata: Metadata = { title: "Pricing" };

export default function PricingPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Pricing</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        Prices are not published yet. Every workspace starts on the Free plan; the plans below show
        what each level is meant for.
      </p>
      <ul className="mt-8 grid gap-6 md:grid-cols-3">
        {planCards.map((plan) => (
          <li key={plan.name} className="rounded-card border border-border bg-surface p-6">
            <h2 className="text-lg font-semibold">{plan.name}</h2>
            <p className="mt-1 text-sm text-muted">{plan.summary}</p>
            <ul className="mt-4 list-disc space-y-1 pl-5 text-sm">
              {plan.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}
