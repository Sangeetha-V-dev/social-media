import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { STATUS_STYLES, StatusBadge, type StatusBadgeProps } from "./status-badge";

const CASES = Object.entries(STATUS_STYLES).flatMap(([domain, statuses]) =>
  Object.entries(statuses).map(([status, style]) => ({ domain, status, ...style })),
);

// Section 7 of docs/UI_UX_GUIDELINES.md, written out so a change to the map is a deliberate one.
const EXPECTED_VARIANTS: Record<string, string> = {
  "post.draft": "neutral",
  "post.pending_approval": "warning",
  "post.approved": "info",
  "post.scheduled": "primary",
  "post.publishing": "info",
  "post.published": "success",
  "post.partially_published": "warning",
  "post.failed": "danger",
  "post.cancelled": "neutral",
  "social_account.active": "success",
  "social_account.expiring_soon": "warning",
  "social_account.needs_reauth": "danger",
  "social_account.disconnected": "neutral",
  "automation.active": "success",
  "automation.paused": "neutral",
  "automation.error": "danger",
  "ai_reply.pending_approval": "warning",
  "ai_reply.approved": "info",
  "ai_reply.sent": "success",
  "ai_reply.rejected": "neutral",
};

const VARIANT_CLASS: Record<string, string> = {
  neutral: "bg-surface-2",
  success: "bg-success-soft",
  warning: "bg-warning-soft",
  danger: "bg-danger-soft",
  info: "bg-info-soft",
  primary: "bg-primary-soft",
};

describe("StatusBadge", () => {
  it("covers exactly the statuses in the guidelines", () => {
    expect(CASES.map((c) => `${c.domain}.${c.status}`).sort()).toEqual(
      Object.keys(EXPECTED_VARIANTS).sort(),
    );
  });

  it.each(CASES)("$domain / $status shows text and the right colour", ({ domain, status, label }) => {
    const props = { domain, status } as StatusBadgeProps;
    render(<StatusBadge {...props} />);

    const badge = screen.getByText(label);
    expect(label.trim()).not.toBe("");
    const variant = EXPECTED_VARIANTS[`${domain}.${status}`] ?? "";
    expect(badge).toHaveClass(VARIANT_CLASS[variant] ?? "missing");
  });

  it("shows a spinner only while a post is publishing", () => {
    const { container, rerender } = render(<StatusBadge domain="post" status="publishing" />);
    expect(container.querySelector("svg")).toBeInTheDocument();

    rerender(<StatusBadge domain="post" status="published" />);
    expect(container.querySelector("svg")).not.toBeInTheDocument();
  });
});
