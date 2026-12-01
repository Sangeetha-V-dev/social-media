import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  addDays,
  addMonths,
  DateTimePicker,
  isValidDateString,
  monthGrid,
  startOfWeek,
  type DateTimePickerProps,
  type DateTimeValue,
} from "./date-time-picker";

type HarnessProps = Partial<Omit<DateTimePickerProps, "value" | "onChange">> & {
  initial?: DateTimeValue;
  onChange?: (value: DateTimeValue) => void;
};

/** Keeps `value` in state like a real parent. Today is Monday, 9 March 2026. */
function Harness({
  initial = { date: "2026-03-18", time: "09:30" },
  onChange,
  ...props
}: HarnessProps) {
  const [value, setValue] = useState(initial);
  return (
    <DateTimePicker
      timeZone="Asia/Kolkata"
      today="2026-03-09"
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

const day = (name: string) => screen.getByRole("gridcell", { name });
const heading = () => screen.getByRole("heading");
const tabbableCells = () =>
  screen.getAllByRole("gridcell").filter((cell) => cell.getAttribute("tabindex") === "0");

describe("date helpers", () => {
  it("validates date strings", () => {
    expect(isValidDateString("2026-03-09")).toBe(true);
    expect(isValidDateString("2024-02-29")).toBe(true);
    expect(isValidDateString("2026-02-29")).toBe(false);
    expect(isValidDateString("2026-13-01")).toBe(false);
    expect(isValidDateString("2026-3-9")).toBe(false);
    expect(isValidDateString("")).toBe(false);
    expect(isValidDateString("2026-03-09T10:00")).toBe(false);
  });

  it("adds days across month, leap day and year boundaries", () => {
    expect(addDays("2026-03-09", 1)).toBe("2026-03-10");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-01-01", -7)).toBe("2025-12-25");
  });

  it("adds months and clamps the day", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-05-31", 1)).toBe("2026-06-30");
    expect(addMonths("2026-03-15", 1)).toBe("2026-04-15");
  });

  it("adds months across year boundaries", () => {
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2024-02-29", 12)).toBe("2025-02-28");
    expect(addMonths("2026-03-09", -12)).toBe("2025-03-09");
    expect(addMonths("2026-03-09", 25)).toBe("2028-04-09");
  });

  it("finds the start of the week", () => {
    // 11 March 2026 is a Wednesday.
    expect(startOfWeek("2026-03-11")).toBe("2026-03-09");
    expect(startOfWeek("2026-03-11", 0)).toBe("2026-03-08");
    expect(startOfWeek("2026-03-09")).toBe("2026-03-09");
    // 1 March 2026 is a Sunday.
    expect(startOfWeek("2026-03-01")).toBe("2026-02-23");
    expect(startOfWeek("2026-03-01", 0)).toBe("2026-03-01");
    expect(startOfWeek("2026-01-01")).toBe("2025-12-29");
  });

  it("builds the grid of a month that starts on a Sunday", () => {
    const monday = monthGrid("2026-03-15");
    expect(monday).toHaveLength(6);
    expect(monday.every((week) => week.length === 7)).toBe(true);
    expect(monday[0]).toEqual([
      "2026-02-23",
      "2026-02-24",
      "2026-02-25",
      "2026-02-26",
      "2026-02-27",
      "2026-02-28",
      "2026-03-01",
    ]);
    expect(monday.at(-1)?.at(-1)).toBe("2026-04-05");

    const sunday = monthGrid("2026-03-15", 0);
    expect(sunday).toHaveLength(5);
    expect(sunday[0]?.[0]).toBe("2026-03-01");
    expect(sunday.at(-1)?.at(-1)).toBe("2026-04-04");
  });

  it("builds the grid of a month that starts on a Monday", () => {
    const grid = monthGrid("2026-06-30");
    expect(grid).toHaveLength(5);
    expect(grid[0]?.[0]).toBe("2026-06-01");
    expect(grid.at(-1)?.at(-1)).toBe("2026-07-05");
  });

  it("builds the grid of a leap February", () => {
    const grid = monthGrid("2024-02-10");
    expect(grid).toHaveLength(5);
    expect(grid[0]?.[0]).toBe("2024-01-29");
    expect(grid.flat()).toContain("2024-02-29");
    expect(grid.at(-1)?.at(-1)).toBe("2024-03-03");
  });

  it("keeps at least five rows for a four-week February", () => {
    // February 2021 starts on a Monday and has 28 days.
    const grid = monthGrid("2021-02-01");
    expect(grid).toHaveLength(5);
    expect(grid[0]?.[0]).toBe("2021-02-01");
    expect(grid.at(-1)).toEqual([
      "2021-03-01",
      "2021-03-02",
      "2021-03-03",
      "2021-03-04",
      "2021-03-05",
      "2021-03-06",
      "2021-03-07",
    ]);
  });

  it("builds the grid across a year boundary", () => {
    const grid = monthGrid("2027-01-01");
    expect(grid[0]?.[0]).toBe("2026-12-28");
    expect(grid.at(-1)?.at(-1)).toBe("2027-01-31");
  });
});

describe("DateTimePicker", () => {
  it("renders a labelled group, the month grid and the weekday headers", () => {
    render(<Harness />);

    expect(screen.getByRole("group", { name: "Date and time" })).toBeInTheDocument();
    expect(heading()).toHaveTextContent("March 2026");
    expect(heading()).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("grid", { name: "March 2026" })).toBeInTheDocument();

    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(7);
    expect(headers[0]).toHaveTextContent("Monday");
    expect(headers[6]).toHaveTextContent("Sunday");
    expect(screen.getAllByRole("gridcell")).toHaveLength(42);
  });

  it("uses a custom group label", () => {
    render(<Harness label="Publish at" />);

    expect(screen.getByRole("group", { name: "Publish at" })).toBeInTheDocument();
  });

  it("always shows the timezone, also when disabled or in error", () => {
    const { rerender } = render(<Harness timeZoneHint="UTC+05:30" />);
    expect(screen.getByText("Asia/Kolkata")).toBeVisible();
    expect(screen.getByText("UTC+05:30")).toBeVisible();

    rerender(<Harness disabled />);
    expect(screen.getByText("Asia/Kolkata")).toBeVisible();

    rerender(<Harness error="Pick a time in the future." />);
    expect(screen.getByText("Asia/Kolkata")).toBeVisible();

    rerender(<Harness initial={{ date: "", time: "" }} />);
    expect(screen.getByText("Asia/Kolkata")).toBeVisible();
  });

  it("marks the selected day and today", () => {
    render(<Harness />);

    expect(day("Wednesday, 18 March 2026")).toHaveAttribute("aria-selected", "true");
    expect(day("Thursday, 19 March 2026")).toHaveAttribute("aria-selected", "false");
    expect(day("Monday, 9 March 2026")).toHaveAttribute("aria-current", "date");
    expect(day("Wednesday, 18 March 2026")).not.toHaveAttribute("aria-current");
    expect(
      screen.getAllByRole("gridcell").filter((cell) => cell.hasAttribute("aria-current")),
    ).toHaveLength(1);
  });

  it("has exactly one tabbable day: selected, else today, else the first enabled day", async () => {
    const { unmount } = render(<Harness />);
    expect(tabbableCells()).toEqual([day("Wednesday, 18 March 2026")]);
    unmount();

    render(<Harness initial={{ date: "", time: "" }} />);
    expect(heading()).toHaveTextContent("March 2026");
    expect(tabbableCells()).toEqual([day("Monday, 9 March 2026")]);

    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    // 1 April is also shown at the end of March, but the tabbable day is tracked per shown month.
    expect(tabbableCells()).toEqual([day("Wednesday, 1 April 2026")]);
  });

  it("starts the roving tabindex on the first enabled day when earlier days are disabled", async () => {
    render(<Harness initial={{ date: "", time: "" }} minDate="2026-04-10" />);

    await userEvent.click(screen.getByRole("button", { name: "Next month" }));

    expect(tabbableCells()).toEqual([day("Friday, 10 April 2026")]);
  });

  it("moves by day and week with the arrow keys", async () => {
    render(<Harness />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(day("Thursday, 19 March 2026")).toHaveFocus();
    expect(tabbableCells()).toEqual([day("Thursday, 19 March 2026")]);

    await userEvent.keyboard("{ArrowLeft}");
    expect(day("Wednesday, 18 March 2026")).toHaveFocus();

    await userEvent.keyboard("{ArrowDown}");
    expect(day("Wednesday, 25 March 2026")).toHaveFocus();

    await userEvent.keyboard("{ArrowUp}");
    expect(day("Wednesday, 18 March 2026")).toHaveFocus();
  });

  it("moves to the start and end of the week with Home and End", async () => {
    render(<Harness />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{Home}");
    expect(day("Monday, 16 March 2026")).toHaveFocus();

    await userEvent.keyboard("{End}");
    expect(day("Sunday, 22 March 2026")).toHaveFocus();
  });

  it("moves by month with PageUp / PageDown and by year with Shift", async () => {
    render(<Harness />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{PageDown}");
    expect(heading()).toHaveTextContent("April 2026");
    expect(day("Saturday, 18 April 2026")).toHaveFocus();

    await userEvent.keyboard("{PageUp}{PageUp}");
    expect(heading()).toHaveTextContent("February 2026");
    expect(day("Wednesday, 18 February 2026")).toHaveFocus();

    await userEvent.keyboard("{Shift>}{PageDown}{/Shift}");
    expect(heading()).toHaveTextContent("February 2027");
    expect(day("Thursday, 18 February 2027")).toHaveFocus();

    await userEvent.keyboard("{Shift>}{PageUp}{PageUp}{/Shift}");
    expect(heading()).toHaveTextContent("February 2025");
    expect(day("Tuesday, 18 February 2025")).toHaveFocus();
  });

  it("clamps the day when PageDown lands in a shorter month", async () => {
    render(<Harness initial={{ date: "2026-01-31", time: "" }} />);
    day("Saturday, 31 January 2026").focus();

    await userEvent.keyboard("{PageDown}");

    expect(heading()).toHaveTextContent("February 2026");
    expect(day("Saturday, 28 February 2026")).toHaveFocus();
  });

  it("changes the month and keeps focus when an arrow key crosses a month boundary", async () => {
    render(<Harness initial={{ date: "2026-03-31", time: "" }} />);
    day("Tuesday, 31 March 2026").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(heading()).toHaveTextContent("April 2026");
    expect(day("Wednesday, 1 April 2026")).toHaveFocus();
    expect(tabbableCells()).toEqual([day("Wednesday, 1 April 2026")]);

    await userEvent.keyboard("{ArrowLeft}");
    expect(heading()).toHaveTextContent("March 2026");
    expect(day("Tuesday, 31 March 2026")).toHaveFocus();
  });

  it("crosses year boundaries", async () => {
    render(<Harness initial={{ date: "2026-12-31", time: "" }} />);
    day("Thursday, 31 December 2026").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(heading()).toHaveTextContent("January 2027");
    expect(day("Friday, 1 January 2027")).toHaveFocus();

    await userEvent.keyboard("{ArrowUp}");
    expect(heading()).toHaveTextContent("December 2026");
    expect(day("Friday, 25 December 2026")).toHaveFocus();
  });

  it("never moves focus outside minDate / maxDate", async () => {
    render(<Harness minDate="2026-03-10" maxDate="2026-03-20" />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(day("Friday, 20 March 2026")).toHaveFocus();

    await userEvent.keyboard("{ArrowRight}");
    expect(day("Friday, 20 March 2026")).toHaveFocus();

    await userEvent.keyboard("{PageUp}");
    expect(heading()).toHaveTextContent("March 2026");
    expect(day("Tuesday, 10 March 2026")).toHaveFocus();

    await userEvent.keyboard("{Home}");
    expect(day("Tuesday, 10 March 2026")).toHaveFocus();

    await userEvent.keyboard("{Shift>}{PageDown}{/Shift}");
    expect(heading()).toHaveTextContent("March 2026");
    expect(day("Friday, 20 March 2026")).toHaveFocus();
  });

  it("selects the focused day with Enter and keeps the time", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ date: "2026-03-19", time: "09:30" });
    expect(day("Thursday, 19 March 2026")).toHaveAttribute("aria-selected", "true");
    expect(day("Wednesday, 18 March 2026")).toHaveAttribute("aria-selected", "false");
    expect(day("Thursday, 19 March 2026")).toHaveFocus();
  });

  it("selects the focused day with Space", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    day("Wednesday, 18 March 2026").focus();

    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard(" ");

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith({ date: "2026-03-25", time: "09:30" });
  });

  it("selects a day on click", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await userEvent.click(day("Friday, 6 March 2026"));

    expect(onChange).toHaveBeenCalledWith({ date: "2026-03-06", time: "09:30" });
    expect(tabbableCells()).toEqual([day("Friday, 6 March 2026")]);
  });

  it("moves the month when a day of a neighbour month is clicked", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await userEvent.click(day("Wednesday, 1 April 2026"));

    expect(onChange).toHaveBeenCalledWith({ date: "2026-04-01", time: "09:30" });
    expect(heading()).toHaveTextContent("April 2026");
    expect(day("Wednesday, 1 April 2026")).toHaveAttribute("aria-selected", "true");
    expect(day("Wednesday, 1 April 2026")).toHaveFocus();
  });

  it("does not select days outside minDate / maxDate", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} minDate="2026-03-10" maxDate="2026-03-20" />);

    expect(day("Monday, 9 March 2026")).toHaveAttribute("aria-disabled", "true");
    expect(day("Saturday, 21 March 2026")).toHaveAttribute("aria-disabled", "true");
    expect(day("Tuesday, 10 March 2026")).not.toHaveAttribute("aria-disabled");
    expect(day("Friday, 20 March 2026")).not.toHaveAttribute("aria-disabled");

    await userEvent.click(day("Monday, 9 March 2026"));
    await userEvent.click(day("Saturday, 21 March 2026"));
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.click(day("Tuesday, 10 March 2026"));
    expect(onChange).toHaveBeenCalledWith({ date: "2026-03-10", time: "09:30" });
  });

  it("does nothing while disabled", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} disabled />);

    await userEvent.click(day("Friday, 6 March 2026"));
    fireEvent.keyDown(day("Wednesday, 18 March 2026"), { key: "Enter" });
    fireEvent.keyDown(day("Wednesday, 18 March 2026"), { key: "ArrowRight" });

    expect(onChange).not.toHaveBeenCalled();
    expect(tabbableCells()).toHaveLength(0);
    expect(day("Friday, 6 March 2026")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText("Time")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next month" })).toBeDisabled();
  });

  it("changes the time and keeps the date", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    const time = screen.getByLabelText("Time");
    expect(time).toHaveAttribute("type", "time");
    expect(time).toHaveAttribute("step", "60");
    expect(time).toHaveValue("09:30");

    fireEvent.change(time, { target: { value: "14:45" } });

    expect(onChange).toHaveBeenCalledWith({ date: "2026-03-18", time: "14:45" });
    expect(time).toHaveValue("14:45");
  });

  it("keeps an empty date when only the time is set", () => {
    const onChange = vi.fn();
    render(<Harness initial={{ date: "", time: "" }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "08:00" } });

    expect(onChange).toHaveBeenCalledWith({ date: "", time: "08:00" });
  });

  it("wires the error text with aria-invalid and aria-describedby", () => {
    const { rerender } = render(<Harness />);
    const time = screen.getByLabelText("Time");
    expect(time).not.toHaveAttribute("aria-invalid");
    expect(time).toHaveAccessibleDescription(/Asia\/Kolkata/);

    rerender(<Harness error="Pick a time in the future." />);

    const error = screen.getByText("Pick a time in the future.");
    expect(time).toHaveAttribute("aria-invalid", "true");
    expect(time.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
    expect(screen.getByRole("group", { name: "Date and time" })).toHaveAccessibleDescription(
      "Pick a time in the future.",
    );
  });

  it("changes the month with the previous and next buttons", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(heading()).toHaveTextContent("April 2026");
    expect(screen.getByRole("grid", { name: "April 2026" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await userEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(heading()).toHaveTextContent("February 2026");
    expect(tabbableCells()).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("follows value.date when the parent moves it to another month", () => {
    const props = { timeZone: "Europe/Berlin", today: "2026-03-09", onChange: vi.fn() };
    const { rerender } = render(
      <DateTimePicker {...props} value={{ date: "2026-03-18", time: "09:30" }} />,
    );
    expect(heading()).toHaveTextContent("March 2026");

    rerender(<DateTimePicker {...props} value={{ date: "2026-07-04", time: "09:30" }} />);

    expect(heading()).toHaveTextContent("July 2026");
    expect(day("Saturday, 4 July 2026")).toHaveAttribute("aria-selected", "true");
    expect(tabbableCells()).toEqual([day("Saturday, 4 July 2026")]);
  });

  it("opens on the month of today when no date is chosen", () => {
    render(<Harness initial={{ date: "", time: "" }} today="2026-11-30" />);

    expect(heading()).toHaveTextContent("November 2026");
    expect(day("Monday, 30 November 2026")).toHaveAttribute("aria-current", "date");
  });
});
