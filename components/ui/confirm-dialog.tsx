"use client";

import { useRef, type ReactNode } from "react";

import { Button } from "./button";
import { Dialog } from "./dialog";

export type ConfirmDialogProps = {
  open: boolean;
  /** Runs when the user confirms. Close the dialog by setting `open` to false when the work is done. */
  onConfirm: () => void;
  /** Runs on Cancel, Esc, the close button and a backdrop click. */
  onCancel: () => void;
  /** A question that names the thing, for example "Delete this post?". */
  title: string;
  /** The consequence in plain words, for example "It will be removed from the calendar. This cannot be undone." */
  description: ReactNode;
  /** A verb that repeats the action: "Delete post", "Disconnect account". */
  confirmLabel: string;
  cancelLabel?: string;
  /** `danger` for destructive actions (default), `primary` for other confirmations. */
  variant?: "danger" | "primary";
  /** Shows the confirm button as busy while the action runs. */
  loading?: boolean;
  className?: string;
};

/** Confirmation for destructive actions. Focus starts on Cancel, never on the danger button. */
export function ConfirmDialog({
  open,
  onConfirm,
  onCancel,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  variant = "danger",
  loading = false,
  className,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      size="sm"
      initialFocusRef={cancelRef}
      className={className}
      footer={
        <>
          <Button ref={cancelRef} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button variant={variant} loading={loading} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
