"use client";

import { X } from "lucide-react";
import { useId, type ReactNode, type RefObject } from "react";

import { cn } from "@/lib/utils/cn";

import { IconButton } from "./icon-button";
import { useModal } from "./use-modal";

export type DialogSize = "sm" | "md" | "lg";

const SIZES: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

export type DialogProps = {
  open: boolean;
  /** Called when the user closes the dialog (Esc, close button, backdrop). Set `open` to false here. */
  onClose: () => void;
  title: string;
  description?: ReactNode;
  size?: DialogSize;
  /** Action row, right-aligned. Put the primary button last. */
  footer?: ReactNode;
  /** Element to focus on open. Defaults to the first focusable element. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Set to false while a required step must not be skipped by clicking outside. */
  closeOnBackdropClick?: boolean;
  className?: string;
  children?: ReactNode;
};

/** Modal dialog on the native `<dialog>` element. Content is mounted only while open. */
export function Dialog({
  open,
  onClose,
  title,
  description,
  size = "md",
  footer,
  initialFocusRef,
  closeOnBackdropClick = true,
  className,
  children,
}: DialogProps) {
  const { ref, handleClose, handleBackdropClick, requestClose } = useModal({
    open,
    onClose,
    initialFocusRef,
  });
  const titleId = useId();
  const descriptionId = useId();

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onClose={handleClose}
      onClick={closeOnBackdropClick ? handleBackdropClick : undefined}
      className={cn(
        "m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] flex-col overflow-hidden rounded-dialog border border-border bg-surface p-0 text-text shadow-dialog open:flex",
        SIZES[size],
        className,
      )}
    >
      {open ? (
        <>
          <header className="flex items-start justify-between gap-4 px-6 pt-5 pb-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 id={titleId} className="text-lg font-semibold text-text">
                {title}
              </h2>
              {description ? (
                <p id={descriptionId} className="text-sm text-muted">
                  {description}
                </p>
              ) : null}
            </div>
            <IconButton aria-label="Close" size="sm" onClick={requestClose}>
              <X aria-hidden="true" />
            </IconButton>
          </header>
          {children ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-3 text-sm">{children}</div>
          ) : null}
          {footer ? (
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-6 py-4">
              {footer}
            </footer>
          ) : null}
        </>
      ) : null}
    </dialog>
  );
}
