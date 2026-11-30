import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { signOutAction } from "@/features/auth/actions";
import { OnboardingWizard } from "@/features/workspaces/components/onboarding-wizard";
import { StandalonePage } from "@/features/workspaces/components/standalone-page";
import { listTimeZones } from "@/features/workspaces/time-zones";
import { routes } from "@/lib/constants/routes";
import { requireSession } from "@/lib/dal/session";

export const metadata: Metadata = { title: "Set up your workspace" };

/**
 * First-run flow, also used to create another workspace later. Three steps: create the
 * workspace, choose its time zone, connect a first account (skippable).
 */
export default async function OnboardingPage() {
  await requireSession(routes.onboarding());

  return (
    <StandalonePage signOutAction={signOutAction}>
      <PageHeader
        title="Set up your workspace"
        description="Three short steps. You can change everything later in the settings."
        className="pb-0"
      />
      <OnboardingWizard timeZones={listTimeZones()} />
    </StandalonePage>
  );
}
