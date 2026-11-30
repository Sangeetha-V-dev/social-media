"use client";

import { createContext, useContext } from "react";

import type { PostStatus } from "../types";

/**
 * What the scheduling controls of the composer need to know. The composer does not build
 * scheduling (docs/DEVELOPMENT_ROADMAP.md, Phase 7); it renders whatever is passed as its
 * `schedulingSlot` prop inside this context, in the footer next to "Save draft".
 *
 * @example
 * // features/scheduler/components/schedule-controls.tsx ("use client")
 * const composer = useComposerScheduling();
 * async function schedule() {
 *   const saved = await composer.saveNow();      // persists unsaved edits first
 *   if (!saved) return;                           // the composer already showed the error
 *   await schedulePostAction({ workspaceSlug: composer.workspaceSlug, postId: saved.postId, ... });
 * }
 *
 * // app/(app)/w/[workspaceSlug]/create/page.tsx
 * <PostComposer ... schedulingSlot={<ScheduleControls />} />
 */
export type ComposerSchedulingValue = {
  workspaceSlug: string;
  /** Null until the draft has been saved for the first time. */
  postId: string | null;
  status: PostStatus;
  /** True when live validation found an error for any account: scheduling must stay disabled. */
  hasBlockingErrors: boolean;
  /** True while the editor holds changes that are not saved yet. */
  isDirty: boolean;
  /** True while a save or a status change is running. */
  isBusy: boolean;
  /** The role holds `posts.schedule`. The scheduling actions check it again. */
  canSchedule: boolean;
  /**
   * Saves the editor's content now (creating the draft if needed). Resolves to the post id,
   * or null when the save failed; the composer shows the reason itself.
   */
  saveNow: () => Promise<{ postId: string } | null>;
};

export const ComposerSchedulingContext = createContext<ComposerSchedulingValue | null>(null);

/** For components rendered in the composer's `schedulingSlot`. */
export function useComposerScheduling(): ComposerSchedulingValue {
  const value = useContext(ComposerSchedulingContext);
  if (!value) throw new Error("useComposerScheduling must be used inside the composer's schedulingSlot.");
  return value;
}
