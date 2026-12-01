"use client";

import { X } from "lucide-react";
import { useId, type ReactNode, type RefObject } from "react";

import { cn } from "@/lib/utils/cn";

import { IconButton } from "./icon-button";
import { useModal } from "./use-modal";

export type DrawerProps = {
  open: boolean;
  /** Called when the user closes the drawer (Esc, close button, backdrop). Set `open` to false here. */
  onClose: () => void;
  title: string;
  description?: ReactNode;
  side?: "right" | "left";
  footer?: ReactNode;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  children?: ReactNode;
};

/** Side panel version of `Dialog` (post details, comment thread, mobile navigation). */
export function Drawer({
  open,
  onClose,
  title,
  description,
  side = "right",
  footer,
  initialFocusRef,
  className,
  children,
}: DrawerProps) {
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
      onClick={handleBackdropClick}
      className={cn(
        "my-0 h-dvh max-h-dvh w-full max-w-md flex-col overflow-hidden border-border bg-surface p-0 text-text shadow-dialog open:flex",
        side === "right" ? "mr-0 ml-auto border-l" : "mr-auto ml-0 border-r",
        className,
      )}
    >
      {open ? (
        <>
          <header className="flex items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-6">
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
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-sm sm:px-6">{children}</div>
          {footer ? (
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-4 sm:px-6">
              {footer}
            </footer>
          ) : null}
        </>
      ) : null}
    </dialog>
  );
}
