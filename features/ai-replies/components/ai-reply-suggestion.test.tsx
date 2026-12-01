import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ReplyDraftProvider, useReplyDraft } from "@/features/engagement/components/reply-draft";

import { AiReplySuggestion } from "./ai-reply-suggestion";
import { ApprovalQueue } from "./approval-queue";

const mocks = vi.hoisted(() => ({
  suggestReplyAction: vi.fn(),
  approveSuggestionAction: vi.fn(),
  rejectSuggestionAction: vi.fn(),
}));

vi.mock("../actions", () => ({
  suggestReplyAction: mocks.suggestReplyAction,
  approveSuggestionAction: mocks.approveSuggestionAction,
  rejectSuggestionAction: mocks.rejectSuggestionAction,
}));
// The shared label lives in a module that also imports the AI studio's Server Actions.
vi.mock("@/features/ai-studio/actions", () => ({ createDraftFromAiAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const COMMENT_ID = "c0000000-0000-4000-8000-000000000001";
const SUGGESTION_ID = "50000000-0000-4000-8000-000000000001";
const MARKUP = '<b>Thanks</b> <img src=x onerror="alert(1)">';
const AI = { available: true, synthetic: true, disabledReason: null };

/** Shows what is in the reply box, as the real reply form would. */
function ReplyBoxProbe() {
  const draft = useReplyDraft();
  return (
    <output data-testid="reply-box" data-suggestion={draft.isSuggestion}>
      {draft.text}
    </output>
  );
}

function renderSlot(props: Partial<Parameters<typeof AiReplySuggestion>[0]> = {}, canReply = true) {
  return render(
    <ReplyDraftProvider target={{ type: "comment", id: COMMENT_ID }} canReply={canReply}>
      <AiReplySuggestion workspaceSlug="acme" ai={AI} canApprove {...props} />
      <ReplyBoxProbe />
    </ReplyDraftProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.suggestReplyAction.mockResolvedValue({
    ok: true,
    data: { suggestionId: SUGGESTION_ID, text: "Yes, we ship to Canada.", synthetic: true, expiresAt: null },
  });
  mocks.rejectSuggestionAction.mockResolvedValue({ ok: true, data: undefined });
  mocks.approveSuggestionAction.mockResolvedValue({ ok: true, data: { status: "sent" } });
});

describe("AiReplySuggestion", () => {
  it("asks for a draft for the open comment and shows it as a suggestion that was not sent", async () => {
    const user = userEvent.setup();
    renderSlot();

    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(mocks.suggestReplyAction).toHaveBeenCalledWith({ workspaceSlug: "acme", targetType: "comment", commentId: COMMENT_ID });
    expect(await screen.findByText("Yes, we ship to Canada.")).toBeInTheDocument();
    expect(screen.getByText("AI suggestion")).toBeInTheDocument();
    expect(screen.getByText("Pending approval")).toBeInTheDocument();
    expect(screen.getByText("Synthetic test output")).toBeInTheDocument();
    expect(screen.getByText(/Not sent\./)).toBeInTheDocument();
    // The reply box is untouched until the person chooses to use the draft.
    expect(screen.getByTestId("reply-box")).toHaveTextContent("");
  });

  it("Use puts the draft into the reply box as a suggestion and sends nothing", async () => {
    const user = userEvent.setup();
    renderSlot();
    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    await user.click(await screen.findByRole("button", { name: "Use" }));

    expect(screen.getByTestId("reply-box")).toHaveTextContent("Yes, we ship to Canada.");
    expect(screen.getByTestId("reply-box")).toHaveAttribute("data-suggestion", "true");
    expect(mocks.approveSuggestionAction).not.toHaveBeenCalled();
  });

  it("asks for a message draft in a conversation", async () => {
    const user = userEvent.setup();
    render(
      <ReplyDraftProvider target={{ type: "conversation", id: COMMENT_ID }} canReply>
        <AiReplySuggestion workspaceSlug="acme" ai={AI} canApprove />
      </ReplyDraftProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(mocks.suggestReplyAction).toHaveBeenCalledWith({ workspaceSlug: "acme", targetType: "message", conversationId: COMMENT_ID });
  });

  it("renders the draft as text, never as markup", async () => {
    const user = userEvent.setup();
    mocks.suggestReplyAction.mockResolvedValue({
      ok: true,
      data: { suggestionId: SUGGESTION_ID, text: MARKUP, synthetic: false, expiresAt: null },
    });
    const { container } = renderSlot();

    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(await screen.findByText(MARKUP)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("offers no Use button to a role that cannot reply: the draft waits in the queue", async () => {
    const user = userEvent.setup();
    renderSlot({ canApprove: false }, false);

    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(await screen.findByText(/waits in the approval queue/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });

  it("is disabled with the reason when AI is unavailable or the credits are used up", () => {
    renderSlot({ ai: { available: false, synthetic: false, disabledReason: "AI is not set up for this installation yet." } });

    expect(screen.getByRole("button", { name: "Suggest reply" })).toBeDisabled();
    expect(screen.getByText("AI is not set up for this installation yet.")).toBeInTheDocument();
  });

  it("disables itself with the message when the server says the credits ran out", async () => {
    const user = userEvent.setup();
    mocks.suggestReplyAction.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "No credits left this month." } });
    renderSlot();

    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(await screen.findByText("No credits left this month.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Suggest reply" })).toBeDisabled();
  });

  it("shows a draft that is already waiting and lets an approver discard it", async () => {
    const user = userEvent.setup();
    renderSlot({
      initial: {
        id: SUGGESTION_ID,
        targetType: "comment",
        targetId: COMMENT_ID,
        text: "An earlier draft",
        status: "pending_approval",
        createdAt: "2026-11-30T10:00:00.000Z",
        expiresAt: null,
      },
    });

    expect(screen.getByText("An earlier draft")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(mocks.rejectSuggestionAction).toHaveBeenCalledWith({ workspaceSlug: "acme", suggestionId: SUGGESTION_ID });
    expect(screen.queryByText("An earlier draft")).toBeNull();
  });
});

describe("ApprovalQueue", () => {
  const item = {
    id: SUGGESTION_ID,
    targetType: "comment" as const,
    targetId: COMMENT_ID,
    text: "Yes, we ship to Canada.",
    status: "pending_approval" as const,
    createdAt: "2026-11-30T10:00:00.000Z",
    expiresAt: null,
    platform: "facebook" as const,
    accountName: "Acme Page",
    authorName: "Sam",
    incomingText: "Do you ship to Canada?",
  };

  function renderQueue(props: Partial<Parameters<typeof ApprovalQueue>[0]> = {}) {
    return render(
      <ToastProvider>
        <ApprovalQueue workspaceSlug="acme" items={[item]} canApprove synthetic={false} {...props} />
      </ToastProvider>,
    );
  }

  it("renders nothing when no draft is waiting", () => {
    const { container } = renderQueue({ items: [] });
    expect(container.querySelector('[data-slot="ai-approval-queue"]')).toBeNull();
  });

  it("shows the comment, the draft and its status", () => {
    renderQueue();

    expect(screen.getByRole("heading", { name: "AI replies waiting for approval" })).toBeInTheDocument();
    expect(screen.getByText("Do you ship to Canada?")).toBeInTheDocument();
    expect(screen.getByText("Yes, we ship to Canada.")).toBeInTheDocument();
    expect(screen.getByText("Pending approval")).toBeInTheDocument();
  });

  it("approves the draft as it is", async () => {
    const user = userEvent.setup();
    renderQueue();

    await user.click(screen.getByRole("button", { name: "Approve and send" }));

    expect(mocks.approveSuggestionAction).toHaveBeenCalledWith({ workspaceSlug: "acme", suggestionId: SUGGESTION_ID, finalText: undefined });
    expect(await screen.findByText("Sent")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve and send" })).toBeNull();
  });

  it("sends the edited text when the reviewer changed it", async () => {
    const user = userEvent.setup();
    renderQueue();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const box = screen.getByRole("textbox", { name: "Reply" });
    await user.clear(box);
    await user.type(box, "We do, in five days.");
    await user.click(screen.getByRole("button", { name: "Approve and send" }));

    expect(mocks.approveSuggestionAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      suggestionId: SUGGESTION_ID,
      finalText: "We do, in five days.",
    });
  });

  it("rejects a draft without sending it", async () => {
    const user = userEvent.setup();
    renderQueue();

    await user.click(screen.getByRole("button", { name: "Reject" }));

    expect(mocks.rejectSuggestionAction).toHaveBeenCalledWith({ workspaceSlug: "acme", suggestionId: SUGGESTION_ID });
    expect(mocks.approveSuggestionAction).not.toHaveBeenCalled();
    expect(await screen.findByText("Rejected")).toBeInTheDocument();
  });

  it("shows the reason when the platform refused the reply", async () => {
    const user = userEvent.setup();
    mocks.approveSuggestionAction.mockResolvedValue({ ok: false, error: { code: "PLATFORM_ERROR", message: "Facebook refused the reply." } });
    renderQueue();

    await user.click(screen.getByRole("button", { name: "Approve and send" }));

    expect((await screen.findAllByText("Facebook refused the reply.")).length).toBeGreaterThan(0);
  });

  it("is read-only for a role that may not approve", () => {
    renderQueue({ canApprove: false });

    expect(screen.queryByRole("button", { name: "Approve and send" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  });

  it("renders the draft and the comment as text, never as markup", () => {
    const { container } = renderQueue({ items: [{ ...item, text: MARKUP, incomingText: MARKUP }] });

    expect(screen.getAllByText(MARKUP)).toHaveLength(2);
    expect(container.querySelector("img")).toBeNull();
  });
});
