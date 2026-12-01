"use client";

import { Images } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { EmptyState } from "@/components/ui/empty-state";
import { focusRing } from "@/components/ui/styles";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";

import type { MediaAssetDto, MediaFilters, MediaUsageDto } from "../types";
import { formatBytes } from "../upload-rules";
import { MediaDetailsDrawer } from "./media-details-drawer";
import { MediaThumb } from "./media-thumb";
import { UploadDropzone } from "./upload-dropzone";

export type MediaLibraryProps = {
  workspaceSlug: string;
  timezone: string;
  items: MediaAssetDto[];
  filters: MediaFilters;
  /** Cursor of the page being shown, kept in the links so the drawer opens over the same page. */
  cursor?: string;
  /** The asset whose details are open (`?asset=<id>`), with its "used in" list. */
  selected: { asset: MediaAssetDto; usage: MediaUsageDto[] } | null;
  canUpload: boolean;
  /** Editors and above. Contributors change and delete only their own uploads. */
  canManageAny: boolean;
  canDeleteOwn: boolean;
};

const KIND_LABELS: Record<MediaAssetDto["kind"], string> = {
  image: "Image",
  gif: "GIF",
  video: "Video",
  document: "Document",
};

/** Upload area, grid of assets and the details drawer. The open asset lives in the URL. */
export function MediaLibrary({
  workspaceSlug,
  timezone,
  items,
  filters,
  cursor,
  selected,
  canUpload,
  canManageAny,
  canDeleteOwn,
}: MediaLibraryProps) {
  const router = useRouter();
  const workspaceRoutes = routes.workspace(workspaceSlug);
  const query = { ...filters, cursor };
  const hasFilters = Boolean(filters.search || filters.kind || filters.folder || filters.tag);

  function closeDrawer() {
    router.push(workspaceRoutes.media(query), { scroll: false });
  }

  return (
    <div className="flex flex-col gap-6">
      {canUpload ? (
        <UploadDropzone
          workspaceSlug={workspaceSlug}
          folder={filters.folder}
          onUploaded={() => router.refresh()}
        />
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon={<Images />}
          title={hasFilters ? "No files match these filters" : "No media yet"}
          description={
            hasFilters
              ? "Change or clear the filters to see more files."
              : canUpload
                ? "Upload images and videos here, then attach them to posts in the composer."
                : "Files uploaded by your team appear here."
          }
        />
      ) : (
        <ul
          aria-label="Media files"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
        >
          {items.map((asset) => (
            <li key={asset.id}>
              <Link
                href={workspaceRoutes.media({ ...query, asset: asset.id })}
                scroll={false}
                aria-label={`${asset.fileName}, ${KIND_LABELS[asset.kind]}, ${formatBytes(asset.sizeBytes)}. Open details`}
                aria-current={selected?.asset.id === asset.id ? "true" : undefined}
                className={cn(
                  "group flex flex-col gap-1.5 rounded-control p-1 hover:bg-surface-2 aria-[current=true]:bg-primary-soft",
                  focusRing,
                )}
              >
                <MediaThumb kind={asset.kind} previewUrl={asset.previewUrl} alt="" />
                <span className="min-w-0 truncate px-0.5 text-xs font-medium text-text" title={asset.fileName}>
                  {asset.fileName}
                </span>
                <span className="px-0.5 text-xs text-muted tabular-nums">
                  {KIND_LABELS[asset.kind]} · {formatBytes(asset.sizeBytes)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {selected ? (
        <MediaDetailsDrawer
          // A different asset gets a fresh form.
          key={selected.asset.id}
          workspaceSlug={workspaceSlug}
          timezone={timezone}
          asset={selected.asset}
          usage={selected.usage}
          canEdit={canManageAny || (canUpload && selected.asset.isOwn)}
          canDelete={canManageAny || (canDeleteOwn && selected.asset.isOwn)}
          onClose={closeDrawer}
          onChanged={(change) => {
            if (change === "deleted") closeDrawer();
            router.refresh();
          }}
        />
      ) : null}
    </div>
  );
}
