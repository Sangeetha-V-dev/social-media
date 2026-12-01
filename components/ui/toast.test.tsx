import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./toast";

function Buttons() {
  const { success, error } = useToast();
  return (
    <>
      <button type="button" onClick={() => success("Post scheduled", "It goes out at 09:00.")}>
        Succeed
      </button>
      <button type="button" onClick={() => error("Post failed on LinkedIn")}>
        Fail
      </button>
    </>
  );
}

function renderToasts() {
  render(
    <ToastProvider>
      <Buttons />
    </ToastProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Toast", () => {
  it("renders a polite live region before any toast exists", () => {
    renderToasts();

    const region = screen.getByRole("region", { name: "Notifications" });
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toBeEmptyDOMElement();
  });

  it("shows a success toast as a status and removes it after 5 seconds", () => {
    vi.useFakeTimers();
    renderToasts();

    fireEvent.click(screen.getByRole("button", { name: "Succeed" }));

    const toast = screen.getByRole("status");
    expect(toast).toHaveTextContent("Post scheduled");
    expect(toast).toHaveTextContent("It goes out at 09:00.");

    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByRole("status")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows an error as an alert that stays until dismissed", () => {
    vi.useFakeTimers();
    renderToasts();

    fireEvent.click(screen.getByRole("button", { name: "Fail" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Post failed on LinkedIn");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification: Post failed on LinkedIn" }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("throws a clear error when used without the provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(() => render(<Buttons />)).toThrow("useToast must be used inside <ToastProvider>.");
  });
});
