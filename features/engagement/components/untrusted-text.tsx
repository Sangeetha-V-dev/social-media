import { cn } from "@/lib/utils/cn";

import { linkify } from "../linkify";

export type UntrustedTextProps = {
  /** Text written by someone outside the workspace: a comment, a message, a caption. */
  text: string;
  className?: string;
};

/**
 * Renders untrusted text as text. Line breaks are kept; http(s) URLs become links through
 * the safe linkifier; nothing is ever interpreted as HTML.
 */
export function UntrustedText({ text, className }: UntrustedTextProps) {
  return (
    <p className={cn("wrap-anywhere whitespace-pre-wrap", className)}>
      {linkify(text, {
        linkClassName:
          "text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      })}
    </p>
  );
}
