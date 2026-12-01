// @vitest-environment node
import { describe, expect, it } from "vitest";

import { deleteBlockedMessage, findDeleteBlockers } from "./delete-protection";
import type { MediaUsageDto } from "./types";

const A = "cccccccc-0000-4000-8000-00000000000a";
const B = "cccccccc-0000-4000-8000-00000000000b";

function post(postId: string, status: string): MediaUsageDto {
  return { postId, title: `Post ${postId}`, excerpt: "", status, scheduledAt: null };
}

describe("findDeleteBlockers", () => {
  it("allows an asset that no post uses", () => {
    expect(findDeleteBlockers([A], new Map())).toEqual([]);
  });

  it.each(["draft", "pending_approval", "approved", "published", "partially_published", "failed", "cancelled"])(
    "allows an asset used only by a %s post",
    (status) => {
      expect(findDeleteBlockers([A], new Map([[A, [post("p1", status)]]]))).toEqual([]);
    },
  );

  it.each(["scheduled", "publishing"])("blocks an asset used by a %s post", (status) => {
    const blockers = findDeleteBlockers([A], new Map([[A, [post("p1", "draft"), post("p2", status)]]]));
    expect(blockers).toHaveLength(1);
    expect(blockers[0]).toMatchObject({ assetId: A });
    expect(blockers[0]?.posts.map((entry) => entry.postId)).toEqual(["p2"]);
  });

  it("reports only the blocked assets of a selection", () => {
    const usage = new Map([
      [A, [post("p1", "scheduled")]],
      [B, [post("p2", "published")]],
    ]);
    expect(findDeleteBlockers([A, B], usage).map((blocker) => blocker.assetId)).toEqual([A]);
  });
});

describe("deleteBlockedMessage", () => {
  it("names the file when one is blocked", () => {
    const blockers = findDeleteBlockers([A], new Map([[A, [post("p1", "scheduled")]]]));
    expect(deleteBlockedMessage(blockers, new Map([[A, "launch.png"]]))).toBe(
      "launch.png is used by a scheduled post and cannot be deleted. Cancel the schedule or remove the file from the post first.",
    );
  });

  it("counts files and distinct posts when several are blocked", () => {
    const usage = new Map([
      [A, [post("p1", "scheduled")]],
      [B, [post("p1", "scheduled"), post("p2", "publishing")]],
    ]);
    expect(deleteBlockedMessage(findDeleteBlockers([A, B], usage), new Map())).toContain(
      "2 of the selected files are used by 2 scheduled posts",
    );
  });
});
