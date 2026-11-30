import Link from "next/link";

import { FilterBar } from "@/components/shared/filter-bar";
import { buttonVariants } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { routes } from "@/lib/constants/routes";

import type { MediaFacetsDto, MediaFilters } from "../types";

export type MediaFiltersFormProps = {
  workspaceSlug: string;
  filters: MediaFilters;
  facets: MediaFacetsDto;
};

const KIND_OPTIONS = [
  { value: "image", label: "Images" },
  { value: "gif", label: "GIFs" },
  { value: "video", label: "Videos" },
  { value: "document", label: "Documents" },
] as const;

/**
 * Search, type, folder and tag filters. A plain GET form: the filters live in the URL, so
 * the result is shareable and works without client-side state.
 */
export function MediaFiltersForm({ workspaceSlug, filters, facets }: MediaFiltersFormProps) {
  const mediaRoute = routes.workspace(workspaceSlug).media();
  const active = Boolean(filters.search || filters.kind || filters.folder || filters.tag);

  return (
    <form action={mediaRoute} method="get" role="search" aria-label="Search the media library">
      <FilterBar
        label="Filter media"
        actions={
          <>
            {active ? (
              <Link href={mediaRoute} className={buttonVariants({ variant: "ghost", size: "md" })}>
                Clear filters
              </Link>
            ) : null}
            <button type="submit" className={buttonVariants({ variant: "secondary", size: "md" })}>
              Apply filters
            </button>
          </>
        }
      >
        <Field label="Search by file name" className="w-full sm:w-56">
          <Input type="search" name="search" defaultValue={filters.search ?? ""} maxLength={100} />
        </Field>
        <Field label="Type" className="w-full sm:w-36">
          <Select name="kind" defaultValue={filters.kind ?? ""}>
            <option value="">All types</option>
            {KIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Folder" className="w-full sm:w-44">
          <Select name="folder" defaultValue={filters.folder ?? ""}>
            <option value="">All folders</option>
            {facets.folders.map((folder) => (
              <option key={folder} value={folder}>
                {folder === "/" ? "/ (top level)" : folder}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Tag" className="w-full sm:w-40">
          <Select name="tag" defaultValue={filters.tag ?? ""}>
            <option value="">All tags</option>
            {facets.tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </Select>
        </Field>
      </FilterBar>
    </form>
  );
}
