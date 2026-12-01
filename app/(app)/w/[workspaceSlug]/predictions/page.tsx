import { TrendingUp } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { AccountPicker } from "@/features/predictions/components/account-picker";
import { PredictionsContent } from "@/features/predictions/components/predictions-content";
import { PredictionsContentSkeleton } from "@/features/predictions/components/predictions-skeleton";
import { listPredictionAccounts } from "@/features/predictions/queries";
import { predictionAccountParamSchema } from "@/features/predictions/schemas";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";

export const metadata: Metadata = { title: "Predictions" };

/**
 * Estimates from the workspace's own post history, per account: model quality, a draft
 * estimate and the best-time grid. Everything shown was stored by the nightly training;
 * with too little history the page says so and shows no numbers.
 */
export default async function PredictionsPage({
  params,
  searchParams,
}: PageProps<"/w/[workspaceSlug]/predictions">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const { workspace, role } = await requireWorkspacePermission(workspaceSlug, "predictions.read");

  const accounts = await listPredictionAccounts(workspace.slug);
  const { account: accountParam } = await searchParams;
  const requested = predictionAccountParamSchema.safeParse(Array.isArray(accountParam) ? accountParam[0] : accountParam);
  // An id that is not one of this workspace's accounts falls back to the first account.
  const selected = (requested.success ? accounts.find((account) => account.id === requested.data) : undefined) ?? accounts[0];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Predictions"
        description="Estimates based on each account’s own post history, with the error that was measured for them. They describe past patterns; they are not promises."
        className="pb-0"
      />

      {selected ? (
        <>
          <AccountPicker workspaceSlug={workspace.slug} accounts={accounts} selectedId={selected.id} />
          <Suspense key={selected.id} fallback={<PredictionsContentSkeleton />}>
            <PredictionsContent workspaceSlug={workspace.slug} timeZone={workspace.timezone} account={selected} />
          </Suspense>
        </>
      ) : (
        <EmptyState
          icon={<TrendingUp />}
          title="No connected account yet"
          description="Predictions are made per account, from that account’s own published posts. Connect an account and publish posts first."
          action={
            can(role, "accounts.connect") ? (
              <Link href={routes.workspace(workspace.slug).accounts()} className={buttonVariants({ variant: "primary" })}>
                Open accounts
              </Link>
            ) : undefined
          }
        />
      )}
    </div>
  );
}
