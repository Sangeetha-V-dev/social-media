import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { PostDto } from "../types";

import { PostDetail } from "./post-detail";

const post: PostDto = {
  id: "dddddddd-0000-4000-8000-000000000101",
  title: "Launch",
  content: "Shared text",
  linkUrl: null,
  campaignLabel: null,
  status: "draft",
  source: "manual",
  author: { id: "a0000000-0000-4000-8000-000000000002", name: "Casey Contributor", avatarUrl: null },
  isOwn: true,
  approvedBy: null,
  approvedAt: null,
  rejection: null,
  scheduledAt: null,
  timezone: null,
  publishedAt: null,
  createdAt: "2026-11-30T08:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  variants: [],
  media: [],
};

describe("PostDetail: sent back for changes", () => {
  it("shows the reason, who sent the post back and when, as plain text", () => {
    render(
      <PostDetail
        timezone="UTC"
        post={{
          ...post,
          rejection: {
            reason: 'Shorten the first paragraph.\n<img src=x onerror="alert(1)">',
            by: { id: "a0000000-0000-4000-8000-000000000001", name: "Avery Approver", avatarUrl: null },
            at: "2026-11-30T09:00:00.000Z",
          },
        }}
      />,
    );

    const note = screen.getByRole("region", { name: "Sent back for changes" });
    expect(within(note).getByText(/Shorten the first paragraph\./)).toBeInTheDocument();
    // Member-written text is never turned into markup.
    expect(note.querySelector("img")).toBeNull();
    expect(within(note).getByText(/<img src=x/)).toBeInTheDocument();
    expect(within(note).getByText(/^By Avery Approver on /)).toBeInTheDocument();
  });

  it("still shows the reason when the member who sent it back has left", () => {
    render(<PostDetail timezone="UTC" post={{ ...post, rejection: { reason: "Wrong image.", by: null, at: null } }} />);

    const note = screen.getByRole("region", { name: "Sent back for changes" });
    expect(within(note).getByText("Wrong image.")).toBeInTheDocument();
    expect(within(note).queryByText(/^By /)).toBeNull();
  });

  it("shows nothing when the post was not sent back (or the viewer may not see why)", () => {
    render(<PostDetail timezone="UTC" post={post} />);

    expect(screen.queryByRole("region", { name: "Sent back for changes" })).toBeNull();
    expect(screen.queryByText("Sent back for changes")).toBeNull();
  });
});
