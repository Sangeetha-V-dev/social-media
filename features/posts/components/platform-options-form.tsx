"use client";

import type { PlatformId } from "@/config/platforms";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export type PlatformOptionsFormProps = {
  platform: PlatformId;
  /** `post_variants.platform_options` of this account. */
  options: Readonly<Record<string, unknown>>;
  /** An empty value removes the key, so the platform's default applies. */
  onChange: (key: string, value: unknown) => void;
  /** Error text per option key (`title`, `tags`, …) from live validation. */
  errors?: Readonly<Record<string, string>>;
  /** True when the post has a link: LinkedIn then needs a title for it. */
  hasLink?: boolean;
};

function text(options: Readonly<Record<string, unknown>>, key: string): string {
  const value = options[key];
  return typeof value === "string" ? value : "";
}

function flag(options: Readonly<Record<string, unknown>>, key: string, fallback: boolean): boolean {
  const value = options[key];
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Options that exist on one platform only. The field names are the keys of the adapter's
 * option schema in lib/social/<platform>; the server keeps only those keys.
 */
export function PlatformOptionsForm({ platform, options, onChange, errors = {}, hasLink = false }: PlatformOptionsFormProps) {
  switch (platform) {
    case "facebook":
      return (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Format" hint="A Reel is one vertical video of 3 to 90 seconds.">
            <Select value={text(options, "format") || "post"} onChange={(event) => onChange("format", event.target.value)}>
              <option value="post">Page post</option>
              <option value="reel">Reel</option>
            </Select>
          </Field>
          <Field label="Video title" hint="Used when the post is a video." error={errors.title}>
            <Input maxLength={255} value={text(options, "title")} onChange={(event) => onChange("title", event.target.value)} />
          </Field>
        </div>
      );

    case "instagram": {
      const mediaType = text(options, "mediaType") || "feed";
      return (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Publish as" hint="Instagram has no text-only posts: attach a photo or a video.">
            <Select value={mediaType} onChange={(event) => onChange("mediaType", event.target.value)}>
              <option value="feed">Feed post</option>
              <option value="reel">Reel</option>
              <option value="story">Story</option>
            </Select>
          </Field>
          {mediaType === "reel" ? (
            <>
              <Field label="Cover image address" hint="Optional. A public HTTPS address of a JPEG." error={errors.coverUrl}>
                <Input
                  type="url"
                  inputMode="url"
                  value={text(options, "coverUrl")}
                  onChange={(event) => onChange("coverUrl", event.target.value)}
                />
              </Field>
              <Checkbox
                className="sm:col-span-2"
                label="Also show the Reel in the feed"
                checked={flag(options, "shareToFeed", false)}
                onChange={(event) => onChange("shareToFeed", event.target.checked ? true : undefined)}
              />
            </>
          ) : null}
        </div>
      );
    }

    case "linkedin":
      return (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Who can see it">
            <Select
              value={text(options, "visibility") || "PUBLIC"}
              onChange={(event) => onChange("visibility", event.target.value)}
            >
              <option value="PUBLIC">Anyone</option>
              <option value="CONNECTIONS">Connections only</option>
            </Select>
          </Field>
          <Field
            label="Link title"
            required={hasLink}
            hint="Needed for a post with a link: LinkedIn does not read the title from the page."
            error={errors.articleTitle}
          >
            <Input
              maxLength={400}
              value={text(options, "articleTitle")}
              onChange={(event) => onChange("articleTitle", event.target.value)}
            />
          </Field>
          <Field label="Link description" className="sm:col-span-2" error={errors.articleDescription}>
            <Textarea
              rows={2}
              maxLength={4000}
              value={text(options, "articleDescription")}
              onChange={(event) => onChange("articleDescription", event.target.value)}
            />
          </Field>
        </div>
      );

    case "youtube": {
      const tags = Array.isArray(options.tags)
        ? options.tags.filter((tag): tag is string => typeof tag === "string").join(", ")
        : "";
      const madeForKids = options.madeForKids === true ? "yes" : options.madeForKids === false ? "no" : "";
      return (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Video title" required className="sm:col-span-2" error={errors.title}>
            <Input maxLength={100} value={text(options, "title")} onChange={(event) => onChange("title", event.target.value)} />
          </Field>
          <Field label="Visibility">
            <Select
              value={text(options, "privacyStatus") || "public"}
              onChange={(event) => onChange("privacyStatus", event.target.value)}
            >
              <option value="public">Public</option>
              <option value="unlisted">Unlisted</option>
              <option value="private">Private</option>
            </Select>
          </Field>
          <Field label="Made for kids" hint="Leave on the channel default unless you need to state it for this video.">
            <Select
              value={madeForKids}
              onChange={(event) =>
                onChange("madeForKids", event.target.value === "" ? undefined : event.target.value === "yes")
              }
            >
              <option value="">Channel default</option>
              <option value="yes">Yes, made for kids</option>
              <option value="no">No, not made for kids</option>
            </Select>
          </Field>
          <Field label="Tags" hint="Separate tags with commas. 500 characters in total." className="sm:col-span-2" error={errors.tags}>
            <Input
              defaultValue={tags}
              onChange={(event) =>
                onChange(
                  "tags",
                  event.target.value
                    .split(",")
                    .map((tag) => tag.trim())
                    .filter(Boolean),
                )
              }
            />
          </Field>
          <Checkbox
            className="sm:col-span-2"
            label="Notify subscribers"
            checked={flag(options, "notifySubscribers", true)}
            onChange={(event) => onChange("notifySubscribers", event.target.checked)}
          />
        </div>
      );
    }

    default:
      return <p className="text-sm text-muted">This platform has no extra options.</p>;
  }
}
