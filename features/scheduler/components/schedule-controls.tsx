"use client";

import { CalendarClock, Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DateTimeValue } from "@/components/ui/date-time-picker";
import { useToast } from "@/components/ui/toast";
import { useComposerScheduling } from "@/features/posts/components/composer-scheduling-context";
import { routes } from "@/lib/constants/routes";
import { utcToZonedDateTime } from "@/lib/utils/timezone";

import {
  cancelScheduledPostAction,
  publishNowAction,
  reschedulePostAction,
  schedulePostAction,
} from "../actions";
import { defaultScheduleValue, ScheduleDialog, scheduledMessage } from "./schedule-dialog";

export type ScheduleControlsProps = {
  /** Workspace time zone. Every time is chosen and shown in it. */
  timeZone: string;
  /** The workspace requires approval: a draft is submitted first, by every role. */
  approvalRequired: boolean;
  /** Planned time of a post that is already scheduled (ISO). */
  scheduledAt?: string | null;
};

/**
 * "Schedule" and "Publish now" for the composer footer (rendered in its `schedulingSlot`).
 *
 * - Roles that cannot schedule (contributors) and drafts of a workspace that requires
 *   approval get the approval path: the composer's own "Submit for approval" button, and a
 *   short line here that says why there is no schedule button.
 * - Unsaved edits are saved first, so what goes out is what is on the screen.
 * - A scheduled post can be moved or its schedule cancelled.
 * The Server Actions check the role, the status and the time again.
 */
export function ScheduleControls({ timeZone, approvalRequired, scheduledAt = null }: ScheduleControlsProps) {
  const composer = useComposerScheduling();
  const router = useRouter();
  const toast = useToast();
  const workspaceRoutes = routes.workspace(composer.workspaceSlug);

  const [dialog, setDialog] = useState<{ mode: "schedule" | "reschedule"; initial: DateTimeValue } | null>(null);
  const [confirm, setConfirm] = useState<"publish" | "cancel" | null>(null);
  const [pending, setPending] = useState(false);

  const { status } = composer;
  const needsApprovalFirst = approvalRequired && (status === "draft" || status === "pending_approval");

  if (!composer.canSchedule || needsApprovalFirst) {
    if (status !== "draft" && status !== "pending_approval") return null;
    return (
      <p data-slot="approval-path" className="text-xs text-muted">
        {status === "pending_approval"
          ? "Waiting for approval. It can be scheduled once it is approved."
          : composer.canSchedule
            ? "This workspace requires approval before a post is scheduled."
            : "Your role submits posts for approval; an editor schedules them."}
      </p>
    );
  }

  const blocked = composer.hasBlockingErrors || composer.isBusy || pending;

  async function publishNow() {
    setPending(true);
    try {
      const saved = await composer.saveNow();
      if (!saved) return;
      const result = await publishNowAction({ workspaceSlug: composer.workspaceSlug, postId: saved.postId });
      if (!result.ok) {
        toast.error("The post was not published", result.error.message);
        return;
      }
      toast.success("Publishing started", "The status of each account updates on the post page.");
      router.push(workspaceRoutes.post(saved.postId));
    } catch {
      toast.error("The post was not published", "The request did not reach the server. Try again.");
    } finally {
      setPending(false);
      setConfirm(null);
    }
  }

  async function cancelSchedule() {
    if (!composer.postId) return;
    setPending(true);
    try {
      const result = await cancelScheduledPostAction({ workspaceSlug: composer.workspaceSlug, postId: composer.postId });
      if (!result.ok) {
        toast.error("The schedule was not cancelled", result.error.message);
        return;
      }
      toast.success("Schedule cancelled", "The post is a draft again.");
      router.push(workspaceRoutes.post(composer.postId));
    } catch {
      toast.error("The schedule was not cancelled", "The request did not reach the server. Try again.");
    } finally {
      setPending(false);
      setConfirm(null);
    }
  }

  if (status === "scheduled") {
    return (
      <>
        <Button
          variant="secondary"
          disabled={blocked}
          onClick={() => setConfirm("cancel")}
        >
          Cancel schedule
        </Button>
        <Button
          variant="primary"
          disabled={blocked}
          onClick={() =>
            setDialog({
              mode: "reschedule",
              initial: scheduledAt ? utcToZonedDateTime(new Date(scheduledAt), timeZone) : defaultScheduleValue(timeZone),
            })
          }
        >
          <CalendarClock aria-hidden="true" className="size-4" />
          Reschedule
        </Button>
        <ScheduleDialog
          open={dialog !== null}
          onClose={() => setDialog(null)}
          mode="reschedule"
          timeZone={timeZone}
          initial={dialog?.initial ?? { date: "", time: "" }}
          onSubmit={async (localDateTime) => {
            const saved = await composer.saveNow();
            if (!saved) return null;
            return reschedulePostAction({
              workspaceSlug: composer.workspaceSlug,
              postId: saved.postId,
              localDateTime,
              timezone: timeZone,
            });
          }}
          onDone={(result) => {
            setDialog(null);
            toast.success("Post moved", scheduledMessage(result));
            router.push(workspaceRoutes.calendar({ date: utcToZonedDateTime(new Date(result.scheduledAt), timeZone).date }));
          }}
        />
        <ConfirmDialog
          open={confirm === "cancel"}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void cancelSchedule()}
          title="Cancel the schedule?"
          description="The post will not be published at the planned time. It becomes a draft again and nothing is deleted."
          confirmLabel="Cancel schedule"
          cancelLabel="Keep schedule"
          loading={pending}
        />
      </>
    );
  }

  if (status !== "draft" && status !== "approved") return null;

  return (
    <>
      <Button variant="secondary" disabled={blocked} onClick={() => setConfirm("publish")}>
        <Send aria-hidden="true" className="size-4" />
        Publish now
      </Button>
      <Button
        variant="primary"
        disabled={blocked}
        onClick={() => setDialog({ mode: "schedule", initial: defaultScheduleValue(timeZone) })}
      >
        <CalendarClock aria-hidden="true" className="size-4" />
        Schedule
      </Button>

      <ScheduleDialog
        open={dialog !== null}
        onClose={() => setDialog(null)}
        mode="schedule"
        timeZone={timeZone}
        initial={dialog?.initial ?? { date: "", time: "" }}
        onSubmit={async (localDateTime) => {
          const saved = await composer.saveNow();
          if (!saved) return null;
          return schedulePostAction({
            workspaceSlug: composer.workspaceSlug,
            postId: saved.postId,
            localDateTime,
            timezone: timeZone,
          });
        }}
        onDone={(result) => {
          setDialog(null);
          toast.success("Post scheduled", scheduledMessage(result));
          router.push(workspaceRoutes.calendar({ date: utcToZonedDateTime(new Date(result.scheduledAt), timeZone).date }));
        }}
      />
      <ConfirmDialog
        open={confirm === "publish"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void publishNow()}
        title="Publish this post now?"
        description="It goes out to every selected account right away. A published post cannot be taken back from here."
        confirmLabel="Publish now"
        variant="primary"
        loading={pending}
      />
    </>
  );
}
