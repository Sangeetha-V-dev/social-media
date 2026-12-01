"use client";

import { CircleAlert, CircleCheck, Upload } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";

import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { cn } from "@/lib/utils/cn";

import type { MediaAssetDto } from "../types";
import { uploadMediaFile, UploadFailure } from "../upload-client";
import {
  ACCEPT_ATTRIBUTE,
  ALLOWED_TYPES_LABEL,
  MAX_FILE_BYTES,
  checkUploadCandidate,
  formatBytes,
} from "../upload-rules";

type UploadItem = {
  key: string;
  name: string;
  size: number;
  state: "uploading" | "done" | "error";
  /** 0..1, or null while the amount sent is not known. */
  progress: number | null;
  error?: string;
};

export type UploadDropzoneProps = {
  workspaceSlug: string;
  /** Folder new files are placed in. Default: the root folder. */
  folder?: string;
  /** Called once per file that reached the library. */
  onUploaded?: (asset: MediaAssetDto) => void;
  /** Smaller layout for use inside a dialog. */
  compact?: boolean;
  className?: string;
};

const MAX_FILES_PER_DROP = 20;

/**
 * Drop area and file button. Files go straight from the browser to Storage; each one shows
 * its own progress and its own error, so one refused file does not hide the others.
 */
export function UploadDropzone({ workspaceSlug, folder, onUploaded, compact = false, className }: UploadDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [items, setItems] = useState<UploadItem[]>([]);
  const counter = useRef(0);

  function patch(key: string, changes: Partial<UploadItem>) {
    setItems((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  }

  async function uploadOne(file: File, key: string) {
    try {
      const asset = await uploadMediaFile(file, {
        workspaceSlug,
        folder,
        onProgress: (fraction) => patch(key, { progress: fraction }),
      });
      patch(key, { state: "done", progress: 1 });
      onUploaded?.(asset);
    } catch (error) {
      patch(key, {
        state: "error",
        error:
          error instanceof UploadFailure
            ? error.message
            : "The file could not be uploaded. Check your connection and try again.",
      });
    }
  }

  function addFiles(list: FileList | null) {
    const files = Array.from(list ?? []).slice(0, MAX_FILES_PER_DROP);
    if (files.length === 0) return;

    const accepted: Array<{ file: File; key: string }> = [];
    const next: UploadItem[] = files.map((file) => {
      counter.current += 1;
      const key = `upload-${counter.current}`;
      const check = checkUploadCandidate({ mimeType: file.type, sizeBytes: file.size });
      if (!check.ok) {
        return { key, name: file.name, size: file.size, state: "error", progress: null, error: check.message };
      }
      accepted.push({ file, key });
      return { key, name: file.name, size: file.size, state: "uploading", progress: null };
    });
    // Finished rows of an earlier batch are replaced; rows still uploading stay.
    setItems((current) => [...current.filter((item) => item.state === "uploading"), ...next]);

    // One after another: several large files in parallel would compete for the same connection.
    void (async () => {
      for (const { file, key } of accepted) await uploadOne(file, key);
    })();
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer.files);
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col items-center gap-2 rounded-card border border-dashed border-border-strong bg-surface text-center motion-safe:transition-colors motion-safe:duration-150",
          compact ? "px-4 py-4" : "px-6 py-8",
          dragging && "border-primary bg-primary-soft",
        )}
      >
        <span
          aria-hidden="true"
          className="flex size-10 items-center justify-center rounded-full bg-surface-2 text-muted"
        >
          <Upload className="size-5" />
        </span>
        <p className="text-sm font-medium text-text">Drop files here, or choose them from your device</p>
        <p id={`${inputId}-hint`} className="max-w-md text-xs text-muted">
          {ALLOWED_TYPES_LABEL}. Up to {formatBytes(MAX_FILE_BYTES)} per file.
        </p>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          aria-label="Files to upload"
          aria-describedby={`${inputId}-hint`}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => inputRef.current?.click()}>
          Choose files
        </Button>
      </div>

      {items.length > 0 ? (
        <ul aria-label="Uploads" className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.key} className="rounded-control border border-border bg-surface px-3 py-2">
              {item.state === "uploading" ? (
                <ProgressBar
                  label={`Uploading ${item.name}`}
                  value={item.progress === null ? null : Math.round(item.progress * 100)}
                  valueText={
                    item.progress === null ? formatBytes(item.size) : `${Math.round(item.progress * 100)}% of ${formatBytes(item.size)}`
                  }
                />
              ) : item.state === "done" ? (
                <p role="status" className="flex items-center gap-2 text-sm text-text">
                  <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" />
                  <span className="min-w-0 truncate">{item.name}</span>
                  <span className="shrink-0 text-xs text-muted">Uploaded</span>
                </p>
              ) : (
                <p role="alert" className="flex items-start gap-2 text-sm text-danger">
                  <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0 wrap-anywhere">
                    <span className="font-medium">{item.name}:</span> {item.error}
                  </span>
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
