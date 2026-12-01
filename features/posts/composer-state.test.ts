// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { PickedMedia } from "@/features/media/types";

import {
  BASE_TAB,
  MAX_COMPOSER_MEDIA,
  composerReducer,
  composerStateFromPost,
  effectiveContent,
  emptyComposerState,
  isBlank,
  isDirty,
  toDraftInput,
  toValidationInput,
  type ComposerAction,
  type ComposerState,
} from "./composer-state";

const FB = "aaaaaaaa-0000-4000-8000-0000000000a1";
const LI = "aaaaaaaa-0000-4000-8000-0000000000a2";

function media(id: string, overrides: Partial<PickedMedia> = {}): PickedMedia {
  return {
    id,
    fileName: `${id}.jpg`,
    mimeType: "image/jpeg",
    kind: "image",
    sizeBytes: 1000,
    width: 100,
    height: 100,
    durationMs: null,
    altText: null,
    previewUrl: null,
    ...overrides,
  };
}

function run(actions: ComposerAction[], start: ComposerState = emptyComposerState()): ComposerState {
  return actions.reduce(composerReducer, start);
}

describe("composerReducer", () => {
  it("starts blank and clean", () => {
    const state = emptyComposerState();
    expect(isBlank(state)).toBe(true);
    expect(isDirty(state)).toBe(false);
    expect(state.activeTab).toBe(BASE_TAB);
  });

  it("marks the draft dirty on an edit and clean again when that revision is saved", () => {
    const edited = run([{ type: "set_content", value: "Hello" }]);
    expect(isDirty(edited)).toBe(true);
    expect(isBlank(edited)).toBe(false);
    expect(isDirty(composerReducer(edited, { type: "mark_saved", revision: edited.revision }))).toBe(false);
  });

  it("keeps newer edits dirty when an older save finishes", () => {
    const first = run([{ type: "set_content", value: "Hello" }]);
    const second = composerReducer(first, { type: "set_content", value: "Hello again" });
    const afterSave = composerReducer(second, { type: "mark_saved", revision: first.revision });
    expect(isDirty(afterSave)).toBe(true);
    expect(afterSave.content).toBe("Hello again");
  });

  it("never moves the saved revision backwards", () => {
    const state = run([
      { type: "set_content", value: "a" },
      { type: "set_content", value: "ab" },
      { type: "mark_saved", revision: 2 },
      { type: "mark_saved", revision: 1 },
    ]);
    expect(state.savedRevision).toBe(2);
  });

  it("does not count an unchanged value as an edit", () => {
    const state = run([{ type: "set_title", value: "Launch" }]);
    expect(composerReducer(state, { type: "set_title", value: "Launch" })).toBe(state);
    expect(composerReducer(state, { type: "set_link_url", value: "" })).toBe(state);
  });

  it("adds a variant that follows the shared text when an account is selected", () => {
    const state = run([
      { type: "set_content", value: "Shared" },
      { type: "toggle_account", accountId: FB },
      { type: "toggle_account", accountId: LI },
    ]);
    expect(state.accountIds).toEqual([FB, LI]);
    expect(state.variants[FB]).toEqual({ content: null, options: {} });
    expect(effectiveContent(state, FB)).toBe("Shared");
  });

  it("gives an account its own text without touching the others", () => {
    const state = run([
      { type: "set_content", value: "Shared" },
      { type: "toggle_account", accountId: FB },
      { type: "toggle_account", accountId: LI },
      { type: "set_variant_content", accountId: LI, value: "For LinkedIn" },
      { type: "set_content", value: "Shared, edited" },
    ]);
    expect(effectiveContent(state, LI)).toBe("For LinkedIn");
    expect(effectiveContent(state, FB)).toBe("Shared, edited");
  });

  it("returns a variant to the shared text", () => {
    const state = run([
      { type: "set_content", value: "Shared" },
      { type: "toggle_account", accountId: LI },
      { type: "set_variant_content", accountId: LI, value: "" },
    ]);
    // An emptied variant is its own (empty) text, not the shared text.
    expect(effectiveContent(state, LI)).toBe("");
    const reset = composerReducer(state, { type: "reset_variant_content", accountId: LI });
    expect(reset.variants[LI]?.content).toBeNull();
    expect(effectiveContent(reset, LI)).toBe("Shared");
  });

  it("ignores variant edits for an account that is not selected", () => {
    const state = emptyComposerState();
    expect(composerReducer(state, { type: "set_variant_content", accountId: FB, value: "x" })).toBe(state);
    expect(composerReducer(state, { type: "set_variant_option", accountId: FB, key: "title", value: "x" })).toBe(state);
    expect(composerReducer(state, { type: "set_active_tab", tab: FB })).toBe(state);
  });

  it("drops the variant and leaves its tab when an account is deselected", () => {
    const state = run([
      { type: "toggle_account", accountId: FB },
      { type: "set_variant_content", accountId: FB, value: "Mine" },
      { type: "set_active_tab", tab: FB },
      { type: "toggle_account", accountId: FB },
    ]);
    expect(state.accountIds).toEqual([]);
    expect(state.variants).toEqual({});
    expect(state.activeTab).toBe(BASE_TAB);
  });

  it("changing the tab is not an edit", () => {
    const state = run([{ type: "toggle_account", accountId: FB }, { type: "mark_saved", revision: 1 }]);
    const moved = composerReducer(state, { type: "set_active_tab", tab: FB });
    expect(moved.activeTab).toBe(FB);
    expect(isDirty(moved)).toBe(false);
  });

  it("sets platform options and removes a key when its value is emptied", () => {
    const state = run([
      { type: "toggle_account", accountId: FB },
      { type: "set_variant_option", accountId: FB, key: "title", value: "My video" },
      { type: "set_variant_option", accountId: FB, key: "notifySubscribers", value: false },
      { type: "set_variant_option", accountId: FB, key: "tags", value: ["a"] },
    ]);
    expect(state.variants[FB]?.options).toEqual({ title: "My video", notifySubscribers: false, tags: ["a"] });

    const cleared = run(
      [
        { type: "set_variant_option", accountId: FB, key: "title", value: "" },
        { type: "set_variant_option", accountId: FB, key: "tags", value: [] },
      ],
      state,
    );
    // `false` is a real value and stays; empty text and an empty list mean "not set".
    expect(cleared.variants[FB]?.options).toEqual({ notifySubscribers: false });
  });

  it("adds media once, keeps the order, and starts alt text from the asset", () => {
    const state = run([
      { type: "add_media", items: [media("a", { altText: "A cat" }), media("b")] },
      { type: "add_media", items: [media("a"), media("c")] },
    ]);
    expect(state.media.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(state.media[0]?.postAltText).toBe("A cat");
    expect(state.media[1]?.postAltText).toBe("");
  });

  it("stops at the media limit", () => {
    const many = Array.from({ length: MAX_COMPOSER_MEDIA + 5 }, (_, index) => media(`m${index}`));
    const state = run([{ type: "add_media", items: many }]);
    expect(state.media).toHaveLength(MAX_COMPOSER_MEDIA);
    expect(composerReducer(state, { type: "add_media", items: [media("extra")] })).toBe(state);
  });

  it("moves media up and down and ignores a move past either end", () => {
    const state = run([{ type: "add_media", items: [media("a"), media("b"), media("c")] }]);
    expect(composerReducer(state, { type: "move_media", assetId: "c", direction: -1 }).media.map((item) => item.id)).toEqual([
      "a",
      "c",
      "b",
    ]);
    expect(composerReducer(state, { type: "move_media", assetId: "a", direction: 1 }).media.map((item) => item.id)).toEqual([
      "b",
      "a",
      "c",
    ]);
    expect(composerReducer(state, { type: "move_media", assetId: "a", direction: -1 })).toBe(state);
    expect(composerReducer(state, { type: "move_media", assetId: "c", direction: 1 })).toBe(state);
    expect(composerReducer(state, { type: "move_media", assetId: "zz", direction: 1 })).toBe(state);
  });

  it("edits alt text and removes media", () => {
    const state = run([
      { type: "add_media", items: [media("a"), media("b")] },
      { type: "set_media_alt", assetId: "b", value: "A dog" },
      { type: "remove_media", assetId: "a" },
    ]);
    expect(state.media).toHaveLength(1);
    expect(state.media[0]).toMatchObject({ id: "b", postAltText: "A dog" });
    expect(composerReducer(state, { type: "remove_media", assetId: "a" })).toBe(state);
  });
});

describe("composerStateFromPost", () => {
  const post = {
    title: "Launch",
    content: "Shared text",
    linkUrl: "https://example.test/launch",
    variants: [
      { accountId: FB, content: null, platformOptions: { format: "post" } },
      { accountId: LI, content: "For LinkedIn", platformOptions: { articleTitle: "Launch day" } },
      { accountId: "gone", content: "x", platformOptions: {} },
    ],
    media: [
      { assetId: "b", position: 1, altText: null, variantAccountId: null },
      { assetId: "a", position: 0, altText: "A cat", variantAccountId: null },
      { assetId: "only-li", position: 0, altText: null, variantAccountId: LI },
    ].map((item) => ({
      ...item,
      id: `pm-${item.assetId}`,
      fileName: `${item.assetId}.jpg`,
      mimeType: "image/jpeg",
      kind: "image" as const,
      sizeBytes: 1,
      width: null,
      height: null,
      durationMs: null,
      previewUrl: null,
    })),
  } as unknown as Parameters<typeof composerStateFromPost>[0];

  it("loads a saved post as a clean state", () => {
    const state = composerStateFromPost(post, [FB, LI]);
    expect(isDirty(state)).toBe(false);
    expect(state).toMatchObject({ title: "Launch", content: "Shared text", linkUrl: "https://example.test/launch" });
    expect(state.accountIds).toEqual([FB, LI]);
    expect(state.variants[LI]).toEqual({ content: "For LinkedIn", options: { articleTitle: "Launch day" } });
  });

  it("orders shared media by position and leaves out accounts that cannot be selected", () => {
    const state = composerStateFromPost(post, [FB, LI]);
    expect(state.media.map((item) => item.id)).toEqual(["a", "b"]);
    expect(state.media[0]?.postAltText).toBe("A cat");
    expect(state.accountIds).not.toContain("gone");
  });
});

describe("toDraftInput", () => {
  const state = run([
    { type: "set_title", value: "Launch" },
    { type: "set_content", value: "Shared" },
    { type: "set_link_url", value: "  https://example.test  " },
    { type: "toggle_account", accountId: FB },
    { type: "toggle_account", accountId: LI },
    { type: "set_variant_content", accountId: LI, value: "For LinkedIn" },
    { type: "set_variant_option", accountId: LI, key: "articleTitle", value: "Launch day" },
    { type: "add_media", items: [media("a"), media("b")] },
    { type: "set_media_alt", assetId: "b", value: "A dog" },
    { type: "move_media", assetId: "b", direction: -1 },
  ]);

  it("sends one variant per selected account and media in order with positions", () => {
    expect(toDraftInput(state)).toEqual({
      title: "Launch",
      content: "Shared",
      linkUrl: "https://example.test",
      variants: [
        { accountId: FB, content: null, platformOptions: {} },
        { accountId: LI, content: "For LinkedIn", platformOptions: { articleTitle: "Launch day" } },
      ],
      media: [
        { assetId: "b", position: 0, altText: "A dog" },
        { assetId: "a", position: 1, altText: "" },
      ],
    });
  });

  it("builds the validation payload from the same draft", () => {
    expect(toValidationInput(state, "acme")).toMatchObject({
      workspaceSlug: "acme",
      content: "Shared",
      linkUrl: "https://example.test",
      variants: [{ accountId: FB }, { accountId: LI }],
      media: [{ assetId: "b" }, { assetId: "a" }],
    });
  });
});
