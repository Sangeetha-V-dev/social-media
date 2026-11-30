"use client";

import { useEffect, useId, useTransition } from "react";

import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import type { AssigneeDto, EngagementPermissionsDto } from "@/features/engagement/types";
import type { ActionResult } from "@/lib/utils/result";

import { assignConversationAction, markConversationReadAction, setConversationStatusAction } from "../actions";
import {
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_LABELS,
  type ConversationStatus,
} from "../types";

export type ConversationControlsProps = {
  workspaceSlug: string;
  conversationId: string;
  status: ConversationStatus;
  assignedTo: string | null;
  permissions: EngagementPermissionsDto;
  /** Members the conversation can be given to. Empty when the caller cannot assign. */
  assignees: readonly AssigneeDto[];
};

/** Status and assignment of a conversation. Shown only to roles that may change them. */
export function ConversationControls({
  workspaceSlug,
  conversationId,
  status,
  assignedTo,
  permissions,
  assignees,
}: ConversationControlsProps) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const statusId = useId();
  const assignId = useId();

  function run(action: () => Promise<ActionResult>, success: string, failure: string) {
    startTransition(async () => {
      const result = await action();
      if (result.ok) toast.success(success);
      else toast.error(failure, result.error.message);
    });
  }

  if (!permissions.canReply && !permissions.canAssign) return null;

  return (
    <div className="flex flex-col gap-3">
      {permissions.canReply ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={statusId} className="text-xs font-medium text-muted">
            Status
          </label>
          <Select
            id={statusId}
            value={status}
            disabled={pending}
            onChange={(event) => {
              const next = CONVERSATION_STATUSES.find((option) => option === event.target.value);
              if (!next) return;
              run(
                () => setConversationStatusAction({ workspaceSlug, conversationId, status: next }),
                `Conversation set to ${CONVERSATION_STATUS_LABELS[next].toLowerCase()}`,
                "The status was not changed",
              );
            }}
          >
            {CONVERSATION_STATUSES.map((option) => (
              <option key={option} value={option}>
                {CONVERSATION_STATUS_LABELS[option]}
              </option>
            ))}
          </Select>
        </div>
      ) : null}

      {permissions.canAssign ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={assignId} className="text-xs font-medium text-muted">
            Assigned to
          </label>
          <Select
            id={assignId}
            value={assignedTo ?? ""}
            disabled={pending}
            onChange={(event) => {
              const assigneeId = event.target.value || null;
              run(
                () => assignConversationAction({ workspaceSlug, conversationId, assigneeId }),
                assigneeId ? "Conversation assigned" : "Assignment cleared",
                "The conversation was not assigned",
              );
            }}
          >
            <option value="">Nobody</option>
            {assignees.map((assignee) => (
              <option key={assignee.userId} value={assignee.userId}>
                {assignee.name}
              </option>
            ))}
            {assignedTo && !assignees.some((assignee) => assignee.userId === assignedTo) ? (
              <option value={assignedTo}>A former member</option>
            ) : null}
          </Select>
        </div>
      ) : null}
    </div>
  );
}

export type MarkConversationReadProps = {
  workspaceSlug: string;
  conversationId: string;
  unreadCount: number;
};

/**
 * Clears the unread count once the conversation is on screen. Rendered only for roles that
 * may reply: a read-only member looking at a conversation does not mark it read for the team.
 * Renders nothing.
 */
export function MarkConversationRead({ workspaceSlug, conversationId, unreadCount }: MarkConversationReadProps) {
  useEffect(() => {
    if (unreadCount <= 0) return;
    void markConversationReadAction({ workspaceSlug, conversationId });
  }, [workspaceSlug, conversationId, unreadCount]);

  return null;
}
