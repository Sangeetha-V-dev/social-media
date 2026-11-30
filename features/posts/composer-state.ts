import type { PickedMedia } from "@/features/media/types";

import type { PostDraftInput, ValidatePostInput } from "./schemas";
import type { PostDto } from "./types";

/**
 * State of the composer as a pure reducer: no React, no I/O. The component owns the effects
 * (autosave, live validation); this module owns every rule about what the draft contains.
 *
 * Model: one base text, and per selected account a variant that either follows the base text
 * (`content === null`) or has its own. Media is shared by all variants and ordered.
 */

export const BASE_TAB = "base";

export type ComposerVariant = {
  /** Null = follows the base text. */
  content: string | null;
  options: Record<string, unknown>;
};

export type ComposerMedia = PickedMedia & {
  /** Alt text for this post. Starts as the asset's own alt text. */
  postAltText: string;
};

export type ComposerState = {
  title: string;
  content: string;
  linkUrl: string;
  /** Selected accounts, in the order they were selected. */
  accountIds: string[];
  /** One entry per id in `accountIds`. */
  variants: Record<string, ComposerVariant>;
  media: ComposerMedia[];
  /** `BASE_TAB` or an account id. */
  activeTab: string;
  /** Counts edits to what is saved. `revision !== savedRevision` means unsaved changes. */
  revision: number;
  savedRevision: number;
};

export type ComposerAction =
  | { type: "set_title"; value: string }
  | { type: "set_content"; value: string }
  | { type: "set_link_url"; value: string }
  | { type: "toggle_account"; accountId: string }
  | { type: "set_variant_content"; accountId: string; value: string }
  | { type: "reset_variant_content"; accountId: string }
  | { type: "set_variant_option"; accountId: string; key: string; value: unknown }
  | { type: "add_media"; items: PickedMedia[] }
  | { type: "remove_media"; assetId: string }
  | { type: "move_media"; assetId: string; direction: -1 | 1 }
  | { type: "set_media_alt"; assetId: string; value: string }
  | { type: "set_active_tab"; tab: string }
  | { type: "mark_saved"; revision: number };

export const MAX_COMPOSER_MEDIA = 20;

export function emptyComposerState(): ComposerState {
  return {
    title: "",
    content: "",
    linkUrl: "",
    accountIds: [],
    variants: {},
    media: [],
    activeTab: BASE_TAB,
    revision: 0,
    savedRevision: 0,
  };
}

export type ComposerSeed = Pick<PostDto, "title" | "content" | "linkUrl" | "variants" | "media">;

/**
 * State for an existing post. `selectableAccountIds` are the accounts the composer can show;
 * a variant of an account that is no longer selectable is left out.
 */
export function composerStateFromPost(post: ComposerSeed, selectableAccountIds: readonly string[]): ComposerState {
  const state = emptyComposerState();
  state.title = post.title ?? "";
  state.content = post.content;
  state.linkUrl = post.linkUrl ?? "";
  for (const variant of post.variants) {
    if (!selectableAccountIds.includes(variant.accountId)) continue;
    state.accountIds.push(variant.accountId);
    state.variants[variant.accountId] = { content: variant.content, options: { ...variant.platformOptions } };
  }
  state.media = [...post.media]
    .filter((item) => item.variantAccountId === null)
    .sort((a, b) => a.position - b.position)
    .map((item) => ({
      id: item.assetId,
      fileName: item.fileName,
      mimeType: item.mimeType,
      kind: item.kind,
      sizeBytes: item.sizeBytes,
      width: item.width,
      height: item.height,
      durationMs: item.durationMs,
      altText: item.altText,
      previewUrl: item.previewUrl,
      postAltText: item.altText ?? "",
    }));
  return state;
}

function edited(state: ComposerState, changes: Partial<ComposerState>): ComposerState {
  return { ...state, ...changes, revision: state.revision + 1 };
}

