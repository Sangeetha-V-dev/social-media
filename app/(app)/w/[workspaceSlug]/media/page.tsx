import type { Metadata } from "next";

import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/ui/pagination";
import { ProgressBar } from "@/components/ui/progress-bar";
import { MediaFiltersForm } from "@/features/media/components/media-filters";
import { MediaLibrary } from "@/features/media/components/media-library";
import {
  getMediaAsset,
  getMediaFacets,
  getMediaUsage,
  getStorageUsage,
  listMediaAssets,
} from "@/features/media/queries";
import { mediaFiltersSchema, mediaPageSchema } from "@/features/media/schemas";
import { formatBytes } from "@/features/media/upload-rules";
import { routes } from "@/lib/constants/routes";
import { can } from "@/lib/dal/permissions";
import { requireWorkspacePermission } from "@/lib/dal/workspace";
import { uuidSchema } from "@/lib/validations/common";

export const metadata: Metadata = { title: "Media" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The media library. Every member can browse it; upload, edit and delete controls are shown
 * only to roles that may use them, and each Server Action checks the role again.
 */
export default async function MediaPage({ params, searchParams }: PageProps<"/w/[workspaceSlug]/media">) {
  const { workspaceSlug } = await params;
  // Not-found for non-members and for roles without the section's permission.
  const ctx = await requireWorkspacePermission(workspaceSlug, "workspace.read");
  const query = await searchParams;

  const filters = mediaFiltersSchema.parse({
    search: first(query.search) || undefined,
    kind: first(query.kind) || undefined,
    folder: first(query.folder) || undefined,
    tag: first(query.tag) || undefined,
  });
  const page = mediaPageSchema.parse({ cursor: first(query.cursor), limit: 24 });
  const selectedId = uuidSchema.safeParse(first(query.asset));

  const [assets, facets, storage, selectedAsset, selectedUsage] = await Promise.all([
    listMediaAssets(workspaceSlug, filters, page),
    getMediaFacets(workspaceSlug),
    getStorageUsage(workspaceSlug),
    selectedId.success ? getMediaAsset(workspaceSlug, selectedId.data) : null,
    selectedId.success ? getMediaUsage(workspaceSlug, selectedId.data) : [],
  ]);

  const workspaceRoutes = routes.workspace(ctx.workspace.slug);
  const canUpload = can(ctx.role, "media.upload");
  const storageFull = storage !== null && storage.limitBytes !== null && storage.usedBytes >= storage.limitBytes;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Media"
        description={
          canUpload
            ? "Upload images and videos once and reuse them in posts."
            : "The images and videos your team uses in posts."
        }
        className="pb-0"
      />

      {storage && storage.limitBytes !== null ? (
        <div className="flex max-w-md flex-col gap-2">
          <ProgressBar
            label={`Storage on the ${storage.planName} plan`}
            value={storage.usedBytes}
            max={storage.limitBytes}
            valueText={`${formatBytes(storage.usedBytes)} of ${formatBytes(storage.limitBytes)}`}
            variant={storageFull ? "danger" : storage.usedBytes / storage.limitBytes > 0.85 ? "warning" : "primary"}
          />
          {storageFull ? (
            <p role="status" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
              This workspace has used all the storage of the {storage.planName} plan. Delete files or
              upgrade the plan to upload more.
            </p>
          ) : null}
        </div>
      ) : null}

      <MediaFiltersForm workspaceSlug={ctx.workspace.slug} filters={filters} facets={facets} />

      <MediaLibrary
        workspaceSlug={ctx.workspace.slug}
        timezone={ctx.workspace.timezone}
        items={assets.items}
        filters={filters}
        cursor={page.cursor}
        selected={selectedAsset ? { asset: selectedAsset, usage: selectedUsage } : null}
        canUpload={canUpload}
        canManageAny={can(ctx.role, "media.delete_any")}
        canDeleteOwn={can(ctx.role, "media.delete_own")}
      />

      {assets.nextCursor || page.cursor ? (
        <Pagination
          label="Media pages"
          summary={`Showing ${assets.items.length} ${assets.items.length === 1 ? "file" : "files"}`}
          previousHref={page.cursor ? workspaceRoutes.media({ ...filters }) : undefined}
          nextHref={assets.nextCursor ? workspaceRoutes.media({ ...filters, cursor: assets.nextCursor }) : undefined}
        />
      ) : null}
    </div>
  );
}
