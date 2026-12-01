import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";

import { getPlatform } from "@/config/platforms";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspace } from "@/lib/dal/workspace";

import { listAccountsNeedingReauth } from "../queries";
import type { SocialAccountDto } from "../types";
import { ReconnectButton } from "./reconnect-button";

export type ReconnectBannerProps = {
  workspaceSlug: string;
};

function handleOf(account: SocialAccountDto): string {
  if (!account.username) return account.displayName;
  return account.username.startsWith("@") ? account.username : `@${account.username}`;
}

/**
 * Shell banner: one line per account whose login stopped working, with a "Reconnect" button
 * for owners and admins. Renders nothing when every account is fine.
 *
 * Async Server Component that reads workspace data: render it inside `<Suspense fallback={null}>`.
 * A failed read hides the banner instead of breaking the shell.
 */
export async function ReconnectBanner({ workspaceSlug }: ReconnectBannerProps) {
  let accounts: SocialAccountDto[];
  let canConnect: boolean;
  try {
    const ctx = await requireWorkspace(workspaceSlug);
    canConnect = can(ctx.role, "accounts.connect");
    accounts = await listAccountsNeedingReauth(workspaceSlug);
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
  if (accounts.length === 0) return null;

  return (
    <section
      aria-label="Accounts that need to be reconnected"
      className="border-b border-warning bg-warning-soft px-4 py-3 sm:px-6 lg:px-8"
    >
      <ul className="mx-auto flex w-full max-w-7xl flex-col gap-2">
        {accounts.map((account) => (
          <li key={account.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-text">
            <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
              <span className="min-w-0 wrap-anywhere">
                <span className="font-medium">
                  {getPlatform(account.platform).displayName} {handleOf(account)}
                </span>{" "}
                needs to be reconnected. Posts for this account are paused until then.
                {canConnect ? null : " Ask a workspace owner or admin to reconnect it."}
              </span>
            </span>
            {canConnect && account.platformEnabled ? (
              <ReconnectButton
                workspaceSlug={workspaceSlug}
                accountId={account.id}
                platform={account.platform}
                accountName={account.displayName}
              />
            ) : (
              <Link
                href={routes.workspace(workspaceSlug).accounts()}
                className="font-medium text-primary underline underline-offset-2"
              >
                View accounts
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
