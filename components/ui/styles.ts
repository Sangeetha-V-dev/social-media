/** Class strings shared by several primitives. Kept as literals so Tailwind can see them. */

/** Visible focus ring required on every interactive element (UI guidelines section 12). */
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Base look of text-like form controls (input, textarea, select, combobox). */
export const controlBase =
  "w-full rounded-control border border-border-strong bg-surface px-3 text-base text-text placeholder:text-subtle disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-danger sm:text-sm";
