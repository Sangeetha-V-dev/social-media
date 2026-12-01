"use client";

import { ArrowDown, ArrowUp, ImagePlus, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { MediaPickerDialog } from "@/features/media/components/media-picker-dialog";
import { MediaThumb } from "@/features/media/components/media-thumb";
import type { PickedMedia } from "@/features/media/types";

import { MAX_COMPOSER_MEDIA, type ComposerMedia } from "../composer-state";

export type ComposerMediaProps = {
  workspaceSlug: string;
  media: readonly ComposerMedia[];
  /** Names of the selected platforms that publish alt text ("Instagram, LinkedIn"), or "" for none. */
  altTextPlatforms: string;
  canUpload: boolean;
  onAdd: (items: PickedMedia[]) => void;
  onRemove: (assetId: string) => void;
  onMove: (assetId: string, direction: -1 | 1) => void;
  onAltChange: (assetId: string, value: string) => void;
};

/** Files attached to the post: order (buttons, no drag needed), alt text and removal. */
export function ComposerMediaList({
  workspaceSlug,
  media,
  altTextPlatforms,
  canUpload,
  onAdd,
  onRemove,
  onMove,
  onAltChange,
}: ComposerMediaProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const remaining = MAX_COMPOSER_MEDIA - media.length;

  return (
    <section aria-labelledby="composer-media-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="composer-media-heading" className="text-sm font-medium text-text">
          Media
        </h2>
        <Button size="sm" disabled={remaining <= 0} onClick={() => setPickerOpen(true)}>
          <ImagePlus aria-hidden="true" className="size-4" />
          Add media
        </Button>
      </div>

      {media.length === 0 ? (
        <p className="rounded-card border border-dashed border-border-strong px-4 py-5 text-center text-sm text-muted">
          No media attached. Add images or a video from the library.
        </p>
      ) : (
        <ol aria-label="Attached media, in publishing order" className="flex flex-col gap-2">
          {media.map((item, index) => {
            const isImage = item.kind === "image" || item.kind === "gif";
            return (
              <li key={item.id} className="flex items-start gap-3 rounded-control border border-border bg-surface p-2">
                <div className="w-16 shrink-0">
                  <MediaThumb kind={item.kind} previewUrl={item.previewUrl} alt="" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <p className="truncate text-sm font-medium text-text" title={item.fileName}>
                    {index + 1}. {item.fileName}
                  </p>
                  {isImage && altTextPlatforms ? (
                    <Field
                      label="Alt text"
                      hint={`Describe the image for people who cannot see it. Published with the post on ${altTextPlatforms}.`}
                    >
                      <Input
                        value={item.postAltText}
                        maxLength={1000}
                        onChange={(event) => onAltChange(item.id, event.target.value)}
                      />
                    </Field>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <IconButton
                    size="sm"
                    aria-label={`Move ${item.fileName} earlier`}
                    disabled={index === 0}
                    onClick={() => onMove(item.id, -1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    size="sm"
                    aria-label={`Move ${item.fileName} later`}
                    disabled={index === media.length - 1}
                    onClick={() => onMove(item.id, 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </IconButton>
                  <IconButton size="sm" aria-label={`Remove ${item.fileName} from the post`} onClick={() => onRemove(item.id)}>
                    <Trash2 aria-hidden="true" />
                  </IconButton>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      <MediaPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        workspaceSlug={workspaceSlug}
        excludeIds={media.map((item) => item.id)}
        maxSelection={Math.max(remaining, 0)}
        canUpload={canUpload}
        onPick={onAdd}
      />
    </section>
  );
}
