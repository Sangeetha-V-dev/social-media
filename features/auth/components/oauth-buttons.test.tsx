import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../actions", () => ({ signInWithOAuthAction: vi.fn() }));

import { getEnabledOAuthProviders, OAuthButtons } from "./oauth-buttons";

describe("getEnabledOAuthProviders", () => {
  it("keeps configured providers that are supported, once each", () => {
    expect(getEnabledOAuthProviders(["google", "myspace", "github", "google"])).toEqual([
      "google",
      "github",
    ]);
    expect(getEnabledOAuthProviders([])).toEqual([]);
  });
});

describe("OAuthButtons", () => {
  it("renders nothing when no provider is configured", () => {
    const { container } = render(<OAuthButtons providers={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders one button per configured provider and passes `next` along", () => {
    render(<OAuthButtons providers={["google", "github"]} next="/w/acme/dashboard" />);

    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Microsoft/ })).not.toBeInTheDocument();

    const providers = [...document.querySelectorAll('input[name="provider"]')].map(
      (input) => (input as HTMLInputElement).value,
    );
    expect(providers).toEqual(["google", "github"]);
    for (const input of document.querySelectorAll('input[name="next"]')) {
      expect(input).toHaveValue("/w/acme/dashboard");
    }
  });
});
