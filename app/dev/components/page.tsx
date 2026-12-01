import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Showcase } from "./showcase";

export const metadata: Metadata = {
  title: "Component showcase",
  robots: { index: false, follow: false },
};

/** Development-only page that renders every UI primitive with its variants. */
export default function ComponentShowcasePage() {
  // eslint-disable-next-line no-restricted-syntax -- NODE_ENV is inlined at build time and is not part of the validated config/env.ts.
  if (process.env.NODE_ENV === "production") notFound();

  return <Showcase />;
}
