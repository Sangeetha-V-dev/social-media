import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import {
  ComposerAssistantContext,
  type ComposerAssistantValue,
} from "@/features/posts/components/composer-assistant-context";

import type { AiStatusDto } from "../types";
import { AiStudio, type AiStudioProps } from "./ai-studio";

// These tests type into several forms through user-event. They pass in well under
// a second each alone, but run past the default 5 s when the whole suite shares the CPU.
vi.setConfig({ testTimeout: 30_000 });
import { ComposerAssistant } from "./composer-assistant";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  generateCaptionsAction: vi.fn(),
  suggestHashtagsAction: vi.fn(),
  rewriteContentAction: vi.fn(),
  repurposeContentAction: vi.fn(),
  generateIdeasAction: vi.fn(),
  generateCampaignAction: vi.fn(),
  createCampaignDraftsAction: vi.fn(),
  createDraftFromAiAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("../actions", () => ({
  generateCaptionsAction: mocks.generateCaptionsAction,
  suggestHashtagsAction: mocks.suggestHashtagsAction,
  rewriteContentAction: mocks.rewriteContentAction,
  repurposeContentAction: mocks.repurposeContentAction,
  generateIdeasAction: mocks.generateIdeasAction,
  generateCampaignAction: mocks.generateCampaignAction,
  createCampaignDraftsAction: mocks.createCampaignDraftsAction,
  createDraftFromAiAction: mocks.createDraftFromAiAction,
}));

const GENERATION_ID = "90000000-0000-4000-8000-000000000001";
const POST_ID = "70000000-0000-4000-8000-000000000001";
const ACCOUNT_ID = "aaaaaaaa-0000-4000-8000-0000000000a1";
const MARKUP = '<b>Bold</b> <img src=x onerror="alert(1)">';

const usage = (used: number) => ({ used, limit: 50, remaining: 50 - used, periodStart: "2026-11-01" });
const STATUS: AiStatusDto = { available: true, synthetic: true, unavailableReason: null, usage: usage(10) };
const meta = (used: number) => ({ generationId: GENERATION_ID, synthetic: true, usage: usage(used), dropped: 0 });

function renderStudio(props: Partial<AiStudioProps> = {}) {
  return render(
    <ToastProvider>
      <AiStudio
        workspaceSlug="acme"
        tool="captions"
        status={STATUS}
        platforms={["instagram", "facebook"]}
        accounts={[{ accountId: ACCOUNT_ID, platform: "instagram", displayName: "Acme" }]}
        canCreatePosts
        canUseTopPosts
        {...props}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.generateCaptionsAction.mockResolvedValue({ ok: true, data: { ...meta(11), captions: ["First caption", "Second caption"] } });
  mocks.createDraftFromAiAction.mockResolvedValue({ ok: true, data: { postId: POST_ID } });
});

