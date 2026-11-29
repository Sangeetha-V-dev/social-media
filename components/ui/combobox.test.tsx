import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Combobox } from "./combobox";
import { Field } from "./field";

const OPTIONS = [
  { value: "Asia/Kolkata", label: "Asia/Kolkata" },
  { value: "Europe/London", label: "Europe/London" },
  { value: "Europe/Berlin", label: "Europe/Berlin" },
  { value: "Etc/UTC", label: "UTC", disabled: true },
];

function Harness({ onChange }: { onChange?: (value: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <form data-testid="form">
      <Field label="Timezone">
        <Combobox
          options={OPTIONS}
          value={value}
          name="timezone"
          onChange={(next) => {
            onChange?.(next);
            setValue(next);
          }}
        />
      </Field>
    </form>
  );
}

const optionNames = () => screen.getAllByRole("option").map((option) => option.textContent);

describe("Combobox", () => {
  it("is a labelled, collapsed combobox at first", () => {
    render(<Harness />);

    const input = screen.getByRole("combobox", { name: "Timezone" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("filters the options as the user types", async () => {
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Timezone" });

    await userEvent.type(input, "europe");

    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
    expect(optionNames()).toEqual(["Europe/London", "Europe/Berlin"]);
  });

  it("says so when nothing matches", async () => {
    render(<Harness />);

    await userEvent.type(screen.getByRole("combobox", { name: "Timezone" }), "zzz");

    expect(optionNames()).toEqual(["No results"]);
  });

  it("selects the active option with the keyboard", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Timezone" });

    await userEvent.type(input, "europe");
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: "Europe/London" }).id,
    );

    await userEvent.keyboard("{ArrowDown}");
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: "Europe/Berlin" }).id,
    );

    await userEvent.keyboard("{Enter}");

    expect(onChange).toHaveBeenCalledWith("Europe/Berlin");
    expect(input).toHaveValue("Europe/Berlin");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("form")).toHaveFormValues({ timezone: "Europe/Berlin" });
  });

  it("opens with ArrowDown, skips disabled options and marks the selected one", async () => {
    render(<Harness />);
    const input = screen.getByRole("combobox", { name: "Timezone" });
    input.focus();

    await userEvent.keyboard("{ArrowDown}{ArrowUp}");
    // ArrowUp from the first option wraps past the disabled last option.
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: "Europe/Berlin" }).id,
    );

    await userEvent.keyboard("{Enter}{ArrowDown}");
    expect(screen.getByRole("option", { name: "Europe/Berlin" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("selects an option on click", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    await userEvent.click(screen.getByRole("combobox", { name: "Timezone" }));
    await userEvent.click(screen.getByRole("option", { name: "Asia/Kolkata" }));

    expect(onChange).toHaveBeenCalledWith("Asia/Kolkata");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("closes on Escape and drops the typed text", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Timezone" });

    await userEvent.type(input, "lon{Escape}");

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(onChange).not.toHaveBeenCalled();
  });
});
