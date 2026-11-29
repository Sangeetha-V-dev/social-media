import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { DataTable, type DataTableColumn, type SortState } from "./data-table";

type Post = { id: string; title: string; likes: number };

const POSTS: readonly Post[] = [
  { id: "p1", title: "Spring launch", likes: 10 },
  { id: "p2", title: "Weekly tips", likes: 5 },
];

const COLUMNS: readonly DataTableColumn<Post>[] = [
  { key: "title", header: "Title", sortable: true, cell: (post) => post.title },
  { key: "likes", header: "Likes", sortable: true, align: "end", cell: (post) => post.likes },
  { key: "id", header: "Reference", cell: (post) => post.id },
];

function Harness({ rows = POSTS }: { rows?: readonly Post[] }) {
  const [sort, setSort] = useState<SortState | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  return (
    <DataTable
      caption="Posts"
      columns={COLUMNS}
      rows={rows}
      getRowId={(post) => post.id}
      getRowLabel={(post) => post.title}
      sort={sort}
      onSortChange={setSort}
      selectedIds={selectedIds}
      onSelectedIdsChange={setSelectedIds}
      bulkActions={<button type="button">Delete selected</button>}
      empty={<p>No posts yet</p>}
    />
  );
}

const header = (name: string) => screen.getByRole("columnheader", { name });

describe("DataTable", () => {
  it("renders a named table with one row per item", () => {
    render(<Harness />);

    expect(screen.getByRole("table", { name: "Posts" })).toBeInTheDocument();
    // One header row and two body rows.
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getByText("Spring launch").closest("td")).toHaveTextContent(
      "TitleSpring launch",
    );
  });

  it("toggles aria-sort on the clicked column and resets the others", async () => {
    render(<Harness />);

    expect(header("Title")).toHaveAttribute("aria-sort", "none");
    expect(header("Likes")).toHaveAttribute("aria-sort", "none");
    expect(header("Reference")).not.toHaveAttribute("aria-sort");

    await userEvent.click(screen.getByRole("button", { name: "Title" }));
    expect(header("Title")).toHaveAttribute("aria-sort", "ascending");

    await userEvent.click(screen.getByRole("button", { name: "Title" }));
    expect(header("Title")).toHaveAttribute("aria-sort", "descending");

    await userEvent.click(screen.getByRole("button", { name: "Likes" }));
    expect(header("Likes")).toHaveAttribute("aria-sort", "ascending");
    expect(header("Title")).toHaveAttribute("aria-sort", "none");
  });

  it("selects rows, shows the bulk action bar and clears the selection", async () => {
    render(<Harness />);
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();

    const first = screen.getByRole("checkbox", { name: "Select Spring launch" });
    await userEvent.click(first);

    const bar = screen.getByRole("region", { name: "Bulk actions" });
    expect(bar).toHaveTextContent("1 selected");
    expect(within(bar).getByRole("button", { name: "Delete selected" })).toBeInTheDocument();
    expect(first).toBeChecked();
    expect(first.closest("tr")).toHaveAttribute("aria-selected", "true");

    for (const selectAll of screen.getAllByRole("checkbox", { name: "Select all rows" })) {
      expect(selectAll).toBePartiallyChecked();
    }

    await userEvent.click(within(bar).getByRole("button", { name: "Clear selection" }));
    expect(first).not.toBeChecked();
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("selects and clears every row with the header checkbox", async () => {
    render(<Harness />);
    const selectAll = within(screen.getByRole("table")).getByRole("checkbox", {
      name: "Select all rows",
    });

    await userEvent.click(selectAll);
    expect(screen.getByRole("region", { name: "Bulk actions" })).toHaveTextContent("2 selected");
    expect(screen.getByRole("checkbox", { name: "Select Weekly tips" })).toBeChecked();

    await userEvent.click(selectAll);
    expect(screen.getByRole("checkbox", { name: "Select Weekly tips" })).not.toBeChecked();
  });

  it("renders the empty content instead of a table when there are no rows", () => {
    render(<Harness rows={[]} />);

    expect(screen.getByText("No posts yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
