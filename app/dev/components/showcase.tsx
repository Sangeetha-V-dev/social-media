"use client";

import { Copy, Ellipsis, Inbox, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import { FormError } from "@/components/forms/form-error";
import { SubmitButton } from "@/components/forms/submit-button";
import { AccountChip } from "@/components/shared/account-chip";
import { FilterBar } from "@/components/shared/filter-bar";
import { PageHeader } from "@/components/shared/page-header";
import { PLATFORM_IDS, PlatformIcon, platformName } from "@/components/shared/platform-icon";
import { STATUS_STYLES, StatusBadge, type PostStatus } from "@/components/shared/status-badge";
import { ThemeToggle } from "@/components/shared/theme-toggle";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn, type SortState } from "@/components/ui/data-table";
import { Dialog } from "@/components/ui/dialog";
import { Drawer } from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Field } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { ProgressBar } from "@/components/ui/progress-bar";
import { Radio } from "@/components/ui/radio";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tab, TabList, TabPanel, Tabs } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-border py-8">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>;
}

type DemoPost = { id: string; title: string; status: PostStatus; likes: number };

const DEMO_POSTS: readonly DemoPost[] = [
  { id: "p1", title: "Spring launch teaser", status: "scheduled", likes: 0 },
  { id: "p2", title: "Behind the scenes video", status: "published", likes: 1240 },
  { id: "p3", title: "Customer story with a deliberately long title to show wrapping", status: "failed", likes: 0 },
  { id: "p4", title: "Weekly tips", status: "draft", likes: 0 },
];

const POST_COLUMNS: readonly DataTableColumn<DemoPost>[] = [
  { key: "title", header: "Title", sortable: true, cell: (post) => post.title },
  {
    key: "status",
    header: "Status",
    cell: (post) => <StatusBadge domain="post" status={post.status} />,
  },
  {
    key: "likes",
    header: "Likes",
    sortable: true,
    align: "end",
    cell: (post) => new Intl.NumberFormat("en").format(post.likes),
  },
];

const TIMEZONES = [
  { value: "Asia/Kolkata", label: "Asia/Kolkata" },
  { value: "Europe/London", label: "Europe/London" },
  { value: "Europe/Berlin", label: "Europe/Berlin" },
  { value: "America/New_York", label: "America/New York" },
  { value: "America/Los_Angeles", label: "America/Los Angeles" },
  { value: "Etc/UTC", label: "UTC", disabled: true },
];

function OverlaysDemo() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { success } = useToast();

  return (
    <Row>
      <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
      <Button onClick={() => setConfirmOpen(true)}>Open confirm dialog</Button>
      <Button onClick={() => setDrawerOpen(true)}>Open drawer</Button>

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Invite member"
        description="They will get an email with a link to join this workspace."
        footer={
          <>
            <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setDialogOpen(false)}>
              Send invite
            </Button>
          </>
        }
      >
        <Field label="Email" hint="Use their work address.">
          <Input type="email" name="email" autoComplete="email" />
        </Field>
      </Dialog>

      <ConfirmDialog
        open={confirmOpen}
        title="Delete this post?"
        description="It will be removed from the calendar and will not be published. This cannot be undone."
        confirmLabel="Delete post"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          success("Post deleted");
        }}
      />

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Post details"
        description="Spring launch teaser"
        footer={<Button onClick={() => setDrawerOpen(false)}>Close</Button>}
      >
        <p className="text-muted">Drawer content scrolls on its own when it is long.</p>
      </Drawer>
    </Row>
  );
}

function ToastDemo() {
  const { toast, success, error } = useToast();

  return (
    <Row>
      <Button onClick={() => success("Post scheduled", "It goes out tomorrow at 09:00.")}>
        Show success toast
      </Button>
      <Button onClick={() => toast({ title: "Sync started", variant: "info" })}>
        Show info toast
      </Button>
      <Button onClick={() => toast({ title: "Token expires in 3 days", variant: "warning" })}>
        Show warning toast
      </Button>
      <Button
        onClick={() =>
          error("Post failed on LinkedIn", "The token expired. Reconnect the account and retry.")
        }
      >
        Show error toast
      </Button>
    </Row>
  );
}

function TableDemo() {
  const [sort, setSort] = useState<SortState | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const rows = sort
    ? [...DEMO_POSTS].sort((a, b) => {
        const order =
          sort.key === "likes" ? a.likes - b.likes : a.title.localeCompare(b.title);
        return sort.direction === "asc" ? order : -order;
      })
    : DEMO_POSTS;

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        caption="Example posts"
        columns={POST_COLUMNS}
        rows={rows}
        getRowId={(post) => post.id}
        getRowLabel={(post) => post.title}
        sort={sort}
        onSortChange={setSort}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        bulkActions={
          <Button size="sm" variant="danger">
            Delete selected
          </Button>
        }
      />
      <Pagination summary="Showing 4 posts" onNext={() => undefined} />
    </div>
  );
}

