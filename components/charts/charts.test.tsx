import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { BarChart } from "./bar-chart";
import { DonutChart } from "./donut-chart";
import { Heatmap } from "./heatmap";
import { LineChart } from "./line-chart";
import { Sparkline } from "./sparkline";
import { StackedBarChart } from "./stacked-bar-chart";

const HINT = /Hover or focus a value/;
const tableToggle = () => screen.getByRole("button", { name: "View as table" });
const marks = () => screen.getAllByRole("img");

/** Row label and cell texts of every body row of the visible data table. */
function tableRows(): string[][] {
  const [, ...rows] = within(screen.getByRole("table")).getAllByRole("row");
  return rows.map((row) => [
    within(row).getByRole("rowheader").textContent ?? "",
    ...within(row)
      .getAllByRole("cell")
      // The cell repeats its column name for the stacked mobile layout.
      .map((cell) => cell.lastChild?.textContent ?? ""),
  ]);
}

describe("LineChart", () => {
  const props = {
    title: "Impressions over time",
    xLabel: "Day",
    yLabel: "Impressions",
    categories: ["Mon", "Tue", "Wed", "Thu"],
    series: [{ id: "impressions", label: "Impressions", values: [1200, null, 1850, 2400] }],
  };

  it("renders a visible title and both axis labels", () => {
    render(<LineChart {...props} />);
    expect(screen.getByRole("heading", { name: "Impressions over time" })).toBeInTheDocument();
    expect(screen.getByText("Day")).toBeInTheDocument();
    expect(screen.getByText("Impressions")).toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("shows the same values in a real table when toggled, and back", async () => {
    const user = userEvent.setup();
    render(<LineChart {...props} />);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();

    await user.click(tableToggle());
    expect(tableToggle()).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("table", { name: "Impressions over time" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Day",
      "Impressions",
    ]);
    expect(tableRows()).toEqual([
      ["Mon", "1,200"],
      ["Tue", "—"],
      ["Wed", "1,850"],
      ["Thu", "2,400"],
    ]);

    await user.click(tableToggle());
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(marks()).toHaveLength(3);
  });

  it("exposes the exact value on keyboard focus and moves with the arrow keys", async () => {
    const user = userEvent.setup();
    render(<LineChart {...props} />);

    await user.tab(); // the table toggle
    await user.tab(); // the chart: one tab stop
    expect(document.activeElement).toHaveAccessibleName("Mon, Impressions: 1,200");
    expect(screen.getByText("Mon, Impressions: 1,200")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Wed, Impressions: 1,850");
    expect(screen.getByText("Wed, Impressions: 1,850")).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(document.activeElement).toHaveAccessibleName("Thu, Impressions: 2,400");

    // The whole chart is a single tab stop.
    await user.tab();
    expect(document.activeElement).toBe(document.body);
  });

  it("shows the exact value on hover", async () => {
    const user = userEvent.setup();
    render(<LineChart {...props} />);
    const point = screen.getByRole("img", { name: "Thu, Impressions: 2,400" });
    await user.hover(point);
    expect(screen.getByText("Thu, Impressions: 2,400")).toBeInTheDocument();
    await user.unhover(point);
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it("draws a missing value as a gap, not as zero", () => {
    const { container } = render(<LineChart {...props} />);
    // Three points, none for Tuesday.
    expect(marks().map((mark) => mark.getAttribute("aria-label"))).toEqual([
      "Mon, Impressions: 1,200",
      "Wed, Impressions: 1,850",
      "Thu, Impressions: 2,400",
    ]);
    // The line is broken into two pieces around the gap instead of dipping to the baseline.
    const lines = container.querySelectorAll('path[fill="none"]');
    expect(lines).toHaveLength(2);
    expect(lines[0]?.getAttribute("d")).not.toContain("L");
    expect(lines[1]?.getAttribute("d")).toMatch(/^M[\d. ]+ L[\d. ]+$/);
  });

  it("shows EmptyState instead of blank axes when there is no data", () => {
    const { container } = render(
      <LineChart
        {...props}
        series={[{ id: "impressions", label: "Impressions", values: [null, null, null, null] }]}
        emptyTitle="No impressions yet"
        emptyDescription="Publish a post to see impressions here."
      />,
    );
    expect(screen.getByRole("heading", { name: "Impressions over time" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No impressions yet" })).toBeInTheDocument();
    expect(screen.getByText("Publish a post to see impressions here.")).toBeInTheDocument();
    expect(container.querySelector("svg[role='group']")).toBeNull();
    expect(screen.queryByRole("button", { name: "View as table" })).not.toBeInTheDocument();
  });

  it("draws an estimate dashed, labels it Estimate and shades its range", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <LineChart
        {...props}
        series={[
          { id: "actual", label: "Impressions", values: [1200, 1500, null, null] },
          {
            id: "forecast",
            label: "Expected impressions",
            estimate: true,
            values: [null, null, 1800, 2100],
            range: [null, null, { low: 1300, high: 2500 }, { low: 1500, high: 3000 }],
          },
        ]}
      />,
    );
    expect(screen.getByText("(Estimate)")).toBeInTheDocument();

    const lines = [...container.querySelectorAll('path[fill="none"]')];
    expect(lines).toHaveLength(2);
    expect(lines[0]).not.toHaveAttribute("stroke-dasharray");
    expect(lines[1]).toHaveAttribute("stroke-dasharray", "6 4");
    // The shaded range is a closed, translucent band.
    const band = container.querySelector("path[fill-opacity]");
    expect(band?.getAttribute("d")).toMatch(/Z$/);

    expect(
      screen.getByRole("img", {
        name: "Wed, Expected impressions (Estimate): 1,800, range 1,300 to 2,500",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Mon, Impressions: 1,200" })).toBeInTheDocument();

    await user.click(tableToggle());
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Day",
      "Impressions",
      "Expected impressions (Estimate)",
      "Expected impressions range",
    ]);
    expect(tableRows()[2]).toEqual(["Wed", "—", "1,800", "1,300 – 2,500"]);
  });
});

describe("BarChart", () => {
  const props = {
    title: "Engagement rate by platform",
    xLabel: "Platform",
    yLabel: "Engagement rate",
    valueFormat: "percent" as const,
    data: [
      { label: "Instagram", value: 0.0432 },
      { label: "LinkedIn", value: null },
      { label: "Facebook", value: 0 },
    ],
  };

  it("renders title, axis labels and one focusable mark per category", async () => {
    const user = userEvent.setup();
    render(<BarChart {...props} />);
    expect(screen.getByRole("heading", { name: "Engagement rate by platform" })).toBeInTheDocument();
    expect(screen.getByText("Platform")).toBeInTheDocument();
    expect(screen.getByText("Engagement rate")).toBeInTheDocument();

    await user.tab();
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName("Instagram: 4.32%");
    expect(screen.getByText("Instagram: 4.32%")).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("LinkedIn: no data");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Facebook: 0%");
  });

  it("draws no bar for a missing value, but does draw a real zero", () => {
    const { container } = render(<BarChart {...props} />);
    // Instagram and Facebook (a measured 0) have bars; LinkedIn has a dash instead.
    expect(container.querySelectorAll("[data-chart-bar]")).toHaveLength(2);
    const linkedIn = screen.getByRole("img", { name: "LinkedIn: no data" });
    expect(linkedIn.querySelector("[data-chart-bar]")).toBeNull();
    expect(within(linkedIn).getByText("—")).toBeInTheDocument();
  });

  it("shows the same values as a table", async () => {
    const user = userEvent.setup();
    render(<BarChart {...props} />);
    await user.click(tableToggle());
    expect(tableRows()).toEqual([
      ["Instagram", "4.32%"],
      ["LinkedIn", "—"],
      ["Facebook", "0%"],
    ]);
  });

  it("shows EmptyState when every value is missing", () => {
    render(<BarChart {...props} data={[{ label: "Instagram", value: null }]} />);
    expect(screen.getByText("No data yet")).toBeInTheDocument();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });

  it("marks an estimated bar as Estimate with a dashed outline and a shaded range", () => {
    const { container } = render(
      <BarChart
        {...props}
        valueFormat="number"
        data={[
          { label: "Last post", value: 900 },
          { label: "Next post", value: 1200, estimate: true, range: { low: 700, high: 2000 } },
        ]}
      />,
    );
    expect(screen.getByText("(Estimate)")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Next post (Estimate): 1,200, range 700 to 2,000" }),
    ).toBeInTheDocument();
    const bars = container.querySelectorAll("[data-chart-bar]");
    expect(bars[0]).not.toHaveAttribute("stroke-dasharray");
    expect(bars[1]).toHaveAttribute("stroke-dasharray");
    expect(container.querySelectorAll("[data-chart-range]")).toHaveLength(1);
  });
});

describe("StackedBarChart", () => {
  const props = {
    title: "Engagement split",
    xLabel: "Week",
    yLabel: "Interactions",
    categories: ["Week 1", "Week 2", "Week 3"],
    series: [
      { id: "likes", label: "Likes", values: [120, 90, null] },
      { id: "comments", label: "Comments", values: [30, null, null] },
      { id: "shares", label: "Shares", values: [10, 5, null] },
    ],
  };

  it("renders title, axis labels and a legend with every series", () => {
    render(<StackedBarChart {...props} />);
    expect(screen.getByRole("heading", { name: "Engagement split" })).toBeInTheDocument();
    expect(screen.getByText("Week")).toBeInTheDocument();
    expect(screen.getByText("Interactions")).toBeInTheDocument();
    for (const name of ["Likes", "Comments", "Shares"]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  });

  it("draws only reported segments and exposes exact values on focus", async () => {
    const user = userEvent.setup();
    const { container } = render(<StackedBarChart {...props} />);
    // 3 + 2 + 0 segments: missing values get no segment.
    expect(container.querySelectorAll("[data-chart-segment]")).toHaveLength(5);

    await user.tab();
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName("Week 1, Likes: 120");
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Week 2, Likes: 90");
    expect(screen.getByText("Week 2, Likes: 90")).toBeInTheDocument();
  });

  it("shows the same values and totals as a table, with missing values as a dash", async () => {
    const user = userEvent.setup();
    render(<StackedBarChart {...props} />);
    await user.click(tableToggle());
    expect(screen.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Week",
      "Likes",
      "Comments",
      "Shares",
      "Total",
    ]);
    expect(tableRows()).toEqual([
      ["Week 1", "120", "30", "10", "160"],
      ["Week 2", "90", "—", "5", "95"],
      ["Week 3", "—", "—", "—", "—"],
    ]);
  });

  it("shows EmptyState without data", () => {
    render(<StackedBarChart {...props} categories={[]} />);
    expect(screen.getByText("No data yet")).toBeInTheDocument();
  });
});

describe("DonutChart", () => {
  const props = {
    title: "Impressions by platform",
    categoryLabel: "Platform",
    valueLabel: "Impressions",
    data: [
      { label: "Instagram", value: 6000 },
      { label: "LinkedIn", value: 2000 },
      { label: "Threads", value: null },
    ],
  };

  it("renders the title, a labelled legend with exact values and shares", () => {
    render(<DonutChart {...props} />);
    expect(screen.getByRole("heading", { name: "Impressions by platform" })).toBeInTheDocument();
    const items = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Instagram6,00075%", "LinkedIn2,00025%", "Threads——"]);
  });

  it("leaves a missing value out of the ring instead of drawing a zero slice", async () => {
    const user = userEvent.setup();
    render(<DonutChart {...props} />);
    expect(marks()).toHaveLength(2);

    await user.tab();
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName("Instagram: 6,000 (75% of impressions)");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("LinkedIn: 2,000 (25% of impressions)");
    expect(screen.getByText("LinkedIn: 2,000 (25% of impressions)")).toBeInTheDocument();
  });

  it("shows the same values as a table", async () => {
    const user = userEvent.setup();
    render(<DonutChart {...props} />);
    await user.click(tableToggle());
    expect(tableRows()).toEqual([
      ["Instagram", "6,000", "75%"],
      ["LinkedIn", "2,000", "25%"],
      ["Threads", "—", "—"],
    ]);
  });

  it("shows EmptyState when nothing was reported", () => {
    render(<DonutChart {...props} data={[{ label: "Instagram", value: null }]} />);
    expect(screen.getByText("No data yet")).toBeInTheDocument();
  });
});

describe("Heatmap", () => {
  const rows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const columns = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
  const values: Array<Array<number | null>> = rows.map(() => columns.map(() => null));
  const counts = rows.map(() => columns.map(() => 0));
  const set = (row: number, column: number, value: number, count: number) => {
    const valueRow = values[row];
    const countRow = counts[row];
    if (valueRow && countRow) {
      valueRow[column] = value;
      countRow[column] = count;
    }
  };
  set(0, 0, 0.021, 4);
  set(0, 1, 0.034, 6);
  set(1, 19, 0.0612, 12);
  const props = {
    title: "Best time to post",
    xLabel: "Hour of day",
    yLabel: "Weekday",
    valueLabel: "Engagement rate",
    valueFormat: "percent" as const,
    rows,
    columns,
    values,
    counts,
    estimate: true,
  };

  it("renders a 7 × 24 grid with title, axis labels and an Estimate label", () => {
    const { container } = render(<Heatmap {...props} />);
    expect(screen.getByRole("heading", { name: "Best time to post" })).toBeInTheDocument();
    expect(screen.getByText("Hour of day")).toBeInTheDocument();
    expect(screen.getByText("Weekday")).toBeInTheDocument();
    expect(screen.getByText("(Estimate)")).toBeInTheDocument();
    expect(screen.getByText("No data")).toBeInTheDocument();
    expect(marks()).toHaveLength(168);
    // Estimated cells are outlined with a dashed stroke.
    expect(container.querySelector('[data-chart-cell="value"]')).toHaveAttribute("stroke-dasharray");
  });

  it("draws cells without data in their own style, not as the lowest value", () => {
    const { container } = render(<Heatmap {...props} />);
    expect(container.querySelectorAll('[data-chart-cell="value"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-chart-cell="no-data"]')).toHaveLength(165);
    expect(screen.getByRole("img", { name: "Sat 22: no data (0 posts)" })).toBeInTheDocument();
  });

  it("moves in two dimensions with the arrow keys and shows the exact value", async () => {
    const user = userEvent.setup();
    render(<Heatmap {...props} />);
    await user.tab();
    await user.tab();
    expect(document.activeElement).toHaveAccessibleName("Mon 00: 2.1% (Estimate) (4 posts)");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Mon 01: 3.4% (Estimate) (6 posts)");
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAccessibleName("Tue 01: no data (0 posts)");
    await user.keyboard("{End}");
    expect(document.activeElement).toHaveAccessibleName("Tue 23: no data (0 posts)");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toHaveAccessibleName("Tue 23: no data (0 posts)");
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(document.activeElement).toHaveAccessibleName("Tue 19: 6.12% (Estimate) (12 posts)");
    expect(screen.getByText("Tue 19: 6.12% (Estimate) (12 posts)")).toBeInTheDocument();
  });

  it("shows the same grid as a table", async () => {
    const user = userEvent.setup();
    render(<Heatmap {...props} />);
    await user.click(tableToggle());
    expect(screen.getAllByRole("columnheader")).toHaveLength(25);
    const body = tableRows();
    expect(body).toHaveLength(7);
    expect(body[0]?.slice(0, 4)).toEqual(["Mon", "2.1%", "3.4%", "—"]);
    expect(body[1]?.[20]).toBe("6.12%");
    expect(body[6]?.every((cell, index) => index === 0 || cell === "—")).toBe(true);
  });

  it("shows EmptyState when no cell has data", () => {
    render(<Heatmap {...props} values={rows.map(() => columns.map(() => null))} />);
    expect(screen.getByText("No data yet")).toBeInTheDocument();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });
});

describe("Sparkline", () => {
  it("is one labelled image with the latest exact value and a hidden data table", () => {
    render(
      <Sparkline
        label="Impressions, last 4 days"
        values={[100, null, 300, 250]}
        categories={["Mon", "Tue", "Wed", "Thu"]}
      />,
    );
    expect(
      screen.getByRole("img", {
        name: "Impressions, last 4 days. Latest: 250. Lowest 100, highest 300.",
      }),
    ).toBeInTheDocument();
    const cells = within(screen.getByRole("table", { name: "Impressions, last 4 days" }))
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells).toEqual(["100", "—", "300", "250"]);
  });

  it("breaks the line at a missing value instead of drawing zero", () => {
    const { container } = render(<Sparkline label="Trend" values={[100, null, 300, 250]} />);
    // One isolated point (100), one line for 300 to 250, and the marker on the latest value.
    expect(container.querySelectorAll("path")).toHaveLength(1);
    expect(container.querySelectorAll("circle")).toHaveLength(2);
  });

  it("draws the estimated part dashed and says Estimate", () => {
    const { container } = render(
      <Sparkline label="Followers" values={[10, 12, 15, 18]} estimateFromIndex={2} />,
    );
    expect(container.querySelectorAll("path[data-chart-estimate]")).toHaveLength(1);
    expect(container.querySelector("path[data-chart-estimate]")).toHaveAttribute("stroke-dasharray");
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Latest: 18 (Estimate)");
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
      "10",
      "12",
      "15 (Estimate)",
      "18 (Estimate)",
    ]);
  });

  it("renders a dash, not an empty box, without data", () => {
    render(<Sparkline label="Reach" values={[null, null]} />);
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("Reach: no data")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
