import "server-only";

import type { PlatformId } from "@/config/platforms";
import { PLATFORMS } from "@/config/platforms";
import { facebookOptionsSchema } from "@/lib/social/facebook";
import { instagramOptionsSchema } from "@/lib/social/instagram";
import { linkedinOptionsSchema } from "@/lib/social/linkedin";
import { getAdapter } from "@/lib/social/registry";
import type { PublishInput, ValidationIssue } from "@/lib/social/types";
import { youtubeOptionsSchema } from "@/lib/social/youtube";

import type { PostIssueDto, PostValidationDto, VariantValidationDto } from "./types";

/**
 * Wraps the adapters' `validatePost` into per-platform issue lists for the composer, the
 * approval step and (later) scheduling. lib/social is server-only, so this runs in Server
 * Actions and the result, plain data, goes to the browser.
 *
 * The adapters decide the platform rules. This module adds only what an adapter cannot know:
 * that no account is selected, that an account needs reconnecting, that a platform is not
 * available here, and a reminder to write alt text where the platform accepts it.
 */

/** Platforms whose adapters send alt text with an image. */
export const ALT_TEXT_PLATFORMS: readonly PlatformId[] = ["instagram", "linkedin"];

const OPTION_KEYS: Readonly<Partial<Record<PlatformId, readonly string[]>>> = {
  facebook: Object.keys(facebookOptionsSchema.shape),
  instagram: Object.keys(instagramOptionsSchema.shape),
  linkedin: Object.keys(linkedinOptionsSchema.shape),
  youtube: Object.keys(youtubeOptionsSchema.shape),
};

const MAX_OPTION_STRING = 5_000;
const MAX_OPTION_ITEMS = 100;

function cleanOptionValue(value: unknown): string | number | boolean | string[] | undefined {
  if (typeof value === "string") return value.slice(0, MAX_OPTION_STRING);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .slice(0, MAX_OPTION_ITEMS)
      .map((item) => item.slice(0, 500));
  }
  return undefined;
}

/**
 * What is stored in `post_variants.platform_options`: only the keys the platform's option
 * schema knows, with plain values. A draft may still be incomplete (a YouTube video without a
 * title), so missing or invalid values are reported by validation instead of blocking a save.
 */
export function sanitizePlatformOptions(
  platform: PlatformId,
  raw: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean | string[]> {
  const allowed = OPTION_KEYS[platform] ?? [];
  const clean: Record<string, string | number | boolean | string[]> = {};
  for (const key of allowed) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = cleanOptionValue(raw[key]);
    if (value === undefined) continue;
    // An emptied optional text field means "not set".
    if (typeof value === "string" && value.trim().length === 0) continue;
    clean[key] = value;
  }
  return clean;
}

export type ValidationMedia = {
  assetId: string;
  kind: PublishInput["media"][number]["kind"];
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  altText: string | null;
};

export type ValidationTarget = {
  accountId: string;
  platform: PlatformId;
  accountName: string;
  accountStatus: string;
  /** The text this variant will publish: its own, or the base text. */
  text: string;
  linkUrl: string | null;
  media: ValidationMedia[];
  options: Readonly<Record<string, unknown>>;
};

/** The part of an adapter this module needs; tests pass fakes. May throw for an unavailable platform. */
export type AdapterResolver = (platform: PlatformId) => { validatePost(input: PublishInput): ValidationIssue[] };

function toDto(issue: ValidationIssue): PostIssueDto {
  return {
    code: issue.code,
    field: issue.field,
    message: issue.message,
    severity: issue.severity,
    ...(issue.limit === undefined ? {} : { limit: issue.limit }),
  };
}

/**
 * The file's address is a signed Storage URL created only at publish time, so validation
 * gives the adapters a placeholder HTTPS address. Every other field is the real metadata.
 */
function toPublishInput(target: ValidationTarget): PublishInput {
  return {
    text: target.text,
    linkUrl: target.linkUrl,
    media: target.media.map((media) => ({
      kind: media.kind,
      url: `https://media.invalid/${media.assetId}`,
      mimeType: media.mimeType,
      sizeBytes: media.sizeBytes,
      width: media.width,
      height: media.height,
      durationMs: media.durationMs,
      altText: media.altText,
    })),
    options: target.options,
    idempotencyKey: "validation",
  };
}

function accountIssues(target: ValidationTarget): PostIssueDto[] {
  if (target.accountStatus === "disconnected") {
    return [
      {
        code: "account_disconnected",
        field: "accounts",
        message: `${target.accountName} is disconnected. Remove it from the post or connect it again.`,
        severity: "error",
      },
    ];
  }
  if (target.accountStatus === "needs_reauth" || target.accountStatus === "error") {
    return [
      {
        code: "account_needs_reconnecting",
        field: "accounts",
        message: `${target.accountName} needs to be reconnected before this post can be published to it.`,
        severity: "warning",
      },
    ];
  }
  return [];
}

function altTextIssues(target: ValidationTarget): PostIssueDto[] {
  if (!ALT_TEXT_PLATFORMS.includes(target.platform)) return [];
  const missing = target.media.filter(
    (media) => (media.kind === "image" || media.kind === "gif") && !media.altText?.trim(),
  ).length;
  if (missing === 0) return [];
  return [
    {
      code: "alt_text_missing",
      field: "media",
      message:
        missing === 1
          ? "One image has no alt text. Add a description for people who cannot see it."
          : `${missing} images have no alt text. Add descriptions for people who cannot see them.`,
      severity: "warning",
    },
  ];
}

export function validateTarget(target: ValidationTarget, resolve: AdapterResolver = getAdapter): VariantValidationDto {
  const issues: PostIssueDto[] = [...accountIssues(target)];

  let adapter: ReturnType<AdapterResolver> | null = null;
  try {
    adapter = resolve(target.platform);
  } catch {
    issues.push({
      code: "platform_not_available",
      field: "accounts",
      message: `Publishing to ${PLATFORMS[target.platform].displayName} is not available in this workspace yet.`,
      severity: "error",
    });
  }

  if (adapter) {
    issues.push(...adapter.validatePost(toPublishInput(target)).map(toDto));
    issues.push(...altTextIssues(target));
  }

  // Errors first, in the order the adapter reported them.
  issues.sort((a, b) => Number(a.severity === "warning") - Number(b.severity === "warning"));
  return { accountId: target.accountId, platform: target.platform, accountName: target.accountName, issues };
}

/** Validates every target and says whether anything blocks submitting or scheduling. */
export function validateTargets(
  targets: readonly ValidationTarget[],
  resolve: AdapterResolver = getAdapter,
): PostValidationDto {
  const postIssues: PostIssueDto[] = [];
  if (targets.length === 0) {
    postIssues.push({
      code: "no_accounts",
      field: "accounts",
      message: "Select at least one account to publish to.",
      severity: "error",
    });
  }
  const variants = targets.map((target) => validateTarget(target, resolve));
  const hasErrors =
    postIssues.some((issue) => issue.severity === "error") ||
    variants.some((variant) => variant.issues.some((issue) => issue.severity === "error"));
  return { postIssues, variants, hasErrors };
}

/** "Facebook, LinkedIn" — the platforms that have a blocking error, for messages. */
export function platformsWithErrors(validation: PostValidationDto): string[] {
  const names = validation.variants
    .filter((variant) => variant.issues.some((issue) => issue.severity === "error"))
    .map((variant) => PLATFORMS[variant.platform].displayName);
  return [...new Set(names)];
}
