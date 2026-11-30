import { ACTION_LABELS, isOutboundAction, type WorkflowDefinition } from "@/lib/automations/definition";

import type { BuilderAccountDto, BuilderMemberDto, CapabilityIssue } from "./types";

/**
 * Capability check for activation and for the auto-send opt-in. Pure: the accounts arrive
 * with what their platform lets an automation do (`BuilderAccountDto`).
 *
 * "Targeted accounts" are the accounts whose events can run the workflow: the ones named by
 * an account or platform condition, or, without such a condition, every connected account
 * that can deliver the trigger.
 */

export type Targeting = {
  accounts: BuilderAccountDto[];
  /** True when a condition names the accounts or platforms. */
  explicit: boolean;
  /** Account ids in a condition that are not connected any more. */
  missingAccountIds: string[];
};

function deliversTrigger(account: BuilderAccountDto, trigger: WorkflowDefinition["trigger"]["type"]): boolean {
  if (trigger === "comment_received") return account.canReadComments;
  if (trigger === "message_received") return account.canReadMessages;
  return true;
}

export function resolveTargetedAccounts(definition: WorkflowDefinition, accounts: readonly BuilderAccountDto[]): Targeting {
  const accountCondition = definition.conditions.find((condition) => condition.type === "account");
  const platformCondition = definition.conditions.find((condition) => condition.type === "platform");

  let targeted = [...accounts];
  const missingAccountIds: string[] = [];
  if (accountCondition?.type === "account") {
    const known = new Set(accounts.map((account) => account.id));
    missingAccountIds.push(...accountCondition.accountIds.filter((id) => !known.has(id)));
    targeted = targeted.filter((account) => accountCondition.accountIds.includes(account.id));
  }
  if (platformCondition?.type === "platform") {
    targeted = targeted.filter((account) => (platformCondition.platforms as readonly string[]).includes(account.platform));
  }

  const explicit = accountCondition !== undefined || platformCondition !== undefined;
  // Without a condition, an account that cannot deliver the trigger simply never starts a run.
  if (!explicit) targeted = targeted.filter((account) => deliversTrigger(account, definition.trigger.type));
  return { accounts: targeted, explicit, missingAccountIds };
}

/** Everything that stops the workflow from being activated. An empty list means it can run. */
export function checkWorkflowCapabilities(
  definition: WorkflowDefinition,
  accounts: readonly BuilderAccountDto[],
  members: readonly BuilderMemberDto[],
): CapabilityIssue[] {
  const issues: CapabilityIssue[] = [];
  const trigger = definition.trigger.type;
  const engagement = trigger === "comment_received" || trigger === "message_received";
  const targeting = resolveTargetedAccounts(definition, accounts);

  if (targeting.missingAccountIds.length > 0) {
    issues.push({
      actionIndex: -1,
      accountId: null,
      message: "An account chosen in a condition is no longer connected. Remove it from the condition.",
    });
  }

  if (engagement) {
    const what = trigger === "comment_received" ? "comments" : "direct messages";
    if (targeting.accounts.length === 0) {
      issues.push({
        actionIndex: -1,
        accountId: null,
        message: targeting.explicit
          ? `No connected account matches the conditions, so this workflow would never run.`
          : `No connected account can receive ${what} through its platform's API, so this workflow would never run. Connect an account that can.`,
      });
    }
    for (const account of targeting.accounts) {
      if (!deliversTrigger(account, trigger)) {
        issues.push({
          actionIndex: -1,
          accountId: account.id,
          message: `${account.displayName} (${account.platformLabel}) cannot receive ${what} through its platform's API.`,
        });
      }
    }
  }

  definition.actions.forEach((action, actionIndex) => {
    if (engagement && (action.type === "draft_ai_reply" || isOutboundAction(action.type))) {
      for (const account of targeting.accounts) {
        const allowed = trigger === "comment_received" ? account.canReplyToComments : account.canSendMessages;
        if (allowed) continue;
        const reason = trigger === "comment_received" ? account.replyReason : account.messageReason;
        issues.push({
          actionIndex,
          accountId: account.id,
          message: `"${ACTION_LABELS[action.type]}" is not possible for ${account.displayName}: ${reason ?? `${account.platformLabel} does not support it through its API.`}`,
        });
      }
    }
    if (action.type === "create_draft_post") {
      const known = new Set(accounts.map((account) => account.id));
      if (action.accountIds.some((id) => !known.has(id))) {
        issues.push({ actionIndex, accountId: null, message: "An account chosen for the draft post is no longer connected." });
      }
    }
    if (action.type === "assign_to_member" && !members.some((member) => member.userId === action.userId)) {
      issues.push({ actionIndex, accountId: null, message: "The member chosen for the assignment is no longer an active member of this workspace." });
    }
  });

  return issues;
}

/**
 * Why sending without approval cannot be switched on, or an empty list. The platform policy
 * list is `AUTO_SEND_PLATFORMS`; X is never on it.
 */
export function checkAutoSendEligibility(definition: WorkflowDefinition, accounts: readonly BuilderAccountDto[]): string[] {
  if (!definition.actions.some((action) => isOutboundAction(action.type))) {
    return ["This workflow has no step that sends a reply or a message, so there is nothing to send automatically."];
  }
  const targeting = resolveTargetedAccounts(definition, accounts);
  if (targeting.accounts.length === 0) return ["No connected account matches this workflow."];

  const refused = [...new Set(targeting.accounts.filter((account) => !account.allowsAutoSend).map((account) => account.platformLabel))];
  if (refused.length === 0) return [];
  return [
    `Sending without approval is not offered for ${refused.join(", ")}. Add a platform or account condition that leaves only Facebook and Instagram accounts, or keep the approval step.`,
  ];
}
