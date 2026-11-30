"use client";

import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { FormError } from "@/components/forms/form-error";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { focusRing } from "@/components/ui/styles";
import { cn } from "@/lib/utils/cn";

import { listMediaPickerAction } from "../actions";
import type { MediaAssetDto, MediaKind, PickedMedia } from "../types";
import { formatBytes } from "../upload-rules";
import { MediaThumb } from "./media-thumb";
import { UploadDropzone } from "./upload-dropzone";

export type MediaPickerDialogProps = {
  open: boolean;
  onClose: () => void;
  workspaceSlug: string;
  /** Assets already attached; they are shown as added and cannot be picked twice. */
  excludeIds?: readonly string[];
  /** At most this many more files can be added. */
  maxSelection?: number;
  /** Shows the upload area inside the dialog. */
  canUpload?: boolean;
  onPick: (assets: PickedMedia[]) => void;
};

function toPicked(asset: MediaAssetDto): PickedMedia {
  return {
    id: asset.id,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    kind: asset.kind,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    durationMs: asset.durationMs,
    altText: asset.altText,
    previewUrl: asset.previewUrl,
  };
}

/** Choose files from the library (or upload new ones) to attach to a post. */
export function MediaPickerDialog({ open, onClose, ...body }: MediaPickerDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add media"
      description="Choose files from the library. They are attached in the order you pick them."
      size="lg"
    >
      {/* Mounted only while the dialog is open, so every opening starts with a fresh pick. */}
      <PickerBody onClose={onClose} {...body} />
    </Dialog>
  );
}

function PickerBody({
  onClose,
  workspaceSlug,
  excludeIds = [],
  maxSelection = 20,
  canUpload = false,
  onPick,
}: Omit<MediaPickerDialogProps, "open">) {
  const [items, setItems] = useState<MediaAssetDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<MediaKind | "">("");
  const [selected, setSelected] = useState<MediaAssetDto[]>([]);
  // Ignores the answer of a request that a newer one has replaced.
  const requestRef = useRef(0);

  const fetchPage = useCallback(
    async (mode: "replace" | "append", filters: { search: string; kind: MediaKind | "" }, cursor?: string) => {
      requestRef.current += 1;
      const request = requestRef.current;
      const result = await listMediaPickerAction({
        workspaceSlug,
        filters: { search: filters.search || undefined, kind: filters.kind || undefined },
        cursor,
      });
      if (request !== requestRef.current) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setItems((current) => (mode === "append" ? [...current, ...result.data.items] : result.data.items));
      setNextCursor(result.data.nextCursor);
    },
    [workspaceSlug],
  );

  // First page when the dialog opens. A search started meanwhile wins over this answer.
  useEffect(() => {
    let active = true;
    void listMediaPickerAction({ workspaceSlug }).then((result) => {
      if (!active || requestRef.current > 0) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setItems(result.data.items);
      setNextCursor(result.data.nextCursor);
    });
    return () => {
      active = false;
    };
  }, [workspaceSlug]);

  function load(mode: "replace" | "append", filters: { search: string; kind: MediaKind | "" }, cursor?: string) {
    setLoading(true);
    setError(null);
    void fetchPage(mode, filters, cursor);
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The picker sits inside the composer; the search must not submit anything else.
    event.stopPropagation();
    load("replace", { search, kind });
  }

  function toggle(asset: MediaAssetDto) {
    setSelected((current) => {
      if (current.some((item) => item.id === asset.id)) return current.filter((item) => item.id !== asset.id);
      if (current.length >= maxSelection) return current;
      return [...current, asset];
    });
  }

  const limitReached = selected.length >= maxSelection;

  return (
    <>
      <div className="flex flex-col gap-4">
        <form onSubmit={submitSearch} role="search" className="flex flex-wrap items-end gap-2">
          <Input
            type="search"
            aria-label="Search by file name"
            placeholder="Search by file name"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="min-w-40 flex-1"
          />
          <Select
            aria-label="Type"
            value={kind}
            onChange={(event) => {
              const next = event.target.value as MediaKind | "";
              setKind(next);
              load("replace", { search, kind: next });
            }}
            className="w-36"
          >
            <option value="">All types</option>
            <option value="image">Images</option>
            <option value="gif">GIFs</option>
            <option value="video">Videos</option>
            <option value="document">Documents</option>
          </Select>
          <Button type="submit">Search</Button>
        </form>

        {canUpload ? (
          <UploadDropzone
            compact
            workspaceSlug={workspaceSlug}
            onUploaded={(asset) => {
              setItems((current) => [asset, ...current.filter((item) => item.id !== asset.id)]);
              setSelected((current) =>
                current.length >= maxSelection || current.some((item) => item.id === asset.id)
                  ? current
                  : [...current, asset],
              );
            }}
          />
        ) : null}

        <FormError message={error} />

        {loading && items.length === 0 ? (
          <div aria-busy="true" className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            <span className="sr-only" role="status">
              Loading media
            </span>
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} className="aspect-square h-auto" />
            ))}
          </div>
        ) : items.length === 0 && !error ? (
          <p className="rounded-card border border-dashed border-border-strong px-4 py-8 text-center text-sm text-muted">
            {search || kind
              ? "No files match this search."
              : "The library is empty. Upload a file to attach it to this post."}
          </p>
        ) : (
          <ul aria-label="Library files" className="grid grid-cols-3 gap-3 sm:grid-cols-4">
            {items.map((asset) => {
              const already = excludeIds.includes(asset.id);
              const order = selected.findIndex((item) => item.id === asset.id);
              const isSelected = order >= 0;
              return (
                <li key={asset.id}>
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    disabled={already || (!isSelected && limitReached)}
                    aria-label={`${asset.fileName}, ${formatBytes(asset.sizeBytes)}${already ? ", already added" : ""}`}
                    onClick={() => toggle(asset)}
                    className={cn(
                      "relative flex w-full cursor-pointer flex-col gap-1 rounded-control border border-transparent p-1 text-left hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60 aria-pressed:border-primary aria-pressed:bg-primary-soft",
                      focusRing,
                    )}
                  >
                    <MediaThumb kind={asset.kind} previewUrl={asset.previewUrl} alt="" />
                    <span className="min-w-0 truncate text-xs text-text">{asset.fileName}</span>
                    {isSelected ? (
                      <span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg">
                        <Check aria-hidden="true" className="size-4" />
                        <span className="sr-only">Selected, position {order + 1}</span>
                      </span>
                    ) : null}
                    {already ? <span className="text-xs text-muted">Already added</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {nextCursor ? (
          <Button
            variant="secondary"
            loading={loading}
            className="self-center"
            onClick={() => load("append", { search, kind }, nextCursor)}
          >
            Load more
          </Button>
        ) : null}
      </div>
      <div className="sticky bottom-0 -mx-6 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-6 pt-4 pb-1">
        <p aria-live="polite" className="mr-auto text-sm text-muted tabular-nums">
          {selected.length} selected{limitReached ? " (the most that can be added)" : ""}
        </p>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          disabled={selected.length === 0}
          onClick={() => {
            onPick(selected.map(toPicked));
            onClose();
          }}
        >
          {selected.length > 1 ? `Add ${selected.length} files` : "Add file"}
        </Button>
      </div>
    </>
  );
}
