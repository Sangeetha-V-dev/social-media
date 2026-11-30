import { createElement, type ReactNode } from "react";

/**
 * Safe linkifier for untrusted text (comments, messages, profile names).
 *
 * - The text is never turned into HTML: the result is React nodes, so React escapes everything.
 * - Only absolute `http:` and `https:` URLs become links. `javascript:`, `data:`, `mailto:` and
 *   every other scheme stay plain text.
 * - A URL with a user name or password (`https://bank.com@evil.test`) is not linked: it is a
 *   common way to disguise where a link goes.
 * - Every link gets `rel="noopener noreferrer nofollow"` and opens in a new tab.
 */

export const LINK_REL = "noopener noreferrer nofollow";

export type TextSegment = { type: "text"; value: string } | { type: "link"; value: string; href: string };

/** A scheme and at least one character. The lookbehind stops matches inside another word (`xhttp://`). */
const URL_PATTERN = /(?<![A-Za-z0-9+.-])https?:\/\/[^\s<>"'`]+/gi;

const TRAILING_PUNCTUATION = /[.,!?;:'"*_~]$/;

const BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

function count(text: string, char: string): number {
  let total = 0;
  for (const current of text) if (current === char) total += 1;
  return total;
}

/** Removes sentence punctuation and unbalanced closing brackets from the end of a matched URL. */
export function trimUrlCandidate(candidate: string): string {
  let url = candidate;
  for (;;) {
    if (TRAILING_PUNCTUATION.test(url)) {
      url = url.slice(0, -1);
      continue;
    }
    const last = url.at(-1);
    const opener = last === undefined ? undefined : BRACKETS[last];
    // "(see https://example.com/a)" — the bracket belongs to the sentence, not the URL.
    if (last !== undefined && opener !== undefined && count(url, last) > count(url, opener)) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}

/** The normalised href when `candidate` is a plain http(s) URL, otherwise null. */
export function toSafeHref(candidate: string): string | null {
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  if (url.hostname === "") return null;
  return url.href;
}

/**
 * Address for an image the browser loads by itself (avatars): `https:` only, so a platform
 * value can never cause a plain-http request from a member's browser.
 */
export function toSafeImageSrc(candidate: string | null | undefined): string | null {
  if (!candidate) return null;
  const href = toSafeHref(candidate);
  return href !== null && href.startsWith("https://") ? href : null;
}

/** Splits text into plain parts and safe links. Joining every `value` gives the input back. */
export function splitLinks(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;

  const pushText = (value: string) => {
    if (value === "") return;
    const previous = segments.at(-1);
    if (previous?.type === "text") previous.value += value;
    else segments.push({ type: "text", value });
  };

  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index;
    const candidate = trimUrlCandidate(match[0]);
    const href = toSafeHref(candidate);
    if (href === null) continue;
    pushText(text.slice(cursor, start));
    segments.push({ type: "link", value: candidate, href });
    cursor = start + candidate.length;
  }
  pushText(text.slice(cursor));
  return segments;
}

export type LinkifyOptions = {
  /** Classes for each `<a>`. */
  linkClassName?: string;
};

/**
 * Untrusted text as React nodes: plain strings and `<a>` elements for http(s) URLs.
 * Put the result inside an element with `whitespace-pre-wrap` to keep line breaks.
 */
export function linkify(text: string, options: LinkifyOptions = {}): ReactNode[] {
  return splitLinks(text).map((segment, index) =>
    segment.type === "text"
      ? segment.value
      : createElement(
          "a",
          {
            key: `link-${index}`,
            href: segment.href,
            target: "_blank",
            rel: LINK_REL,
            className: options.linkClassName,
          },
          segment.value,
        ),
  );
}
