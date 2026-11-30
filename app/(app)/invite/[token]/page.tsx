import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/shared/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { signOutAction } from "@/features/auth/actions";
import { AcceptInvitationCard } from "@/features/team/components/accept-invitation-card";
import { invitationTokenSchema } from "@/features/team/schemas";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";
import { routes } from "@/lib/constants/routes";
import { requireSession } from "@/lib/dal/session";

export const metadata: Metadata = {
  title: "Join a workspace",
  // The address contains a single-use token.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/**
 * Invitation link from the email. Signed-out visitors are sent to /login and come back here.
 * Nothing about the invitation is read or shown before the user clicks "Accept": the
 * database function decides, and answers the same for an unknown link and a wrong account.
 */
export default async function InvitePage({ params }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const user = await requireSession(routes.invite(token));
  const parsedToken = invitationTokenSchema.safeParse(token);

  return (
    <StandalonePage signOutAction={signOutAction}>
      <PageHeader
        title="Join a workspace"
        description="Accept the invitation to get access to the workspace."
        className="pb-0"
      />
      {parsedToken.success ? (
        <AcceptInvitationCard token={parsedToken.data} email={user.email} />
      ) : (
        <ErrorState
          title="This invitation link is not valid"
          message="The link is incomplete or was changed. Open the link from the invitation email again, or ask a workspace admin to send a new invitation."
          action={
            <Link href={routes.workspaces()} className={buttonVariants({ variant: "primary" })}>
              Go to your workspaces
            </Link>
          }
        />
      )}
    </StandalonePage>
  );
}
