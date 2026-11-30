import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Route } from "next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { useReplyDraft } from "@/features/engagement/components/reply-draft";

import type { CommentDto, CommentThreadDto } from "../types";

import { CommentReplyDrawer, type CommentReplyDrawerProps } from "./comment-reply-drawer";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replyToCommentAction: vi.fn(),
  hideCommentAction: vi.fn(),
  deleteCommentAction: vi.fn(),
  assignCommentAction: vi.fn(),
  setCommentStatusAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));
vi.mock("../actions", () => ({
  replyToCommentAction: mocks.replyToCommentAction,
  hideCommentAction: mocks.hideCommentAction,
  deleteCommentAction: mocks.deleteCommentAction,
  assignCommentAction: mocks.assignCommentAction,
  setCommentStatusAction: mocks.setCommentStatusAction,
}));

const COMMENT_ID = "c0000000-0000-4000-8000-000000000001";
const ALLOWED = { allowed: true, reason: null };
const ALL = { canReply: true, canHide: true, canAssign: true };
const READ_ONLY = { canReply: false, canHide: false, canAssign: false };

function comment(overrides: Partial<CommentDto> = {}): CommentDto {
  return {
    id: COMMENT_ID,
    socialAccountId: "aaaaaaaa-0000-4000-8000-0000000000a1",
    platform: "facebook",
    externalPostId: "ext-post-1",
    parentCommentId: null,
    direction: "inbound",
    authorName: "Test Person One",
    authorAvatarUrl: null,
    body: "Is this gluten free?",
    status: "new",
    isHidden: false,
    sentiment: null,
    assignedTo: null,
    platformCreatedAt: "2026-11-29T11:00:00.000Z",
    ...overrides,
  };
}

function thread(overrides: Partial<CommentThreadDto> = {}): CommentThreadDto {
  return {
    selectedId: COMMENT_ID,
    root: comment(),
    replies: [],
    account: {
      id: "aaaaaaaa-0000-4000-8000-0000000000a1",
      platform: "facebook",
      displayName: "Acme Page",
      username: "acme",
      avatarUrl: null,
    },
    post: { externalPostId: "ext-post-1", postVariantId: null, excerpt: "Our new bread is here", url: null },
    capabilities: { reply: ALLOWED, hide: ALLOWED, delete: ALLOWED },
    ...overrides,
  };
}

function renderDrawer(overrides: Partial<CommentReplyDrawerProps> = {}) {
  return render(
    <ToastProvider>
      <CommentReplyDrawer
        workspaceSlug="acme"
        thread={thread()}
        permissions={ALL}
        assignees={[{ userId: "a0000000-0000-4000-8000-000000000003", name: "Erin Editor" }]}
        closeHref={"/w/acme/comments" as Route}
        now="2026-11-29T12:00:00.000Z"
        {...overrides}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const action of [
    mocks.replyToCommentAction,
    mocks.hideCommentAction,
    mocks.deleteCommentAction,
    mocks.assignCommentAction,
    mocks.setCommentStatusAction,
  ]) {
    action.mockResolvedValue({ ok: true, data: undefined });
  }
});

