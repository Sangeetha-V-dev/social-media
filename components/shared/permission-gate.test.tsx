import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PermissionGate } from "./permission-gate";

describe("PermissionGate", () => {
  it("shows the children when the role holds the permission", () => {
    render(
      <PermissionGate role="admin" permission="team.invite">
        <button type="button">Invite member</button>
      </PermissionGate>,
    );
    expect(screen.getByRole("button", { name: "Invite member" })).toBeInTheDocument();
  });

  it("renders nothing when the role lacks the permission", () => {
    const { container } = render(
      <PermissionGate role="viewer" permission="team.invite">
        <button type="button">Invite member</button>
      </PermissionGate>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the fallback when the role lacks the permission", () => {
    render(
      <PermissionGate role="editor" permission="automations.manage" fallback={<p>Admins only</p>}>
        <button type="button">New automation</button>
      </PermissionGate>,
    );
    expect(screen.getByText("Admins only")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("requires every permission of a list", () => {
    const gate = (role: "editor" | "admin") => (
      <PermissionGate role={role} permission={["posts.publish", "automations.manage"]}>
        <span>Both</span>
      </PermissionGate>
    );
    const { rerender } = render(gate("editor"));
    expect(screen.queryByText("Both")).not.toBeInTheDocument();
    rerender(gate("admin"));
    expect(screen.getByText("Both")).toBeInTheDocument();
  });

  it("hides the children for an empty permission list", () => {
    render(
      <PermissionGate role="owner" permission={[]}>
        <span>Hidden</span>
      </PermissionGate>,
    );
    expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
  });
});
