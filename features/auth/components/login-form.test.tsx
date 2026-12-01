import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionResult } from "@/lib/utils/result";

const mocks = vi.hoisted(() => ({ signInAction: vi.fn() }));

vi.mock("../actions", () => ({ signInAction: mocks.signInAction }));

import { AUTH_MESSAGES } from "../types";
import { LoginForm } from "./login-form";

beforeEach(() => {
  mocks.signInAction.mockReset();
});

describe("LoginForm", () => {
  it("has labelled fields, a submit button and a link to the reset page", () => {
    render(<LoginForm next="/w/acme/dashboard" />);

    expect(screen.getByLabelText(/Email/)).toHaveAttribute("type", "email");
    expect(screen.getByLabelText(/Password/)).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByRole("button", { name: "Sign in" })).toHaveAttribute("type", "submit");
    expect(screen.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute(
      "href",
      "/forgot-password",
    );
    expect(document.querySelector('input[name="next"]')).toHaveValue("/w/acme/dashboard");
  });

  it("shows the message for an error code from the query string", () => {
    render(<LoginForm initialError="That link is invalid." notice="You have signed out." />);

    expect(screen.getByRole("alert")).toHaveTextContent("That link is invalid.");
    expect(screen.getByRole("status")).toHaveTextContent("You have signed out.");
  });

  it("submits the fields and moves focus to the error summary after a failure", async () => {
    const failure: ActionResult = {
      ok: false,
      error: { code: "UNAUTHENTICATED", message: AUTH_MESSAGES.invalidCredentials },
    };
    mocks.signInAction.mockResolvedValue(failure);
    const user = userEvent.setup();
    render(<LoginForm />);

    await user.type(screen.getByLabelText(/Email/), "ada@example.com");
    await user.type(screen.getByLabelText(/Password/), "wrong-password{Enter}");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(AUTH_MESSAGES.invalidCredentials);
    await waitFor(() => expect(alert).toHaveFocus());

    const submitted = mocks.signInAction.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("email")).toBe("ada@example.com");
    expect(submitted.get("password")).toBe("wrong-password");
    // The address stays; the password is cleared.
    await waitFor(() => expect(screen.getByLabelText(/Email/)).toHaveValue("ada@example.com"));
    expect(screen.getByLabelText(/Password/)).toHaveValue("");
  });

  it("links each field error to its input", async () => {
    const failure: ActionResult = {
      ok: false,
      error: {
        code: "VALIDATION",
        message: AUTH_MESSAGES.validation,
        fieldErrors: { email: ["Enter a valid email address"] },
      },
    };
    mocks.signInAction.mockResolvedValue(failure);
    const user = userEvent.setup();
    render(<LoginForm />);

    await user.type(screen.getByLabelText(/Email/), "nope{Enter}");

    const error = await screen.findByText("Enter a valid email address");
    const input = screen.getByLabelText(/Email/);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
  });
});