export function composerReducer(state: ComposerState, action: ComposerAction): ComposerState {
  switch (action.type) {
    case "set_title":
      return action.value === state.title ? state : edited(state, { title: action.value });

    case "set_content":
      return action.value === state.content ? state : edited(state, { content: action.value });

    case "set_link_url":
      return action.value === state.linkUrl ? state : edited(state, { linkUrl: action.value });

    case "toggle_account": {
      const { accountId } = action;
      if (state.accountIds.includes(accountId)) {
        const variants = { ...state.variants };
        delete variants[accountId];
        return edited(state, {
          accountIds: state.accountIds.filter((id) => id !== accountId),
          variants,
          activeTab: state.activeTab === accountId ? BASE_TAB : state.activeTab,
        });
      }
      return edited(state, {
        accountIds: [...state.accountIds, accountId],
        variants: { ...state.variants, [accountId]: { content: null, options: {} } },
      });
    }

    case "set_variant_content": {
      const variant = state.variants[action.accountId];
      if (!variant || variant.content === action.value) return state;
      return edited(state, {
        variants: { ...state.variants, [action.accountId]: { ...variant, content: action.value } },
      });
    }

    case "reset_variant_content": {
      const variant = state.variants[action.accountId];
      if (!variant || variant.content === null) return state;
      return edited(state, {
        variants: { ...state.variants, [action.accountId]: { ...variant, content: null } },
      });
    }

    case "set_variant_option": {
      const variant = state.variants[action.accountId];
      if (!variant) return state;
      const options = { ...variant.options };
      const empty =
        action.value === undefined ||
        action.value === null ||
        action.value === "" ||
        (Array.isArray(action.value) && action.value.length === 0);
      if (empty) delete options[action.key];
      else options[action.key] = action.value;
      return edited(state, {
        variants: { ...state.variants, [action.accountId]: { ...variant, options } },
      });
    }

    case "add_media": {
      const present = new Set(state.media.map((item) => item.id));
      const additions: ComposerMedia[] = [];
      for (const item of action.items) {
        if (present.has(item.id)) continue;
        if (state.media.length + additions.length >= MAX_COMPOSER_MEDIA) break;
        present.add(item.id);
        additions.push({ ...item, postAltText: item.altText ?? "" });
      }
      return additions.length === 0 ? state : edited(state, { media: [...state.media, ...additions] });
    }

    case "remove_media":
      return state.media.some((item) => item.id === action.assetId)
        ? edited(state, { media: state.media.filter((item) => item.id !== action.assetId) })
        : state;

    case "move_media": {
      const index = state.media.findIndex((item) => item.id === action.assetId);
      const target = index + action.direction;
      const moving = state.media[index];
      const other = state.media[target];
      if (!moving || !other) return state;
      const media = [...state.media];
      media[index] = other;
      media[target] = moving;
      return edited(state, { media });
    }

    case "set_media_alt": {
      const current = state.media.find((item) => item.id === action.assetId);
      if (!current || current.postAltText === action.value) return state;
      return edited(state, {
        media: state.media.map((item) =>
          item.id === action.assetId ? { ...item, postAltText: action.value } : item,
        ),
      });
    }

    case "set_active_tab":
      if (action.tab !== BASE_TAB && !state.accountIds.includes(action.tab)) return state;
      return action.tab === state.activeTab ? state : { ...state, activeTab: action.tab };

    case "mark_saved":
      // A save that finished after newer edits must not hide those edits.
      return action.revision <= state.savedRevision ? state : { ...state, savedRevision: action.revision };
  }
}

export function isDirty(state: ComposerState): boolean {
  return state.revision !== state.savedRevision;
}

/** The text one account will publish: its own variant text, or the base text. */
export function effectiveContent(state: ComposerState, accountId: string): string {
  return state.variants[accountId]?.content ?? state.content;
}

/** True when the draft holds nothing worth saving yet. */
export function isBlank(state: ComposerState): boolean {
  return (
    state.title.trim() === "" &&
    state.content.trim() === "" &&
    state.linkUrl.trim() === "" &&
    state.accountIds.length === 0 &&
    state.media.length === 0
  );
}

/** The draft as `createPostAction` and `updatePostAction` take it. */
export function toDraftInput(state: ComposerState): PostDraftInput {
  return {
    title: state.title,
    content: state.content,
    linkUrl: state.linkUrl.trim(),
    variants: state.accountIds.map((accountId) => ({
      accountId,
      content: state.variants[accountId]?.content ?? null,
      platformOptions: state.variants[accountId]?.options ?? {},
    })),
    media: state.media.map((item, position) => ({
      assetId: item.id,
      position,
      altText: item.postAltText,
    })),
  };
}

/** The draft as `validatePostAction` takes it. */
export function toValidationInput(state: ComposerState, workspaceSlug: string): ValidatePostInput {
  const draft = toDraftInput(state);
  return {
    workspaceSlug,
    content: draft.content,
    linkUrl: draft.linkUrl,
    variants: draft.variants,
    media: draft.media,
  };
}
