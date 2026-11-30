// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Measures the WCAG 2.2 contrast ratio of every text/background token pair in
 * app/globals.css, in both themes (docs/UI_UX_GUIDELINES.md section 3 requires
 * measured values: 4.5:1 for text, 3:1 for meaningful UI borders).
 */

type Oklch = { l: number; c: number; h: number };

function parseTokens(css: string, selector: string): Record<string, Oklch> {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`Selector ${selector} not found in globals.css`);
  const block = css.slice(start, css.indexOf("}", start));
  const tokens: Record<string, Oklch> = {};
  for (const match of block.matchAll(/--([\w-]+):\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/g)) {
    const [, name, l, c, h] = match;
    if (name) tokens[name] = { l: Number(l), c: Number(c), h: Number(h) };
  }
  return tokens;
}

/** OKLCH → relative luminance (via OKLab → linear sRGB, clamped to gamut). */
function luminance({ l, c, h }: Oklch): number {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_);
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_);
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

function ratio(fg: Oklch, bg: Oklch): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS: Array<[fg: string, bg: string]> = [
  ["text", "bg"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["text-muted", "bg"],
  ["text-muted", "surface"],
  ["text-muted", "surface-2"],
  ["text-subtle", "bg"],
  ["text-subtle", "surface"],
  ["text-subtle", "surface-2"],
  ["primary-fg", "primary"],
  ["primary-fg", "primary-hover"],
  ["primary-fg", "danger"], // danger button label
  ["primary", "bg"],
  ["primary", "surface"],
  ["primary", "primary-soft"],
  ["success", "success-soft"],
  ["success", "surface"],
  ["warning", "warning-soft"],
  ["warning", "surface"],
  ["danger", "danger-soft"],
  ["danger", "surface"],
  ["info", "info-soft"],
  ["info", "surface"],
];

const UI_PAIRS: Array<[fg: string, bg: string]> = [
  ["border-strong", "surface"],
  ["border-strong", "bg"],
  ["ring", "surface"],
  ["ring", "bg"],
  ["chart-1", "surface"],
  ["chart-2", "surface"],
  ["chart-3", "surface"],
  ["chart-4", "surface"],
  ["chart-5", "surface"],
  ["chart-6", "surface"],
];

const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");

describe.each([
  ["light", ":root"],
  ["dark", ".dark"],
])("%s theme contrast", (_theme, selector) => {
  const tokens = parseTokens(css, selector);
  const get = (name: string): Oklch => {
    const token = tokens[name];
    if (!token) throw new Error(`Token --${name} missing in ${selector}`);
    return token;
  };

  it.each(TEXT_PAIRS)("text %s on %s is at least 4.5:1", (fg, bg) => {
    expect(ratio(get(fg), get(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)("UI colour %s on %s is at least 3:1", (fg, bg) => {
    expect(ratio(get(fg), get(bg))).toBeGreaterThanOrEqual(3);
  });
});
