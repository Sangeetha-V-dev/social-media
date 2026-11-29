"use client";

import { useEffect, useRef, type MouseEvent, type RefObject } from "react";

type UseModalOptions = {
  open: boolean;
  onClose: () => void;
  /** Element to focus when the modal opens. Defaults to the browser's choice. */
  initialFocusRef?: RefObject<HTMLElement | null>;
};

/**
 * Drives a native `<dialog>` from an `open` prop. Shared by `Dialog` and
 * `Drawer`. The browser supplies the focus trap, `Esc` and the top layer;
 * this hook adds the open/close sync, focus return and backdrop click.
 */
export function useModal({ open, onClose, initialFocusRef }: UseModalOptions) {
  const ref = useRef<HTMLDialogElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  // True while the dialog is being closed because the `open` prop changed, so
  // the owner is not told again about a close it asked for.
  const closedByPropRef = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      restoreFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      initialFocusRef?.current?.focus();
    } else if (!open && dialog.open) {
      closedByPropRef.current = true;
      dialog.close();
    }
  }, [open, initialFocusRef]);

  function handleClose() {
    restoreFocusRef.current?.focus();
    restoreFocusRef.current = null;
    if (closedByPropRef.current) {
      closedByPropRef.current = false;
      return;
    }
    onClose();
  }

  /** A click that lands on the `<dialog>` itself is a click on the backdrop. */
  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) event.currentTarget.close();
  }

  function requestClose() {
    ref.current?.close();
  }

  return { ref, handleClose, handleBackdropClick, requestClose };
}
