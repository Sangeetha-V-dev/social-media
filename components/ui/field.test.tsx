import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Field } from "./field";
import { Input } from "./input";

describe("Field", () => {
  it("links the label to the control", () => {
    render(
      <Field label="Email">
        <Input type="email" />
      </Field>,
    );

    const input = screen.getByLabelText("Email");
    expect(input).toHaveAttribute("type", "email");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");
  });

  it("describes the control with the hint", () => {
    render(
      <Field label="Slug" hint="Lowercase letters only.">
        <Input />
      </Field>,
    );

    expect(screen.getByLabelText("Slug")).toHaveAccessibleDescription("Lowercase letters only.");
  });

  it("marks the control invalid and describes it with hint and error", () => {
    render(
      <Field label="Slug" hint="Lowercase letters only." error="This slug is taken.">
        <Input />
      </Field>,
    );

    const input = screen.getByLabelText("Slug");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Lowercase letters only. This slug is taken.");
  });

  it("keeps an id given on the control and passes required through", () => {
    render(
      <Field label="Name" required>
        <Input id="workspace-name" />
      </Field>,
    );

    const input = screen.getByRole("textbox", { name: /Name/ });
    expect(input).toHaveAttribute("id", "workspace-name");
    expect(input).toBeRequired();
  });
});