function FormsDemo() {
  const [timezone, setTimezone] = useState<string | null>("Asia/Kolkata");

  return (
    <form
      className="grid max-w-2xl gap-4 sm:grid-cols-2"
      action={() => new Promise<void>((resolve) => setTimeout(resolve, 1500))}
    >
      <FormError className="sm:col-span-2" message="Check the highlighted field and try again." />
      <Field label="Workspace name" required hint="Shown to your team.">
        <Input name="name" defaultValue="Acme Studio" autoComplete="organization" />
      </Field>
      <Field label="Slug" error="This slug is already taken. Choose another one.">
        <Input name="slug" defaultValue="acme" autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Timezone" hint="Type to search.">
        <Combobox options={TIMEZONES} value={timezone} onChange={setTimezone} name="timezone" />
      </Field>
      <Field label="Role">
        <Select name="role" defaultValue="editor">
          <option value="admin">Admin</option>
          <option value="editor">Editor</option>
          <option value="viewer">Viewer</option>
        </Select>
      </Field>
      <Field label="Caption" className="sm:col-span-2">
        <Textarea name="caption" placeholder="Write something" />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Publish</legend>
        <Radio name="when" value="now" label="Now" defaultChecked />
        <Radio name="when" value="later" label="Later" description="Pick a date and time." />
        <Radio name="when" value="never" label="Unavailable option" disabled />
      </fieldset>
      <div className="flex flex-col gap-2">
        <Checkbox name="approval" label="Require approval" description="Editors submit posts for review." />
        <Checkbox name="locked" label="Disabled option" disabled />
        <Switch name="notify" label="Email notifications" defaultChecked />
        <Switch name="beta" label="Disabled switch" disabled />
      </div>
      <div className="sm:col-span-2">
        <SubmitButton>Save changes</SubmitButton>
      </div>
    </form>
  );
}

