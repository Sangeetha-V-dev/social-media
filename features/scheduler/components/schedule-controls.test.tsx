import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  schedulePostAction: vi.fn(),
  reschedulePostAction: vi.fn(),
  cancelScheduledPostAction: vi.fn(),
  publishNowAction: vi.fn(),
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => mocks.toast }));
vi.mock("../actions", () => ({
  schedulePostAction: mocks.schedulePostAction,
  reschedulePostAction: mocks.reschedulePostAction,
  cancelScheduledPostAction: mocks.cancelScheduledPostAction,
  publishNowAction: mocks.publishNowAction,
}));

import {
  ComposerSchedulingContext,
  type ComposerSchedulingValue,
} from "@/features/posts/components/composer-scheduling-context";

import { ScheduleControls } from "./schedule-controls";

const POST = "dddddddd-0000-4000-8000-000000000101";
const saveNow = vi.fn();

function renderControls(
  composer: Partial<ComposerSchedulingValue> = {},
  props: Partial<Parameters<typeof ScheduleControls>[0]> = {},
) {
  const value: ComposerSchedulingValue = {
    workspaceSlug: "acme",
    postId: POST,
    status: "draft",
    hasBlockingErrors: false,
    isDirty: false,
    isBusy: false,
    canSchedule: true,
    saveNow,
    ...composer,
  };
  return render(
    <ComposerSchedulingContext value={value}>
      <ScheduleControls timeZone="Asia/Kolkata" approvalRequired={false} {...props} />
    </ComposerSchedulingContext>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  saveNow.mockResolvedValue({ postId: POST });
});

describe("ScheduleControls", () => {
  it("offers Schedule and Publish now for a draft of a role that may schedule", () => {
    renderControls();
    expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Publish now" })).toBeEnabled();
  });

  it("shows the approval path instead of the buttons to a role that cannot schedule", () => {
    renderControls({ canSchedule: false });
    expect(screen.queryByRole("button", { name: "Schedule" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Publish now" })).toBeNull();
    expect(screen.getByText(/submits posts for approval/)).toBeInTheDocument();
  });

  it("shows the approval path for a draft when the workspace requires approval, and the buttons once approved", () => {
    const { unmount } = renderControls({}, { approvalRequired: true });
    expect(screen.queryByRole("button", { name: "Schedule" })).toBeNull();
    expect(screen.getByText(/requires approval before a post is scheduled/)).toBeInTheDocument();
    unmount();

    renderControls({ status: "approved" }, { approvalRequired: true });
    expect(screen.getByRole("button", { name: "Schedule" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish now" })).toBeInTheDocument();
  });

  it("disables both buttons while the post has blocking errors or a save is running", () => {
    const { unmount } = renderControls({ hasBlockingErrors: true });
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Publish now" })).toBeDisabled();
    unmount();
    renderControls({ isBusy: true });
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
  });

  it.each(["publishing", "published", "failed", "partially_published"] as const)("renders nothing for a %s post", (status) => {
    const { container } = renderControls({ status });
    expect(container).toBeEmptyDOMElement();
  });

  it("schedules: saves first, sends the wall-clock time with the workspace zone, and always shows the zone", async () => {
    const user = userEvent.setup();
    mocks.schedulePostAction.mockResolvedValue({
      ok: true,
      data: {
        postId: POST,
        scheduledAt: "2031-01-15T04:00:00.000Z",
        timezone: "Asia/Kolkata",
        offsetLabel: "UTC+05:30",
        ambiguous: false,
        confirmation: "Jan 15, 2031, 9:30 AM (Asia/Kolkata, UTC+05:30)",
      },
    });
    renderControls();

    await user.click(screen.getByRole("button", { name: "Schedule" }));
    const dialog = screen.getByRole("dialog", { name: "Schedule post" });
    expect(within(dialog).getByText("Asia/Kolkata")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Schedule post" }));

    await waitFor(() => expect(mocks.schedulePostAction).toHaveBeenCalledTimes(1));
    expect(saveNow).toHaveBeenCalledTimes(1);
    expect(mocks.schedulePostAction.mock.calls[0]?.[0]).toMatchObject({
      workspaceSlug: "acme",
      postId: POST,
      timezone: "Asia/Kolkata",
      localDateTime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    });
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Post scheduled", "Jan 15, 2031, 9:30 AM (Asia/Kolkata, UTC+05:30)"));
    expect(mocks.push).toHaveBeenCalledWith("/w/acme/calendar?date=2031-01-15");
  });

  it("keeps the dialog open and shows the server's reason when the time is refused", async () => {
    const user = userEvent.setup();
    const message = "02:30 on 2027-03-14 does not exist in America/New_York because the clocks change. Choose another time.";
    mocks.schedulePostAction.mockResolvedValue({
      ok: false,
      error: { code: "VALIDATION", message, fieldErrors: { localDateTime: [message] } },
    });
    renderControls();
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    const dialog = screen.getByRole("dialog", { name: "Schedule post" });
    await user.click(within(dialog).getByRole("button", { name: "Schedule post" }));
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("does not schedule when saving the draft failed", async () => {
    const user = userEvent.setup();
    saveNow.mockResolvedValue(null);
    renderControls({ postId: null, isDirty: true });
    await user.click(screen.getByRole("button", { name: "Schedule" }));
    await user.click(within(screen.getByRole("dialog", { name: "Schedule post" })).getByRole("button", { name: "Schedule post" }));
    await waitFor(() => expect(saveNow).toHaveBeenCalled());
    expect(mocks.schedulePostAction).not.toHaveBeenCalled();
  });

  it("publishes now only after a confirmation", async () => {
    const user = userEvent.setup();
    mocks.publishNowAction.mockResolvedValue({ ok: true, data: { postId: POST } });
    renderControls();

    await user.click(screen.getByRole("button", { name: "Publish now" }));
    expect(mocks.publishNowAction).not.toHaveBeenCalled();
    const confirm = screen.getByRole("dialog", { name: "Publish this post now?" });
    await user.click(within(confirm).getByRole("button", { name: "Publish now" }));

    await waitFor(() => expect(mocks.publishNowAction).toHaveBeenCalledWith({ workspaceSlug: "acme", postId: POST }));
    expect(saveNow).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(`/w/acme/posts/${POST}`));
  });

  it("offers Reschedule and Cancel schedule for a scheduled post, and cancels after a confirmation", async () => {
    const user = userEvent.setup();
    mocks.cancelScheduledPostAction.mockResolvedValue({ ok: true, data: undefined });
    renderControls({ status: "scheduled" }, { scheduledAt: "2031-01-15T04:00:00.000Z" });

    expect(screen.getByRole("button", { name: "Reschedule" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish now" })).toBeNull();

    // The picker opens on the planned time, in the workspace zone.
    await user.click(screen.getByRole("button", { name: "Reschedule" }));
    const dialog = screen.getByRole("dialog", { name: "Reschedule post" });
    expect(within(dialog).getByLabelText("Time")).toHaveValue("09:30");
    expect(within(dialog).getByRole("gridcell", { selected: true })).toHaveAttribute("data-date", "2031-01-15");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Cancel schedule" }));
    const confirm = screen.getByRole("dialog", { name: "Cancel the schedule?" });
    await user.click(within(confirm).getByRole("button", { name: "Cancel schedule" }));
    await waitFor(() => expect(mocks.cancelScheduledPostAction).toHaveBeenCalledWith({ workspaceSlug: "acme", postId: POST }));
  });
});
