import { MailPlus } from "lucide-react";
import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { InviteMemberDialog } from "@/features/team/components/invite-member-dialog";
import { PendingInvitations } from "@/features/team/components/pending-invitations";
import { TeamMembersTable } from "@/features/team/components/team-members-table";
import { getTeam } from "@/features/team/queries";

export const metadata: Metadata = { title: "Team" };

/**
 * Members, roles and invitations. Every member can see the list; controls are rendered only
 * for the roles that may use them, and each Server Action checks the role again.
 */
export default async function TeamPage({ params }: PageProps<"/w/[workspaceSlug]/team">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members (inside the query, through the data access layer).
  const team = await getTeam(workspaceSlug);
  const { workspace, viewer, members, invitations, seats } = team;

  const seatsFull = seats !== null && seats.limit !== null && seats.used >= seats.limit;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Team"
        description={
          viewer.canInvite
            ? "Invite people, choose what they can do, and remove access when it is no longer needed."
            : "The people who work in this workspace. Owners and admins manage members and invitations."
        }
        className="pb-0"
        actions={
          viewer.canInvite ? (
            <InviteMemberDialog workspaceSlug={workspace.slug} workspaceName={workspace.name} />
          ) : null
        }
      />

      {seats && seats.limit !== null ? (
        <p
          role={seatsFull ? "status" : undefined}
          className={
            seatsFull
              ? "rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text"
              : "text-sm text-muted"
          }
        >
          {seatsFull
            ? `This workspace uses all ${seats.limit} member seats of the ${seats.planName} plan (pending invitations count). Remove a member, revoke an invitation or upgrade the plan to invite more people.`
            : `${seats.used} of ${seats.limit} member seats used on the ${seats.planName} plan. Pending invitations count.`}
        </p>
      ) : null}

      <section aria-labelledby="members-heading" className="flex flex-col gap-3">
        <h2 id="members-heading" className="text-lg font-semibold text-text">
          Members
        </h2>
        <TeamMembersTable
          workspaceSlug={workspace.slug}
          workspaceName={workspace.name}
          timezone={workspace.timezone}
          viewer={viewer}
          members={members}
        />
      </section>

      {viewer.canInvite ? (
        <section aria-labelledby="invitations-heading" className="flex flex-col gap-3">
          <h2 id="invitations-heading" className="text-lg font-semibold text-text">
            Pending invitations
          </h2>
          {invitations.length > 0 ? (
            <PendingInvitations
              workspaceSlug={workspace.slug}
              timezone={workspace.timezone}
              invitations={invitations}
            />
          ) : (
            <EmptyState
              as="h3"
              icon={<MailPlus />}
              title="No pending invitations"
              description="People you invite appear here until they accept. Use “Invite member” to add someone."
            />
          )}
        </section>
      ) : null}
    </div>
  );
}