describe("AiStudio", () => {
  it("has the six tools as tabs and opens the one named in the address", () => {
    renderStudio({ tool: "rewrite" });

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Captions",
      "Hashtags",
      "Rewrite",
      "Repurpose",
      "Ideas",
      "Campaign",
    ]);
    expect(screen.getByRole("tab", { name: "Rewrite" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: /Text to rewrite/ })).toBeInTheDocument();
  });

  it("puts the chosen tool into the address", async () => {
    const user = userEvent.setup();
    renderStudio();

    await user.click(screen.getByRole("tab", { name: "Hashtags" }));

    expect(mocks.replace).toHaveBeenCalledWith("/w/acme/ai-studio?tool=hashtags", { scroll: false });
    expect(screen.getByRole("button", { name: "Suggest hashtags" })).toBeInTheDocument();
  });

  it("generates captions, labels them as synthetic and lowers the credits meter", async () => {
    const user = userEvent.setup();
    const { container } = renderStudio();
    expect(screen.getByText("40 credits left. One generation uses one credit.")).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "Our spring sale");
    await user.click(screen.getByRole("button", { name: "Generate captions" }));

    expect(mocks.generateCaptionsAction).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceSlug: "acme", topic: "Our spring sale", platform: "instagram", tone: "friendly", count: 3 }),
    );
    expect(await screen.findByText("First caption")).toBeInTheDocument();
    expect(screen.getAllByText("Synthetic test output")).toHaveLength(2);
    expect(screen.getByText("39 credits left. One generation uses one credit.")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="ai-credits"]')).toHaveAttribute("data-remaining", "39");
  });

  it("Use in composer saves the text as a draft and opens the composer on it", async () => {
    const user = userEvent.setup();
    renderStudio();
    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "Our spring sale");
    await user.click(screen.getByRole("button", { name: "Generate captions" }));
    await screen.findByText("First caption");

    await user.click(screen.getAllByRole("button", { name: "Use in composer" })[0] as HTMLElement);

    expect(mocks.createDraftFromAiAction).toHaveBeenCalledWith({ workspaceSlug: "acme", text: "First caption", generationId: GENERATION_ID });
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/w/acme/posts/${POST_ID}/edit`));
  });

  it("renders generated text as text, never as markup", async () => {
    const user = userEvent.setup();
    mocks.generateCaptionsAction.mockResolvedValue({ ok: true, data: { ...meta(11), captions: [MARKUP] } });
    const { container } = renderStudio();

    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "x");
    await user.click(screen.getByRole("button", { name: "Generate captions" }));

    expect(await screen.findByText(MARKUP)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("disables the tools with the message when the credits are used up", () => {
    renderStudio({ status: { ...STATUS, usage: usage(50) } });

    expect(screen.getByText(/used all of its AI credits for this month/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate captions" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /What is the post about/ })).toBeDisabled();
  });

  it("disables the tools when the server answers that the credits ran out", async () => {
    const user = userEvent.setup();
    mocks.generateCaptionsAction.mockResolvedValue({ ok: false, error: { code: "LIMIT_REACHED", message: "No credits left." } });
    renderStudio();

    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "x");
    await user.click(screen.getByRole("button", { name: "Generate captions" }));

    expect(await screen.findByText("No credits left.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate captions" })).toBeDisabled();
    expect(screen.getByText("0 credits left. One generation uses one credit.")).toBeInTheDocument();
  });

  it("disables the tools with the reason when AI is unavailable", () => {
    renderStudio({
      status: { available: false, synthetic: false, unavailableReason: "AI is not set up for this installation yet.", usage: usage(0) },
    });

    expect(screen.getByText("AI is not set up for this installation yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate captions" })).toBeDisabled();
  });

  it("shows missing credit data as missing, not as zero", () => {
    renderStudio({ status: { ...STATUS, usage: null } });

    expect(screen.getByText("AI credit usage is not available right now.")).toBeInTheDocument();
    // Unknown usage does not block the tools: the server decides when a generation is asked for.
    expect(screen.getByRole("textbox", { name: /What is the post about/ })).toBeEnabled();
  });

  it("shows the error of a failed generation and keeps the form usable", async () => {
    const user = userEvent.setup();
    mocks.generateCaptionsAction.mockResolvedValue({
      ok: false,
      error: { code: "PLATFORM_ERROR", message: "AI is temporarily unavailable. Nothing was charged." },
    });
    renderStudio();

    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "x");
    await user.click(screen.getByRole("button", { name: "Generate captions" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("AI is temporarily unavailable. Nothing was charged.");
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Generate captions" })).toBeEnabled());
  });

  it("campaign: shows a plan first and creates drafts only after the user confirms", async () => {
    const user = userEvent.setup();
    mocks.generateCampaignAction.mockResolvedValue({
      ok: true,
      data: {
        ...meta(11),
        accountIds: [ACCOUNT_ID],
        drafts: [
          { date: "2027-01-04", theme: "Opening", text: "First post" },
          { date: "2027-01-07", theme: "Menu", text: "Second post" },
        ],
      },
    });
    mocks.createCampaignDraftsAction.mockResolvedValue({ ok: true, data: { generationId: GENERATION_ID, drafts: [{ postId: POST_ID }] } });
    renderStudio({ tool: "campaign" });

    await user.type(screen.getByRole("textbox", { name: /Goal of the campaign/ }), "Announce the menu");
    await user.click(screen.getByRole("checkbox", { name: "Instagram · Acme" }));
    await user.click(screen.getByRole("button", { name: "Plan campaign" }));

    expect(await screen.findByText("First post")).toBeInTheDocument();
    expect(mocks.createCampaignDraftsAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole("checkbox", { name: "2027-01-07 · Menu" }));
    await user.click(screen.getByRole("button", { name: "Create 1 draft post" }));

    expect(mocks.createCampaignDraftsAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      generationId: GENERATION_ID,
      accountIds: [ACCOUNT_ID],
      drafts: [{ date: "2027-01-04", theme: "Opening", text: "First post" }],
    });
    expect(await screen.findByText(/1 draft post was created\./)).toBeInTheDocument();
  });

  it("campaign: explains why a role that cannot create posts cannot use it", () => {
    renderStudio({ tool: "campaign", canCreatePosts: false });

    expect(screen.getByText(/your role cannot create posts/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Plan campaign" })).toBeNull();
  });
});

describe("ComposerAssistant", () => {
  function renderAssistant(composer: Partial<ComposerAssistantValue> = {}, status: AiStatusDto = STATUS) {
    const value: ComposerAssistantValue = {
      workspaceSlug: "acme",
      platform: "instagram",
      label: "Instagram",
      text: "Fresh bread every morning",
      insertText: vi.fn(),
      replaceText: vi.fn(),
      ...composer,
    };
    render(
      <ComposerAssistantContext value={value}>
        <ComposerAssistant workspaceSlug="acme" status={status} platforms={["instagram", "facebook"]} />
      </ComposerAssistantContext>,
    );
    return value;
  }

  it("suggests captions for the open tab and inserts one as editable text", async () => {
    const user = userEvent.setup();
    const composer = renderAssistant();

    await user.type(screen.getByRole("textbox", { name: /What is the post about/ }), "Our spring sale");
    await user.click(screen.getByRole("button", { name: "Suggest captions" }));

    expect(mocks.generateCaptionsAction).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceSlug: "acme", topic: "Our spring sale", platform: "instagram" }),
    );
    const list = await screen.findByRole("list", { name: "Suggested captions" });
    expect(screen.getByText("Synthetic test output")).toBeInTheDocument();
    await user.click(within(list).getAllByRole("button", { name: "Insert" })[0] as HTMLElement);

    expect(composer.insertText).toHaveBeenCalledWith("First caption");
    expect(composer.replaceText).not.toHaveBeenCalled();
  });

  it("adds suggested hashtags to the text of the open tab", async () => {
    const user = userEvent.setup();
    mocks.suggestHashtagsAction.mockResolvedValue({
      ok: true,
      data: { ...meta(11), hashtags: [{ tag: "#bread", reason: "The post is about bread." }, { tag: "#bakery", reason: "A bakery wrote it." }] },
    });
    const composer = renderAssistant();

    await user.click(screen.getByRole("tab", { name: "Hashtags" }));
    await user.click(screen.getByRole("button", { name: "Suggest hashtags" }));

    expect(mocks.suggestHashtagsAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      text: "Fresh bread every morning",
      platform: "instagram",
      count: 10,
    });
    await user.click(await screen.findByRole("button", { name: "Add to text" }));
    expect(composer.insertText).toHaveBeenCalledWith("#bread #bakery");
  });

  it("rewrites the open text and replaces it only when the author chooses to", async () => {
    const user = userEvent.setup();
    mocks.rewriteContentAction.mockResolvedValue({ ok: true, data: { ...meta(11), text: "Fresh bread, daily." } });
    const composer = renderAssistant();

    await user.click(screen.getByRole("tab", { name: "Rewrite" }));
    await user.click(screen.getByRole("button", { name: "Rewrite" }));

    expect(mocks.rewriteContentAction).toHaveBeenCalledWith({
      workspaceSlug: "acme",
      text: "Fresh bread every morning",
      mode: "shorter",
      platform: "instagram",
    });
    expect(await screen.findByText("Fresh bread, daily.")).toBeInTheDocument();
    expect(composer.replaceText).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Replace text" }));
    expect(composer.replaceText).toHaveBeenCalledWith("Fresh bread, daily.");
  });

  it("needs text before hashtags or a rewrite can be asked for", async () => {
    const user = userEvent.setup();
    renderAssistant({ text: "  " });

    await user.click(screen.getByRole("tab", { name: "Hashtags" }));
    expect(screen.getByRole("button", { name: "Suggest hashtags" })).toBeDisabled();
  });

  it("is disabled with the reason when AI is unavailable", () => {
    renderAssistant({}, { available: false, synthetic: false, unavailableReason: "AI is switched off for this installation.", usage: null });

    expect(screen.getByText("AI is switched off for this installation.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Suggest captions" })).toBeDisabled();
  });
});