describe("CommentReplyDrawer", () => {
  it("shows the thread, the post, and sentiment as missing while it has no label", () => {
    renderDrawer({
      thread: thread({
        replies: [comment({ id: "c0000000-0000-4000-8000-000000000002", direction: "outbound", authorName: "Acme Page", body: "Yes, it is.", status: "read", parentCommentId: COMMENT_ID })],
      }),
    });

    const dialog = screen.getByRole("dialog", { name: "Comment" });
    expect(within(dialog).getByText("Our new bread is here")).toBeInTheDocument();
    expect(within(dialog).getByText("Is this gluten free?")).toBeInTheDocument();
    expect(within(dialog).getByText("Yes, it is.")).toBeInTheDocument();
    expect(within(dialog).getByText("Your account")).toBeInTheDocument();

    const sentiment = within(dialog).getByText("Sentiment");
    expect(sentiment.nextElementSibling).toHaveTextContent("—");
  });

  it("renders a hostile comment as text, linking only its http(s) URL", () => {
    const body = '<img src=x onerror="alert(1)"> javascript:alert(1) see https://example.com/menu.';
    const { baseElement } = renderDrawer({ thread: thread({ root: comment({ body }) }) });

    expect(baseElement.querySelector("img[src='x']")).toBeNull();
    expect(screen.getByText(/<img src=x onerror="alert\(1\)">/)).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://example.com/menu");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer nofollow");
  });

  it("disables the hide control on LinkedIn and says why, while delete stays usable", () => {
    const reason = "LinkedIn has no way to hide a comment through its API. You can delete the comment instead.";
    renderDrawer({
      thread: thread({
        root: comment({ platform: "linkedin" }),
        account: { ...thread().account, platform: "linkedin" },
        capabilities: { reply: ALLOWED, hide: { allowed: false, reason }, delete: ALLOWED },
      }),
    });

    const hide = screen.getByRole("button", { name: "Hide comment" });
    expect(hide).toBeDisabled();
    expect(hide).toHaveAccessibleDescription(reason);
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.getByRole("button", { name: "Delete comment" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Your reply" })).toBeEnabled();
  });

  it("disables the reply box with the reason when the account cannot reply", () => {
    const reason = "This Facebook account was connected without the permission to manage comments. Reconnect it and accept the comment permissions.";
    const blocked = { allowed: false, reason };
    renderDrawer({ thread: thread({ capabilities: { reply: blocked, hide: blocked, delete: blocked } }) });

    expect(screen.getByRole("textbox", { name: "Your reply" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send reply" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hide comment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete comment" })).toBeDisabled();
    expect(screen.getAllByText(reason).length).toBeGreaterThan(0);
  });

  it("shows a viewer the thread but no reply box, moderation or assignment", () => {
    renderDrawer({ permissions: READ_ONLY, assignees: [] });

    expect(screen.getByText("Is this gluten free?")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send reply" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide comment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete comment" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark as read" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Assigned to" })).not.toBeInTheDocument();
    expect(screen.getByText(/can read comments but cannot reply/)).toBeInTheDocument();
  });

  it("sends a reply and clears the box", async () => {
    const user = userEvent.setup();
    renderDrawer();

    const box = screen.getByRole("textbox", { name: "Your reply" });
    expect(screen.getByRole("button", { name: "Send reply" })).toBeDisabled();
    await user.type(box, "Yes, it is.");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    expect(mocks.replyToCommentAction).toHaveBeenCalledWith({ workspaceSlug: "acme", commentId: COMMENT_ID, text: "Yes, it is." });
    expect(await screen.findByText("Reply posted")).toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("keeps the text and shows the platform's plain-language error when the reply fails", async () => {
    const user = userEvent.setup();
    mocks.replyToCommentAction.mockResolvedValue({
      ok: false,
      error: { code: "PLATFORM_ERROR", message: "Facebook did not answer. Nothing was posted. Try again in a moment." },
    });
    renderDrawer();

    await user.type(screen.getByRole("textbox", { name: "Your reply" }), "Yes");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByText(/Facebook did not answer/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Your reply" })).toHaveValue("Yes");
  });

  it("asks before deleting, and deletes only after confirmation", async () => {
    const user = userEvent.setup();
    renderDrawer();

    await user.click(screen.getByRole("button", { name: "Delete comment" }));
    expect(mocks.deleteCommentAction).not.toHaveBeenCalled();

    const confirm = screen.getByRole("dialog", { name: "Delete this comment?" });
    expect(within(confirm).getByText(/removed from Facebook for everyone/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "Delete comment" }));

    expect(mocks.deleteCommentAction).toHaveBeenCalledWith({ workspaceSlug: "acme", commentId: COMMENT_ID });
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/w/acme/comments", { scroll: false }));
  });

  it("hides, assigns and marks as read through the actions", async () => {
    const user = userEvent.setup();
    renderDrawer();

    await user.click(screen.getByRole("button", { name: "Hide comment" }));
    expect(mocks.hideCommentAction).toHaveBeenCalledWith({ workspaceSlug: "acme", commentId: COMMENT_ID, hidden: true });

    // Controls are disabled while an action runs.
    await vi.waitFor(() => expect(screen.getByRole("combobox", { name: "Assigned to" })).toBeEnabled());
    await user.selectOptions(screen.getByRole("combobox", { name: "Assigned to" }), "Erin Editor");
    expect(mocks.assignCommentAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      commentId: COMMENT_ID,
      assigneeId: "a0000000-0000-4000-8000-000000000003",
    });

    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Mark as read" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Mark as read" }));
    expect(mocks.setCommentStatusAction).toHaveBeenCalledWith({ workspaceSlug: "acme", commentIds: [COMMENT_ID], status: "read" });
  });

  it("offers to show a hidden comment again", async () => {
    const user = userEvent.setup();
    renderDrawer({ thread: thread({ root: comment({ isHidden: true }) }) });

    await user.click(screen.getByRole("button", { name: "Show comment" }));
    expect(mocks.hideCommentAction).toHaveBeenCalledWith({ workspaceSlug: "acme", commentId: COMMENT_ID, hidden: false });
  });

  it("mounts the AI suggestion slot above the reply box, inside the draft provider", async () => {
    const user = userEvent.setup();
    function Suggest() {
      const draft = useReplyDraft();
      return (
        <button type="button" onClick={() => draft.applySuggestion(`Draft for ${draft.target.type}`)}>
          Suggest reply
        </button>
      );
    }
    const { baseElement } = renderDrawer({ aiSuggestionSlot: <Suggest /> });

    const slot = baseElement.querySelector('[data-slot="ai-reply-suggestion"]');
    expect(slot).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(screen.getByRole("textbox", { name: "Your reply" })).toHaveValue("Draft for comment");
    expect(mocks.replyToCommentAction).not.toHaveBeenCalled();
  });

  it("renders no slot element while the slot is empty", () => {
    const { baseElement } = renderDrawer();
    expect(baseElement.querySelector('[data-slot="ai-reply-suggestion"]')).toBeNull();
  });
});