export function Showcase() {
  const [showError, setShowError] = useState(true);

  return (
    <ToastProvider>
      <main id="main-content" className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <PageHeader
          title="Component showcase"
          description="Development only. Every UI primitive with its variants and states."
          actions={<ThemeToggle />}
        />

        <Section title="Button and IconButton">
          <Row>
            <Button variant="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button variant="link">Link</Button>
          </Row>
          <Row>
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large</Button>
            <Button variant="primary" loading>
              Saving
            </Button>
            <Button disabled>Disabled</Button>
            <Button variant="primary">
              <Plus aria-hidden="true" className="size-4" />
              Create post
            </Button>
          </Row>
          <Row>
            <IconButton aria-label="Edit example" size="sm">
              <Pencil aria-hidden="true" />
            </IconButton>
            <IconButton aria-label="Copy example" variant="secondary">
              <Copy aria-hidden="true" />
            </IconButton>
            <IconButton aria-label="Delete example" variant="danger" size="lg">
              <Trash2 aria-hidden="true" />
            </IconButton>
            <IconButton aria-label="Saving example" variant="secondary" loading>
              <Copy aria-hidden="true" />
            </IconButton>
          </Row>
        </Section>

        <Section title="Form controls">
          <FormsDemo />
        </Section>

        <Section title="Card">
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Scheduled posts</CardTitle>
                <Badge variant="primary">This week</Badge>
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-semibold tabular-nums">12</p>
              </CardContent>
            </Card>
            <Card raised>
              <CardHeader>
                <CardTitle>Raised card with a footer</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-muted">Cards are flat by default.</p>
              </CardContent>
              <CardFooter>
                <Button size="sm">View all</Button>
              </CardFooter>
            </Card>
          </div>
        </Section>

        <Section title="Badge and StatusBadge">
          <Row>
            <Badge>Neutral</Badge>
            <Badge variant="success">Success</Badge>
            <Badge variant="warning">Warning</Badge>
            <Badge variant="danger">Danger</Badge>
            <Badge variant="info">Info</Badge>
            <Badge variant="primary">Primary</Badge>
          </Row>
          <Row>
            {(Object.keys(STATUS_STYLES.post) as PostStatus[]).map((status) => (
              <StatusBadge key={status} domain="post" status={status} />
            ))}
          </Row>
          <Row>
            <StatusBadge domain="social_account" status="active" />
            <StatusBadge domain="social_account" status="expiring_soon" />
            <StatusBadge domain="social_account" status="needs_reauth" />
            <StatusBadge domain="social_account" status="disconnected" />
            <StatusBadge domain="automation" status="paused" />
            <StatusBadge domain="automation" status="error" />
            <StatusBadge domain="ai_reply" status="sent" />
            <StatusBadge domain="ai_reply" status="rejected" />
          </Row>
        </Section>

        <Section title="Avatar, PlatformIcon and AccountChip">
          <Row>
            <Avatar name="Ada Lovelace" size="sm" />
            <Avatar name="Ada Lovelace" />
            <Avatar name="Grace Hopper" size="lg" />
          </Row>
          <Row>
            {PLATFORM_IDS.map((platform) => (
              <span key={platform} className="inline-flex items-center gap-1.5 text-xs text-muted">
                <PlatformIcon platform={platform} decorative />
                {platformName(platform)}
              </span>
            ))}
          </Row>
          <Row>
            <AccountChip platform="instagram" handle="@acme.studio" />
            <AccountChip platform="linkedin" handle="Acme Studio" />
            <div className="w-40">
              <AccountChip platform="youtube" handle="@a-very-long-channel-handle-that-truncates" />
            </div>
          </Row>
        </Section>

        <Section title="Dialog, ConfirmDialog and Drawer">
          <OverlaysDemo />
        </Section>

        <Section title="DropdownMenu and Tooltip">
          <Row>
            <DropdownMenu trigger="Actions">
              <DropdownMenuItem icon={<Pencil />}>Edit</DropdownMenuItem>
              <DropdownMenuItem icon={<Copy />}>Duplicate</DropdownMenuItem>
              <DropdownMenuItem disabled>Export (not available)</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="danger" icon={<Trash2 />}>
                Delete
              </DropdownMenuItem>
            </DropdownMenu>
            <DropdownMenu
              trigger={<Ellipsis aria-hidden="true" />}
              triggerAriaLabel="More actions for the example post"
              triggerVariant="ghost"
              triggerClassName="w-9 px-0"
              align="end"
            >
              <DropdownMenuItem>Reschedule</DropdownMenuItem>
              <DropdownMenuItem>Retry</DropdownMenuItem>
            </DropdownMenu>
            <Tooltip content="Exact value: 12,431">
              <Button variant="ghost">12.4K</Button>
            </Tooltip>
            <Tooltip content="Shown below the trigger" side="bottom">
              <Button>Tooltip below</Button>
            </Tooltip>
          </Row>
        </Section>

        <Section title="Tabs">
          <Tabs defaultValue="captions">
            <TabList aria-label="AI tools">
              <Tab value="captions">Captions</Tab>
              <Tab value="hashtags">Hashtags</Tab>
              <Tab value="rewrite">Rewrite</Tab>
              <Tab value="campaign" disabled>
                Campaign
              </Tab>
            </TabList>
            <TabPanel value="captions">Caption tool content.</TabPanel>
            <TabPanel value="hashtags">Hashtag tool content.</TabPanel>
            <TabPanel value="rewrite">Rewrite tool content.</TabPanel>
            <TabPanel value="campaign">Campaign tool content.</TabPanel>
          </Tabs>
        </Section>

        <Section title="Toast">
          <ToastDemo />
        </Section>

        <Section title="FilterBar, Table and Pagination">
          <FilterBar
            label="Filter posts"
            actions={
              <Button variant="ghost" size="sm">
                Clear filters
              </Button>
            }
          >
            <div className="relative w-full sm:w-64">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
              />
              <Input type="search" aria-label="Search posts" placeholder="Search posts" className="pl-9" />
            </div>
            <Select aria-label="Status" className="w-auto" defaultValue="">
              <option value="">All statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="published">Published</option>
            </Select>
          </FilterBar>
          <TableDemo />
        </Section>

        <Section title="Loading: Skeleton, Spinner and ProgressBar">
          <div aria-busy="true" className="flex max-w-sm items-center gap-3">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <Row>
            <Spinner size="sm" />
            <Spinner />
            <Spinner size="lg" label="Loading analytics" />
          </Row>
          <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
            <ProgressBar label="Uploading video" value={42} />
            <ProgressBar label="Posts this month" value={90} max={100} valueText="90 of 100" variant="warning" />
            <ProgressBar label="Connected accounts" value={5} max={5} valueText="5 of 5" variant="danger" />
            <ProgressBar label="Preparing upload" value={null} />
          </div>
        </Section>

        <Section title="EmptyState and ErrorState">
          <div className="grid gap-6 md:grid-cols-2">
            <EmptyState
              icon={<Inbox />}
              as="h3"
              title="No posts yet"
              description="Create your first post to see it here."
              action={<Button variant="primary">Create post</Button>}
            />
            {showError ? (
              <ErrorState
                as="h3"
                message="The posts could not be loaded. Check your connection and try again."
                digest="1234567890"
                onRetry={() => setShowError(false)}
              />
            ) : (
              <EmptyState
                as="h3"
                title="Retried"
                description="The error state called its retry handler."
                action={<Button onClick={() => setShowError(true)}>Show the error again</Button>}
              />
            )}
          </div>
        </Section>
      </main>
    </ToastProvider>
  );
}
