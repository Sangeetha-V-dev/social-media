"use client";

import { CalendarClock, CalendarX, ChevronLeft, ChevronRight, EllipsisVertical, Eye, Globe, Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, type DragEvent } from "react";

import { PlatformIcon, platformName, type PlatformId } from "@/components/shared/platform-icon";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DateTimeValue } from "@/components/ui/date-time-picker";
import { Drawer } from "@/components/ui/drawer";
import { DropdownMenu, DropdownMenuItem, DropdownMenuLink, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { focusRing } from "@/components/ui/styles";
import { useToast } from "@/components/ui/toast";
import type { VariantStatus } from "@/features/posts/types";
import { routes } from "@/lib/constants/routes";
import { cn } from "@/lib/utils/cn";
import { formatWithZone } from "@/lib/utils/timezone";

import { cancelScheduledPostAction, reschedulePostAction } from "../actions";
import { dayOfMonth, formatDay, formatLocalTime, isSameMonth, shiftAnchor } from "../calendar-range";
import {
  CALENDAR_STATUSES,
  CALENDAR_VIEWS,
  type CalendarPostDto,
  type CalendarRange,
  type CalendarStatus,
  type CalendarView,
} from "../types";
import { PostsLiveRefresh } from "./posts-live-refresh";
import { ScheduleDialog, scheduledMessage } from "./schedule-dialog";

export type CalendarAccountOption = { id: string; name: string; platform: PlatformId };

export type CalendarProps = {
  workspaceSlug: string;
  /** Verified workspace id, for the live status channel. */
  workspaceId: string;
  /** Workspace time zone. The calendar always renders in it and always shows its name. */
  timeZone: string;
  /** Exact offset right now, for example `UTC+05:30`. */
  timeZoneOffset: string;
  /** Today in the workspace zone, `YYYY-MM-DD` (computed on the server). */
  today: string;
  range: CalendarRange;
  /** `November 2026` or `Nov 30 – Dec 6, 2026`. */
  title: string;
  posts: CalendarPostDto[];
  /** The period holds more posts than are shown. */
  truncated: boolean;
  accounts: CalendarAccountOption[];
  filters: { account?: string; status?: CalendarStatus };
  /** Role holds `posts.schedule`: moving and cancelling are offered. */
  canSchedule: boolean;
  /** Role may write posts: "Edit" and "Create post" are offered. */
  canCreate: boolean;
};

const VIEW_LABELS: Record<CalendarView, string> = { month: "Month", week: "Week", list: "List" };

const STATUS_LABELS: Record<CalendarStatus, string> = {
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  partially_published: "Partially published",
  failed: "Failed",
  pending_approval: "Pending approval",
  approved: "Approved",
};

const TARGET_STATUS: Record<VariantStatus, { label: string; variant: BadgeVariant }> = {
  pending: { label: "Not scheduled", variant: "neutral" },
  scheduled: { label: "Scheduled", variant: "primary" },
  publishing: { label: "Publishing", variant: "info" },
  published: { label: "Published", variant: "success" },
  failed: { label: "Failed", variant: "danger" },
  cancelled: { label: "Cancelled", variant: "neutral" },
  needs_verification: { label: "Needs checking", variant: "warning" },
};

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
const MONTH_CHIP_LIMIT = 3;
const DRAG_TYPE = "application/x-socialflow-post";

function postName(post: CalendarPostDto): string {
  if (post.title) return post.title;
  const text = post.excerpt.trim();
  return text.length > 0 ? text : "Untitled post";
}

function platformsOf(post: CalendarPostDto): PlatformId[] {
  return [...new Set(post.targets.map((target) => target.platform))];
}

/**
 * The calendar: month, week and list views of one period, in the workspace time zone.
 *
 * - Navigation and filters are links / query parameters: the server loads each period.
 * - A scheduled post that has not been tried yet can be moved to another day by dragging its
 *   chip, or — the same thing without a pointer — with "Reschedule" in the chip's menu, which
 *   also lets the time be changed. Both go through `reschedulePostAction`.
 * - Clicking a chip opens a drawer with the post's targets and actions.
 * - Status changes arrive live over the workspace's Realtime channel.
 */
export function Calendar({
  workspaceSlug,
  workspaceId,
  timeZone,
  timeZoneOffset,
  today,
  range,
  title,
  posts,
  truncated,
  accounts,
  filters,
  canSchedule,
  canCreate,
}: CalendarProps) {
  const router = useRouter();
  const toast = useToast();
  const headingId = useId();
  const workspaceRoutes = routes.workspace(workspaceSlug);

  const [openPostId, setOpenPostId] = useState<string | null>(null);
  const [reschedule, setReschedule] = useState<{ post: CalendarPostDto; initial: DateTimeValue } | null>(null);
  const [move, setMove] = useState<{ post: CalendarPostDto; date: string } | null>(null);
  const [cancelling, setCancelling] = useState<CalendarPostDto | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropDay, setDropDay] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const openPost = posts.find((post) => post.id === openPostId) ?? null;
  const byDay = new Map<string, CalendarPostDto[]>();
  for (const post of posts) {
    const list = byDay.get(post.localDate) ?? [];
    list.push(post);
    byDay.set(post.localDate, list);
  }

  const query = (overrides: Partial<{ view: CalendarView; date: string; account: string; status: string }>) =>
    workspaceRoutes.calendar({
      view: range.view === "month" ? undefined : range.view,
      date: range.anchor,
      account: filters.account,
      status: filters.status,
      ...overrides,
    });

  const canMove = (post: CalendarPostDto) => canSchedule && post.canReschedule;

  async function confirmMove() {
    if (!move) return;
    setPending(true);
    try {
      const result = await reschedulePostAction({
        workspaceSlug,
        postId: move.post.id,
        localDateTime: `${move.date}T${move.post.localTime}`,
        timezone: timeZone,
      });
      if (!result.ok) {
        toast.error("The post was not moved", result.error.message);
        return;
      }
      toast.success("Post moved", scheduledMessage(result.data));
      router.refresh();
    } catch {
      toast.error("The post was not moved", "The request did not reach the server. Try again.");
    } finally {
      setPending(false);
      setMove(null);
    }
  }

  async function confirmCancel() {
    if (!cancelling) return;
    setPending(true);
    try {
      const result = await cancelScheduledPostAction({ workspaceSlug, postId: cancelling.id });
      if (!result.ok) {
        toast.error("The schedule was not cancelled", result.error.message);
        return;
      }
      toast.success("Schedule cancelled", "The post is a draft again.");
      setOpenPostId(null);
      router.refresh();
    } catch {
      toast.error("The schedule was not cancelled", "The request did not reach the server. Try again.");
    } finally {
      setPending(false);
      setCancelling(null);
    }
  }

  function startReschedule(post: CalendarPostDto) {
    setOpenPostId(null);
    setReschedule({ post, initial: { date: post.localDate, time: post.localTime } });
  }

  function onDragOver(event: DragEvent<HTMLElement>, day: string) {
    if (!draggingId || day < today) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropDay !== day) setDropDay(day);
  }

  function onDrop(event: DragEvent<HTMLElement>, day: string) {
    event.preventDefault();
    const id = event.dataTransfer.getData(DRAG_TYPE) || draggingId;
    setDraggingId(null);
    setDropDay(null);
    const post = posts.find((item) => item.id === id);
    if (!post || !canMove(post) || day < today || day === post.localDate) return;
    // Nothing moves until the person confirms the new day.
    setMove({ post, date: day });
  }

  function renderChip(post: CalendarPostDto, compact: boolean) {
    const name = postName(post);
    const movable = canMove(post);
    return (
      <div
        key={post.id}
        data-slot="calendar-chip"
        data-post-id={post.id}
        draggable={movable}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, post.id);
          event.dataTransfer.effectAllowed = "move";
          setDraggingId(post.id);
        }}
        onDragEnd={() => {
          setDraggingId(null);
          setDropDay(null);
        }}
        className={cn(
          "flex min-w-0 items-start gap-1 rounded-control border border-border bg-surface p-1 text-left shadow-xs",
          movable && "cursor-grab",
          draggingId === post.id && "opacity-50",
        )}
      >
        <button
          type="button"
          onClick={() => setOpenPostId(post.id)}
          className={cn("flex min-h-6 min-w-0 flex-1 flex-col gap-1 rounded-xs px-1 py-0.5 text-left hover:bg-surface-2", focusRing)}
        >
          <span className="flex min-w-0 items-center gap-1 text-xs text-muted">
            {platformsOf(post).map((platform) => (
              <PlatformIcon key={platform} platform={platform} size="sm" decorative />
            ))}
            <span className="tabular-nums">{formatLocalTime(post.localTime)}</span>
            <span className="sr-only">
              , {platformsOf(post).map(platformName).join(", ")}
            </span>
          </span>
          <span className={cn("min-w-0 text-xs font-medium wrap-anywhere text-text", compact ? "line-clamp-1" : "line-clamp-2")}>{name}</span>
          <StatusBadge domain="post" status={post.status} className="self-start" />
        </button>
        <DropdownMenu
          trigger={<EllipsisVertical aria-hidden="true" />}
          triggerAriaLabel={`Actions for ${name}`}
          triggerVariant="ghost"
          triggerSize="sm"
          align="end"
        >
          <DropdownMenuItem icon={<Eye />} onSelect={() => setOpenPostId(post.id)}>
            Details
          </DropdownMenuItem>
          <DropdownMenuLink href={workspaceRoutes.post(post.id)} icon={<Eye />}>
            Open post
          </DropdownMenuLink>
          {movable ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={<CalendarClock />} onSelect={() => startReschedule(post)}>
                Reschedule
              </DropdownMenuItem>
              <DropdownMenuItem icon={<CalendarX />} variant="danger" onSelect={() => setCancelling(post)}>
                Cancel schedule
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenu>
      </div>
    );
  }

  function renderGrid(view: "month" | "week") {
    return (
      <div role="list" aria-labelledby={headingId} className="grid grid-cols-1 gap-px overflow-hidden rounded-card border border-border bg-border md:grid-cols-7">
        {WEEKDAYS.map((weekday) => (
          <div key={weekday} aria-hidden="true" className="hidden bg-surface-2 px-2 py-1.5 text-xs font-medium text-muted md:block">
            {weekday.slice(0, 3)}
          </div>
        ))}
        {range.days.map((day) => {
          const dayPosts = byDay.get(day) ?? [];
          const outside = view === "month" && !isSameMonth(day, range.anchor);
          const isToday = day === today;
          const shown = view === "month" ? dayPosts.slice(0, MONTH_CHIP_LIMIT) : dayPosts;
          const hidden = dayPosts.length - shown.length;
          return (
            <div
              key={day}
              role="listitem"
              data-slot="calendar-day"
              data-date={day}
              aria-label={`${formatDay(day)}${isToday ? ", today" : ""}: ${dayPosts.length === 0 ? "no posts" : dayPosts.length === 1 ? "1 post" : `${dayPosts.length} posts`}`}
              onDragOver={(event) => onDragOver(event, day)}
              onDragLeave={() => setDropDay((current) => (current === day ? null : current))}
              onDrop={(event) => onDrop(event, day)}
              className={cn(
                "flex min-w-0 flex-col gap-1 bg-surface p-1.5",
                view === "month" ? "md:min-h-28" : "md:min-h-64",
                outside && "bg-surface-2",
                // On a phone the days stack: days without posts are left out, except today.
                dayPosts.length === 0 && !isToday && "max-md:hidden",
                dropDay === day && "outline-2 -outline-offset-2 outline-ring",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    "inline-flex min-w-6 items-center justify-center rounded-full px-1.5 text-xs tabular-nums",
                    isToday ? "bg-primary font-semibold text-primary-fg" : outside ? "text-muted" : "text-text",
                  )}
                >
                  <span className="md:hidden">{formatDay(day, "short")}</span>
                  <span className="max-md:hidden">{view === "week" ? formatDay(day, "short") : dayOfMonth(day)}</span>
                </span>
                {isToday ? <span className="text-xs text-muted">Today</span> : null}
              </div>
              {shown.map((post) => renderChip(post, view === "month"))}
              {hidden > 0 ? (
                <Link
                  href={query({ view: "week", date: day })}
                  className={cn("min-h-6 rounded-xs px-1 text-xs text-primary underline-offset-4 hover:underline", focusRing)}
                >
                  {hidden} more
                  <span className="sr-only"> on {formatDay(day)}</span>
                </Link>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }

  function renderList() {
    const days = range.days.filter((day) => (byDay.get(day) ?? []).length > 0);
    return (
      <ol aria-labelledby={headingId} className="flex flex-col gap-4">
        {days.map((day) => (
          <li key={day} className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-text">
              {formatDay(day)}
              {day === today ? <span className="font-normal text-muted"> · Today</span> : null}
            </h3>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{(byDay.get(day) ?? []).map((post) => renderChip(post, false))}</div>
          </li>
        ))}
      </ol>
    );
  }

  const filtered = Boolean(filters.account || filters.status);

  return (
    <div className="flex flex-col gap-4">
      <PostsLiveRefresh workspaceId={workspaceId} />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex items-center gap-1">
          <Link
            href={query({ date: shiftAnchor(range.view, range.anchor, -1) })}
            aria-label={range.view === "week" ? "Previous week" : "Previous month"}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ChevronLeft aria-hidden="true" className="size-4" />
          </Link>
          <Link href={query({ date: today })} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            Today
          </Link>
          <Link
            href={query({ date: shiftAnchor(range.view, range.anchor, 1) })}
            aria-label={range.view === "week" ? "Next week" : "Next month"}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <ChevronRight aria-hidden="true" className="size-4" />
          </Link>
        </div>

        <h2 id={headingId} aria-live="polite" className="text-lg font-semibold text-text">
          {title}
        </h2>

        <p data-slot="calendar-timezone" className="flex items-center gap-1.5 text-sm text-muted">
          <Globe aria-hidden="true" className="size-4" />
          <span className="sr-only">Time zone: </span>
          {timeZone} ({timeZoneOffset})
        </p>

        <nav aria-label="Calendar view" className="ml-auto flex rounded-control border border-border p-0.5">
          {CALENDAR_VIEWS.map((view) => (
            <Link
              key={view}
              href={query({ view: view === "month" ? undefined : view })}
              aria-current={range.view === view ? "page" : undefined}
              className={cn(
                "inline-flex min-h-7 items-center rounded-xs px-3 text-sm",
                focusRing,
                range.view === view ? "bg-primary-soft font-medium text-text" : "text-muted hover:text-text",
              )}
            >
              {VIEW_LABELS[view]}
            </Link>
          ))}
        </nav>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Account
          <Select
            value={filters.account ?? ""}
            onChange={(event) => router.push(query({ account: event.target.value || undefined }))}
            className="min-w-48"
          >
            <option value="">All accounts</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {platformName(account.platform)} · {account.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Status
          <Select
            value={filters.status ?? ""}
            onChange={(event) => router.push(query({ status: event.target.value || undefined }))}
            className="min-w-44"
          >
            <option value="">All statuses</option>
            {CALENDAR_STATUSES.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </label>
        {filtered ? (
          <Link href={query({ account: undefined, status: undefined })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            Clear filters
          </Link>
        ) : null}
        {canSchedule ? (
          <p className="ml-auto max-w-sm text-xs text-muted max-md:hidden">
            Drag a scheduled post to another day, or choose “Reschedule” in its menu.
          </p>
        ) : null}
      </div>

      {truncated ? (
        <p role="status" className="rounded-control border border-warning bg-warning-soft px-3 py-2 text-sm text-text">
          This period has more posts than the calendar shows at once. Use the filters or the week view to see the rest.
        </p>
      ) : null}

      {posts.length === 0 ? (
        range.view === "list" ? (
          <EmptyState
            icon={<CalendarClock />}
            title={filtered ? "No posts match these filters" : "Nothing is planned for this period"}
            description={
              filtered ? "Clear the filters to see every post of the period." : "Posts appear here when they are scheduled or published."
            }
            action={
              !filtered && canCreate ? (
                <Link href={workspaceRoutes.create()} className={buttonVariants({ variant: "primary" })}>
                  Create post
                </Link>
              ) : undefined
            }
          />
        ) : (
          <p role="status" className="text-sm text-muted">
            {filtered ? "No posts match these filters in this period." : "Nothing is planned for this period yet."}
            {!filtered && canCreate ? (
              <>
                {" "}
                <Link href={workspaceRoutes.create()} className={cn("rounded-xs text-primary underline-offset-4 hover:underline", focusRing)}>
                  Create a post
                </Link>
              </>
            ) : null}
          </p>
        )
      ) : null}

      {range.view === "list" ? (posts.length > 0 ? renderList() : null) : renderGrid(range.view)}

      <Drawer
        open={openPost !== null}
        onClose={() => setOpenPostId(null)}
        title={openPost ? postName(openPost) : "Post"}
        description={openPost ? formatWithZone(new Date(openPost.at), timeZone) : undefined}
        footer={
          openPost ? (
            <>
              {canMove(openPost) ? (
                <>
                  <button type="button" className={buttonVariants({ variant: "danger", size: "sm" })} onClick={() => setCancelling(openPost)}>
                    Cancel schedule
                  </button>
                  <button type="button" className={buttonVariants({ variant: "secondary", size: "sm" })} onClick={() => startReschedule(openPost)}>
                    Reschedule
                  </button>
                </>
              ) : null}
              {canCreate && (openPost.status === "scheduled" || openPost.status === "approved" || openPost.status === "pending_approval") ? (
                <Link href={workspaceRoutes.postEdit(openPost.id)} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                  <Pencil aria-hidden="true" className="size-4" />
                  Edit
                </Link>
              ) : null}
              <Link href={workspaceRoutes.post(openPost.id)} className={buttonVariants({ variant: "primary", size: "sm" })}>
                Open post
              </Link>
            </>
          ) : undefined
        }
      >
        {openPost ? (
          <div className="flex flex-col gap-4">
            <StatusBadge domain="post" status={openPost.status} className="self-start" />
            {/* Written by a member: plain text only. */}
            {openPost.excerpt.trim().length > 0 ? (
              <p className="text-sm wrap-anywhere whitespace-pre-wrap text-text">{openPost.excerpt}</p>
            ) : (
              <p className="text-sm text-muted">This post has no shared text.</p>
            )}
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-text">Accounts</h3>
              {openPost.targets.length === 0 ? (
                <p className="text-sm text-muted">No account is selected for this post.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {openPost.targets.map((target) => (
                    <li key={target.variantId} className="flex items-center justify-between gap-3">
                      <span className="flex min-w-0 items-center gap-2 text-sm text-text">
                        <PlatformIcon platform={target.platform} size="sm" decorative />
                        <span className="min-w-0 truncate">
                          {platformName(target.platform)} · {target.accountName ?? "Account no longer available"}
                        </span>
                      </span>
                      <Badge variant={TARGET_STATUS[target.status].variant}>{TARGET_STATUS[target.status].label}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {openPost.status === "scheduled" && !openPost.canReschedule ? (
              <p className="text-xs text-muted">Publishing has started for this post, so it can no longer be moved.</p>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      <ScheduleDialog
        open={reschedule !== null}
        onClose={() => setReschedule(null)}
        mode="reschedule"
        timeZone={timeZone}
        initial={reschedule?.initial ?? { date: "", time: "" }}
        postName={reschedule ? postName(reschedule.post) : undefined}
        onSubmit={(localDateTime) =>
          reschedulePostAction({ workspaceSlug, postId: reschedule?.post.id ?? "", localDateTime, timezone: timeZone })
        }
        onDone={(result) => {
          setReschedule(null);
          toast.success("Post moved", scheduledMessage(result));
          router.refresh();
        }}
      />

      <ConfirmDialog
        open={move !== null}
        onCancel={() => setMove(null)}
        onConfirm={() => void confirmMove()}
        title="Move this post?"
        description={
          move
            ? `${postName(move.post)} will be published on ${formatDay(move.date)} at ${formatLocalTime(move.post.localTime)} (${timeZone}) instead.`
            : ""
        }
        confirmLabel="Move post"
        variant="primary"
        loading={pending}
      />

      <ConfirmDialog
        open={cancelling !== null}
        onCancel={() => setCancelling(null)}
        onConfirm={() => void confirmCancel()}
        title="Cancel the schedule?"
        description={
          cancelling
            ? `${postName(cancelling)} will not be published at the planned time. It becomes a draft again and nothing is deleted.`
            : ""
        }
        confirmLabel="Cancel schedule"
        cancelLabel="Keep schedule"
        loading={pending}
      />
    </div>
  );
}
