"use client";

import { createContext, useContext } from "react";

import type { PlatformId } from "@/config/platforms";

/**
 * What an assistant panel inside the composer may read and change: the text of the tab that
 * is open (the shared text, or one account's own version). The composer renders whatever is
 * passed as its `assistantSlot` prop inside this context, below the text tabs.
 *
 * Text handed to `insertText` / `replaceText` becomes ordinary editable text of the draft. It
 * is never saved, scheduled or published by the call itself.
 *
 * @example
 * // features/ai-studio/components/composer-assistant.tsx ("use client")
 * const composer = useComposerAssistant();
 * composer.insertText(caption);
 */
export type ComposerAssistantValue = {
  workspaceSlug: string;
  /** Null while the shared text is open; the platform of the account whose version is open otherwise. */
  platform: PlatformId | null;
  /** Name of the open tab for labels, for example "Shared text" or "Instagram". */
  label: string;
  /** The text of the open tab as it is now. */
  text: string;
  /** Appends to the text of the open tab (after a blank line when it already has text). */
  insertText: (text: string) => void;
  /** Replaces the text of the open tab. */
  replaceText: (text: string) => void;
};

export const ComposerAssistantContext = createContext<ComposerAssistantValue | null>(null);

/** For components rendered in the composer's `assistantSlot`. */
export function useComposerAssistant(): ComposerAssistantValue {
  const value = useContext(ComposerAssistantContext);
  if (!value) throw new Error("useComposerAssistant must be used inside the composer's assistantSlot.");
  return value;
}
