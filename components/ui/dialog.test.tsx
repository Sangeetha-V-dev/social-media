import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { ConfirmDialog } from "./confirm-dialog";
import { Dialog } from "./dialog";
import { Drawer } from "./drawer";

function DialogHarness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog
        open={open}
        title="Invite member"
        description="They will get an email."
        onClose={() => {
          onClose?.();
          setOpen(false);
        }}
        footer={
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        }
      >
        <p>Body</p>
      </Dialog>
    </>
  );
}

function getDialog() {
  return screen.getByRole("dialog", { hidden: true }) as HTMLDialogElement;
}

describe("Dialog", () => {
  it("is closed at first and opens as a labelled modal", async () => {
    render(<DialogHarness />);
    expect(getDialog()).not.toHaveAttribute("open");
    expect(screen.queryByText("Body")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Open" }));

    const dialog = getDialog();
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAccessibleName("Invite member");
    expect(dialog).toHaveAccessibleDescription("They will get an email.");
    expect(screen.getByText("Body")).toBeInTheDocument();
  });

  it("tells the owner and returns focus to the opener when the browser closes it", async () => {
    const onClose = vi.fn();
    render(<DialogHarness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);

    await userEvent.click(screen.getByRole("button", { name: "Close", hidden: true }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(getDialog()).not.toHaveAttribute("open");
    expect(opener).toHaveFocus();
  });

  it("closes when open becomes false, without calling onClose again", async () => {
    const onClose = vi.fn();
    render(<DialogHarness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);

    await userEvent.click(screen.getByRole("button", { name: "Done", hidden: true }));

    expect(getDialog()).not.toHaveAttribute("open");
    expect(onClose).not.toHaveBeenCalled();
    expect(opener).toHaveFocus();
  });
});

describe("ConfirmDialog", () => {
  function renderConfirm() {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Delete this post?"
        description="This cannot be undone."
        confirmLabel="Delete post"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );
    return { onConfirm, onCancel };
  }

  it("starts with focus on Cancel, not on the danger button", () => {
    renderConfirm();

    expect(screen.getByRole("button", { name: "Cancel", hidden: true })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Delete post", hidden: true })).not.toHaveFocus();
    expect(getDialog()).toHaveAccessibleDescription("This cannot be undone.");
  });

  it("calls onConfirm only for the confirm button", async () => {
    const { onConfirm, onCancel } = renderConfirm();

    await userEvent.click(screen.getByRole("button", { name: "Delete post", hidden: true }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("calls onCancel for Cancel and for the close button", async () => {
    const { onConfirm, onCancel } = renderConfirm();

    await userEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Close", hidden: true }));
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("Drawer", () => {
  it("opens as a labelled modal and reports a close", async () => {
    const onClose = vi.fn();
    render(
      <Drawer open title="Post details" onClose={onClose}>
        <p>Thread</p>
      </Drawer>,
    );

    const drawer = getDialog();
    expect(drawer).toHaveAttribute("open");
    expect(drawer).toHaveAccessibleName("Post details");

    await userEvent.click(screen.getByRole("button", { name: "Close", hidden: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
