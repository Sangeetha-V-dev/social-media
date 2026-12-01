import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useReplyDraft } from "@/features/engagement/components/reply-draft";

import { ReplyBox, type ReplyBoxProps } from "./reply-box";

const mocks = vi.hoisted(() => ({ sendMessageAction: vi.fn() }));

vi.mock("../actions", () => ({ sendMessageAction: mocks.sendMessageAction }));

const NOW = new Date("2026-11-29T12:00:00.000Z");
const HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();

const ALLOWED = { allowed: true, reason: null };

function renderBox(overrides: Partial<ReplyBoxProps> = {}) {
  return render(
    <ReplyBox
      workspaceSlug="acme"
      conversationId="d0000000-0000-4000-8000-000000000001"
      platform="instagram"
      lastInboundAt={hoursAgo(21)}
      send={ALLOWED}
      textLimit={{ max: 1000, unit: "bytes" }}
      canReply
      now={NOW.toISOString()}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  mocks.sendMessageAction.mockReset();
  // Only the clock is faked, so user events and effects still run on real timers.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ReplyBox", () => {
  it("shows how long the reply window stays open", () => {
    renderBox();

    expect(screen.getByText("Reply window closes in 3h")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  });

  it("shows minutes in the last hour", () => {
    renderBox({ lastInboundAt: new Date(NOW.getTime() - 24 * HOUR + 20 * 60_000).toISOString() });

    expect(screen.getByText("Reply window closes in 20m")).toBeInTheDocument();
  });

  it("blocks the message box with the explanation when the window is closed", async () => {
    const user = userEvent.setup();
    renderBox({ lastInboundAt: hoursAgo(30) });

    expect(screen.getByText(/The reply window is closed\. Instagram allows a reply only within 24 hours/)).toBeInTheDocument();
    const box = screen.getByRole("textbox", { name: "Message" });
    expect(box).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    await user.type(box, "hello");
    expect(mocks.sendMessageAction).not.toHaveBeenCalled();
  });

  it("blocks a first message: the person has to write first", () => {
    renderBox({ lastInboundAt: null });

    expect(screen.getByText(/has not written yet/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  });

  it("shows the platform's reason when the account cannot send messages at all", () => {
    renderBox({
      platform: "youtube",
      send: { allowed: false, reason: "YouTube has no messaging API, so there are no direct messages to show or send." },
      textLimit: null,
    });

    expect(screen.getByText(/YouTube has no messaging API/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeDisabled();
  });

  it("shows no message box to a role that cannot reply", () => {
    renderBox({ canReply: false });

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send message" })).not.toBeInTheDocument();
    expect(screen.getByText(/cannot send messages/)).toBeInTheDocument();
  });

  it("sends the message and clears the box", async () => {
    const user = userEvent.setup();
    mocks.sendMessageAction.mockResolvedValue({ ok: true, data: {} });
    renderBox();

    const box = screen.getByRole("textbox", { name: "Message" });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    await user.type(box, "Hi there");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(mocks.sendMessageAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      conversationId: "d0000000-0000-4000-8000-000000000001",
      text: "Hi there",
    });
    expect(box).toHaveValue("");
  });

  it("keeps the text and shows the server's explanation when sending is refused", async () => {
    const user = userEvent.setup();
    mocks.sendMessageAction.mockResolvedValue({
      ok: false,
      error: { code: "CONFLICT", message: "The reply window is closed. Instagram allows a reply only within 24 hours." },
    });
    renderBox();

    await user.type(screen.getByRole("textbox", { name: "Message" }), "Hi there");
    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(await screen.findByText(/The reply window is closed\. Instagram allows/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Hi there");
    expect(screen.getByRole("textbox", { name: "Message" })).toBeInvalid();
  });

  it("counts Instagram messages in bytes and refuses one that is too long", async () => {
    renderBox();
    const box = screen.getByRole("textbox", { name: "Message" });

    await act(async () => {
      // 501 two-byte characters: 1,002 bytes.
      await userEvent.setup().click(box);
      await userEvent.setup().paste("é".repeat(501));
    });

    expect(screen.getByText("Instagram messages can be at most 1,000 bytes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("renders the AI suggestion slot above the box and lets it fill the draft", async () => {
    const user = userEvent.setup();
    function Suggest() {
      const draft = useReplyDraft();
      return (
        <button type="button" onClick={() => draft.applySuggestion("Thanks for asking!")}>
          Suggest reply
        </button>
      );
    }
    const { container } = renderBox({ aiSuggestionSlot: <Suggest /> });

    expect(container.querySelector('[data-slot="ai-reply-suggestion"]')).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Suggest reply" }));

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Thanks for asking!");
    expect(screen.getByText(/This is an AI suggestion/)).toBeInTheDocument();
    // A suggestion is never sent on its own.
    expect(mocks.sendMessageAction).not.toHaveBeenCalled();
  });

  it("renders no slot element while the slot is empty", () => {
    const { container } = renderBox();
    expect(container.querySelector('[data-slot="ai-reply-suggestion"]')).toBeNull();
  });
});
