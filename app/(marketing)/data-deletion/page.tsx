import type { Metadata } from "next";

import { siteConfig } from "@/config/site";

export const metadata: Metadata = { title: "Data deletion" };

export default function DataDeletionPage() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Data deletion</h1>
      <p className="mt-2 text-sm text-muted">
        How to remove your data from {siteConfig.name}, including data received from Facebook and
        Instagram.
      </p>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Remove one social account</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
          <li>Open your workspace and go to Accounts.</li>
          <li>Choose Disconnect on the account.</li>
          <li>
            We revoke the access token at the platform where the platform supports it and delete the
            stored credentials. Comments, messages and analytics fetched for that account are
            removed with it.
          </li>
        </ol>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Remove the app from Facebook or Instagram</h2>
        <p className="mt-3 text-sm">
          If you remove {siteConfig.name} in your Facebook or Instagram settings, Meta sends us a
          deletion request. We delete the stored credentials and the data fetched for that account,
          and give Meta a confirmation code that you can use to check the status.
        </p>
      </section>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Delete a workspace or your account</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
          <li>A workspace owner can delete the workspace in Settings, under Workspace.</li>
          <li>
            You can delete your own account in Settings, under Profile. If you are the only owner of
            a workspace, transfer or delete that workspace first.
          </li>
        </ol>
      </section>
    </div>
  );
}
