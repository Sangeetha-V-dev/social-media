import type { Metadata } from "next";
import { Suspense } from "react";

import { siteConfig } from "@/config/site";
import { metaConfirmationCodeSchema } from "@/features/accounts/schemas";

export const metadata: Metadata = { title: "Data deletion" };

/**
 * Status line for a link that Meta shows after a deletion request (`?code=<confirmation code>`).
 *
 * This page is public, so the code is never used to look anything up: it is only shown back,
 * as plain text, and only when it has the shape of a code this app hands out. A code is given
 * to Meta only after the deletion finished, which is why the line can say so without a query.
 */
async function DeletionStatus({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { code } = await searchParams;
  if (code === undefined) return null;

  const parsed = metaConfirmationCodeSchema.safeParse(code);
  return (
    <p role="status" className="mt-6 rounded-control border border-border bg-surface px-4 py-3 text-sm">
      {parsed.success ? (
        <>
          Confirmation code <span className="font-mono font-medium">{parsed.data}</span>. We give Meta a
          confirmation code only after a deletion request has been completed, so nothing further is
          needed from you. Keep the code if you want to ask us about this request.
        </>
      ) : (
        <>
          This link does not contain a valid confirmation code. Check that you opened the complete
          link from Facebook or Instagram.
        </>
      )}
    </p>
  );
}

export default function DataDeletionPage({ searchParams }: PageProps<"/data-deletion">) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Data deletion</h1>
      <p className="mt-2 text-sm text-muted">
        How to remove your data from {siteConfig.name}, including data received from Facebook and
        Instagram.
      </p>

      {/* The query string is request data: it is read inside Suspense so the page itself stays static. */}
      <Suspense fallback={null}>
        <DeletionStatus searchParams={searchParams} />
      </Suspense>

      <section className="mt-10">
        <h2 className="text-lg font-semibold">Remove one social account</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
          <li>Open your workspace and go to Accounts.</li>
          <li>Choose Disconnect on the account.</li>
          <li>
            We revoke the access token at the platform where the platform supports it and delete the
            stored credentials, and cancel posts that were still waiting to be published to it.
          </li>
          <li>
            Comments, messages and analytics that were already fetched stay in your workspace so
            your history is not lost. They are removed when the workspace is deleted, or when the
            app is removed at Facebook or Instagram (see below).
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
