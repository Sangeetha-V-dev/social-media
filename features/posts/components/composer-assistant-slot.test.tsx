import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";

import { PostComposer } from "./composer";
import { useComposerAssistant } from "./composer-assistant-context";

const mocks = vi.hoisted(() => ({
  createPostAction: vi.fn(),
  updatePostAction: vi.fn(),
  validatePostAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../actions", () => ({
  approvePostAction: vi.fn(),
  createPostAction: mocks.createPostAction,
  submitForApprovalAction: vi.fn(),
  updatePostAction: mocks.updatePostAction,
  validatePostAction: mocks.validatePostAction,
  rejectPostAction: vi.fn(),
}));
vi.mock("@/features/media/actions", () => ({}));

/** Stands in for the AI assistant: shows what the slot can read and uses both functions. */
function Probe() {
  const composer = useComposerAssistant();
  return (
    <div>
      <output data-testid="assistant-view">{`${composer.workspaceSlug}|${composer.label}|${composer.platform ?? "none"}|${composer.text}`}</output>
      <button type="button" onClick={() => composer.insertText("Inserted by the assistant")}>
        probe insert
      </button>
      <button type="button" onClick={() => composer.replaceText("Replaced by the assistant")}>
        probe replace
      </button>
    </div>
  );
}

function renderComposer(assistantSlot?: ReactNode) {
  return render(
    <ToastProvider>
      <PostComposer
        workspaceSlug="acme"
        targets={[]}
        canUpload={false}
        canApprove={false}
        canSchedule={false}
        showSubmit={false}
        assistantSlot={assistantSlot}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.validatePostAction.mockResolvedValue({ ok: true, data: { hasErrors: false, variants: [], postIssues: [] } });
});

describe("PostComposer assistant slot", () => {
  it("renders no assistant area without a slot", () => {
    const { container } = renderComposer();
    expect(container.querySelector('[data-slot="composer-assistant"]')).toBeNull();
  });

  it("gives the slot the text of the open tab", async () => {
    const user = userEvent.setup();
    renderComposer(<Probe />);

    await user.type(screen.getByRole("textbox", { name: "Post text" }), "Hello");

    expect(screen.getByTestId("assistant-view")).toHaveTextContent("acme|Shared text|none|Hello");
  });

  it("insertText appends to the text, which stays editable and unsaved", async () => {
    const user = userEvent.setup();
    renderComposer(<Probe />);
    const box = screen.getByRole("textbox", { name: "Post text" });
    await user.type(box, "Hello");

    await user.click(screen.getByRole("button", { name: "probe insert" }));

    expect(box).toHaveValue("Hello\n\nInserted by the assistant");
    await user.type(box, "!");
    expect(box).toHaveValue("Hello\n\nInserted by the assistant!");
    // Putting text into the editor saves nothing by itself.
    expect(mocks.createPostAction).not.toHaveBeenCalled();
    expect(mocks.updatePostAction).not.toHaveBeenCalled();
  });

  it("insertText into an empty editor adds no blank lines, and replaceText replaces", async () => {
    const user = userEvent.setup();
    renderComposer(<Probe />);
    const box = screen.getByRole("textbox", { name: "Post text" });

    await user.click(screen.getByRole("button", { name: "probe insert" }));
    expect(box).toHaveValue("Inserted by the assistant");

    await user.click(screen.getByRole("button", { name: "probe replace" }));
    expect(box).toHaveValue("Replaced by the assistant");
    expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled();
  });
});
