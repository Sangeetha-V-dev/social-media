import { Circle, CircleCheck, CircleDashed } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { routes } from "@/lib/constants/routes";
import { can, type Role } from "@/lib/dal/permissions";

type StepState = "done" | "todo" | "unknown";

type SetupStep = {
  id: string;
  title: string;
  description: string;
  state: StepState;
  /** Shown while the step is open and the caller's role can do it. */
  action: { label: string; href: Route } | null;
  /** Shown instead of the action when the role cannot do the step. */
  roleNote: string;
};

const STATE_BADGES: Record<StepState, { label: string; variant: "success" | "neutral" | "warning" }> = {
  done: { label: "Done", variant: "success" },
  todo: { label: "To do", variant: "neutral" },
  unknown: { label: "Could not check", variant: "warning" },
};

function stepState(count: number | null, doneAt: number): StepState {
  if (count === null) return "unknown";
  return count >= doneAt ? "done" : "todo";
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <CircleCheck aria-hidden="true" className="size-5 text-success" />;
  if (state === "unknown") return <CircleDashed aria-hidden="true" className="size-5 text-muted" />;
  return <Circle aria-hidden="true" className="size-5 text-muted" />;
}

export type SetupChecklistProps = {
  workspaceSlug: string;
  role: Role;
  /** Real counts; `null` means the count could not be read. */
  progress: { connectedAccounts: number | null; posts: number | null; members: number | null };
};

/**
 * First steps of a new workspace, shown instead of empty statistics. Each step is checked
 * against real counts, and a step the role cannot do says who can.
 */
export function SetupChecklist({ workspaceSlug, role, progress }: SetupChecklistProps) {
  const workspaceRoutes = routes.workspace(workspaceSlug);

  const steps: SetupStep[] = [
    {
      id: "connect",
      title: "Connect a social account",
      description: "Posts are published to the accounts you connect here.",
      state: stepState(progress.connectedAccounts, 1),
      action: can(role, "accounts.connect")
        ? { label: "Open accounts", href: workspaceRoutes.accounts() }
        : null,
      roleNote: "A workspace owner or admin connects accounts.",
    },
    {
      id: "post",
      title: "Create your first post",
      description: "Write a post and save it as a draft or schedule it.",
      state: stepState(progress.posts, 1),
      action: can(role, "posts.create") ? { label: "Create a post", href: workspaceRoutes.create() } : null,
      roleNote: "Your role can read posts but not create them.",
    },
    {
      id: "team",
      title: "Invite your team",
      description: "Add the people who write, approve and answer with you.",
      // The first member is the owner, so a team starts at two.
      state: stepState(progress.members, 2),
      action: can(role, "team.invite") ? { label: "Open team", href: workspaceRoutes.team() } : null,
      roleNote: "A workspace owner or admin invites members.",
    },
  ];

  return (
    <Card>
      <CardHeader className="flex-col gap-1">
        <CardTitle as="h2" className="text-lg font-semibold">
          Set up your workspace
        </CardTitle>
        <p className="text-sm text-muted">
          Statistics appear here once an account is connected and a post exists. Nothing is estimated
          in the meantime.
        </p>
      </CardHeader>
      <CardContent>
        <ol className="flex flex-col divide-y divide-border">
          {steps.map((step) => {
            const badge = STATE_BADGES[step.state];
            return (
              <li key={step.id} className="flex flex-wrap items-start gap-3 py-4 first:pt-0 last:pb-0">
                <span className="mt-0.5 shrink-0">
                  <StepIcon state={step.state} />
                </span>
                <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium text-text">{step.title}</h3>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </div>
                  <p className="text-sm text-muted">{step.description}</p>
                  {step.state !== "done" && !step.action ? (
                    <p className="text-xs text-muted">{step.roleNote}</p>
                  ) : null}
                </div>
                {step.state !== "done" && step.action ? (
                  <Link
                    href={step.action.href}
                    className={buttonVariants({ variant: "secondary", size: "sm" })}
                  >
                    {step.action.label}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}
