# SocialFlow AI — UI/UX Guidelines

> Part of the SocialFlow AI blueprint. Read `PROJECT_CREATION_BLUEPRINT.md` first.
> Research date: 2026-11-28. Styling is **Tailwind CSS v4 only**.

## 1. Design principles

| Principle | What it means in practice |
|---|---|
| Calm, dense, fast | Like Linear and Notion: little decoration, strong hierarchy, information visible without extra clicks. |
| One primary action per screen | Each page has one filled (primary) button. Everything else is secondary or ghost. |
| Honest about platform limits | If a platform cannot do something (for example Pinterest comments), the UI says so and disables the control with a reason. It never shows a control that silently fails. |
| Status is always visible | Every post, account, and automation shows its state with a badge (colour **and** text, never colour alone). |
| Keyboard first | Every action is reachable by keyboard. Focus is always visible. |
| Server first | Pages render on the server. Client components are used only for interaction. |

Design references: Linear (navigation, density, shortcuts), Notion (calm surfaces, empty states), Buffer and Later (composer, calendar, per-platform preview), Hootsuite (inbox streams).

## 2. Styling rules (binding)

1. Tailwind CSS v4 utilities are the only styling method.
2. No Bootstrap, Material UI, Chakra UI, Ant Design, or any component framework.
3. No `tailwind.config.js`. Tokens are defined in `src/app/globals.css` with `@theme` (Tailwind v4 is CSS-first).
4. No CSS Modules. No custom CSS files other than `globals.css`. If a rule cannot be expressed with utilities (for example a keyframe), add it to `globals.css` with a one-line comment that says why.
5. Use the v4 utility names. Common renames from v3: `shadow-sm`→`shadow-xs`, `shadow`→`shadow-sm`, `rounded-sm`→`rounded-xs`, `rounded`→`rounded-sm`, `outline-none`→`outline-hidden`, `ring`→`ring-3`. Opacity utilities are gone; write `bg-black/50`.
6. Never use raw hex colours or raw palette classes (`bg-blue-600`) in components. Use semantic tokens (`bg-primary`, `text-muted`).
7. Class composition uses one small helper, `cn()` in `src/lib/utils/cn.ts` (built on `clsx` + `tailwind-merge`). These are class-string utilities, not UI libraries.

### Approved small dependencies

| Package | Why it is allowed |
|---|---|
| `clsx`, `tailwind-merge` | Join and de-duplicate Tailwind class strings. No styles of their own. |
| `lucide-react` | Icon set only (SVG). Tree-shaken, styled with Tailwind classes. |

Nothing else is approved for UI. Dialogs, dropdowns, tabs, toasts, the calendar and charts are built in-house (sections 6 and 9). If a later phase proves an in-house chart is too costly, **Recharts** is the single pre-approved exception and the reason must be recorded in `PROJECT_ARCHITECTURE.md` (decision log).

## 3. Design tokens

All tokens live in `src/app/globals.css`.

```css
@import "tailwindcss";

/* Class-based dark mode: <html class="dark"> */
@custom-variant dark (&:where(.dark, .dark *));

/* 1. Raw values that change per theme */
:root {
  --bg: oklch(0.99 0.002 260);
  --surface: oklch(1 0 0);
  --surface-2: oklch(0.975 0.003 260);
  --border: oklch(0.92 0.005 260);
  --border-strong: oklch(0.85 0.008 260);
  --text: oklch(0.21 0.02 265);
  --text-muted: oklch(0.50 0.02 262);
  --text-subtle: oklch(0.65 0.015 262);
  --primary: oklch(0.55 0.21 275);
  --primary-hover: oklch(0.49 0.21 275);
  --primary-fg: oklch(0.99 0 0);
  --primary-soft: oklch(0.95 0.035 275);
  --success: oklch(0.60 0.15 155);
  --success-soft: oklch(0.95 0.045 155);
  --warning: oklch(0.72 0.15 75);
  --warning-soft: oklch(0.96 0.05 85);
  --danger: oklch(0.58 0.21 25);
  --danger-soft: oklch(0.95 0.035 25);
  --info: oklch(0.60 0.14 240);
  --info-soft: oklch(0.95 0.03 240);
  --ring: oklch(0.55 0.21 275 / 0.45);
}

.dark {
  --bg: oklch(0.16 0.01 265);
  --surface: oklch(0.20 0.012 265);
  --surface-2: oklch(0.24 0.014 265);
  --border: oklch(0.29 0.014 265);
  --border-strong: oklch(0.37 0.016 265);
  --text: oklch(0.95 0.005 265);
  --text-muted: oklch(0.72 0.015 262);
  --text-subtle: oklch(0.58 0.015 262);
  --primary: oklch(0.68 0.17 275);
  --primary-hover: oklch(0.74 0.15 275);
  --primary-fg: oklch(0.16 0.01 265);
  --primary-soft: oklch(0.30 0.07 275);
  --success: oklch(0.72 0.15 155);
  --success-soft: oklch(0.28 0.05 155);
  --warning: oklch(0.80 0.14 80);
  --warning-soft: oklch(0.30 0.05 80);
  --danger: oklch(0.70 0.18 25);
  --danger-soft: oklch(0.29 0.07 25);
  --info: oklch(0.72 0.12 240);
  --info-soft: oklch(0.28 0.05 240);
  --ring: oklch(0.68 0.17 275 / 0.5);
}

/* 2. Map raw values to Tailwind utilities.
   "inline" is required because these tokens point at other variables. */
@theme inline {
  --color-bg: var(--bg);
  --color-surface: var(--surface);
  --color-surface-2: var(--surface-2);
  --color-border: var(--border);
  --color-border-strong: var(--border-strong);
  --color-text: var(--text);
  --color-muted: var(--text-muted);
  --color-subtle: var(--text-subtle);
  --color-primary: var(--primary);
  --color-primary-hover: var(--primary-hover);
  --color-primary-fg: var(--primary-fg);
  --color-primary-soft: var(--primary-soft);
  --color-success: var(--success);
  --color-success-soft: var(--success-soft);
  --color-warning: var(--warning);
  --color-warning-soft: var(--warning-soft);
  --color-danger: var(--danger);
  --color-danger-soft: var(--danger-soft);
  --color-info: var(--info);
  --color-info-soft: var(--info-soft);
  --color-ring: var(--ring);

  --font-sans: var(--font-inter), ui-sans-serif, system-ui, sans-serif;
  --font-mono: var(--font-jetbrains-mono), ui-monospace, monospace;
}

/* 3. Static tokens */
@theme {
  --radius-control: 0.5rem;   /* buttons, inputs */
  --radius-card: 0.75rem;     /* cards, panels */
  --radius-dialog: 1rem;      /* dialogs */

  --shadow-card: 0 1px 2px oklch(0 0 0 / 0.05);
  --shadow-popover: 0 8px 24px oklch(0 0 0 / 0.12);
  --shadow-dialog: 0 24px 64px oklch(0 0 0 / 0.22);

  --breakpoint-3xl: 120rem;
}
```

The OKLCH values above are a starting palette. Before Phase 1 is accepted, every text/background pair must be measured and must meet WCAG 2.2 AA (4.5:1 for body text, 3:1 for large text and UI borders that carry meaning). Adjust lightness values if a pair fails; do not ship unmeasured.

### 3.1 Colour usage

| Token class | Use |
|---|---|
| `bg-bg` | App background |
| `bg-surface` | Cards, sidebar, header, dialogs |
| `bg-surface-2` | Hover rows, table header, input background in dark mode |
| `border-border` | Default borders. **Always write the colour**: in Tailwind v4 the default border colour is `currentColor`. |
| `text-text` / `text-muted` / `text-subtle` | Primary / secondary / hint text |
| `bg-primary text-primary-fg` | Primary button, active nav marker |
| `bg-*-soft text-*` | Badges and inline alerts for success, warning, danger, info |

Platform brand colours (Instagram, Facebook, and so on) are used only inside the platform icon chip, never for buttons or text.

### 3.2 Typography

Fonts load through `next/font/google` in the root layout and are exposed as CSS variables (`--font-inter`, `--font-jetbrains-mono`).

| Role | Classes |
|---|---|
| Page title | `text-2xl font-semibold tracking-tight` |
| Section title | `text-lg font-semibold` |
| Card title | `text-sm font-medium` |
| Body | `text-sm` (14px is the base size of the app) |
| Small / meta | `text-xs text-muted` |
| Metric number | `text-3xl font-semibold tabular-nums` |
| Code / IDs | `font-mono text-xs` |

### 3.3 Spacing, borders, radius, shadows

- Spacing uses the default Tailwind scale. Standard steps: `gap-2` inside controls, `gap-4` inside cards, `gap-6` between cards, `p-4` card padding on mobile, `p-6` on desktop.
- Page container: `mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8`.
- Borders are 1px, `border-border`. Dividers use `divide-border`.
- Radius: `rounded-control`, `rounded-card`, `rounded-dialog`, and `rounded-full` for avatars and badges.
- Shadows: flat by default. `shadow-card` on raised cards, `shadow-popover` on menus, `shadow-dialog` on dialogs. Dark mode relies on borders more than shadows.

### 3.4 Breakpoints

Tailwind defaults plus one custom step.

| Name | Min width | Layout change |
|---|---|---|
| (base) | 0 | Single column, bottom tab bar, sidebar hidden |
| `sm` | 640px | Two-column forms |
| `md` | 768px | Sidebar as an overlay drawer, tables instead of card lists |
| `lg` | 1024px | Fixed sidebar (collapsible), composer shows live preview side by side |
| `xl` | 1280px | Dashboard uses a 12-column widget grid |
| `2xl` | 1536px | Wider content, max container width |
| `3xl` | 1920px | Extra analytics columns |

Browser support follows Tailwind v4: Chrome 111+, Safari 16.4+, Firefox 128+.

## 4. Light and dark themes

- Strategy: class on `<html>` (`class="dark"`), enabled by `@custom-variant dark` above.
- User choice: `light`, `dark`, or `system`. Stored in `profiles.theme` and mirrored to a `theme` cookie.
- The root layout (a Server Component) reads the cookie with `await cookies()` and sets the class on `<html>` so the first paint is correct. For `system`, a tiny inline script in `<head>` adds `dark` when `prefers-color-scheme: dark` matches. This avoids a flash of the wrong theme.
- Components almost never need `dark:` variants because semantic tokens switch automatically. Use `dark:` only for real exceptions (for example an image that needs inverting).

## 5. Application shell

```
┌───────────────────────────────────────────────────────────────────────┐
│ Sidebar (w-64 / w-16 collapsed) │ Header (h-14)                        │
│                                 │ [☰] Page title     [⌘K] [🔔] [avatar]│
│ [Workspace switcher ▾]          ├──────────────────────────────────────┤
│                                 │                                      │
│  Dashboard                      │  Page content                        │
│  Create                         │  (max-w-7xl, scrolls independently)  │
│  Calendar                       │                                      │
│  Posts                          │                                      │
│  ── Engage ──                   │                                      │
│  Inbox            (3)           │                                      │
│  Comments         (12)          │                                      │
│  ── Grow ──                     │                                      │
│  AI Studio                      │                                      │
│  Automations                    │                                      │
│  Analytics                      │                                      │
│  Predictions                    │                                      │
│  ── Manage ──                   │                                      │
│  Media                          │                                      │
│  Accounts                       │                                      │
│  Team                           │                                      │
│  Settings                       │                                      │
│                                 │                                      │
│ [Plan usage bar]                │                                      │
└───────────────────────────────────────────────────────────────────────┘
```

**Sidebar**
- Fixed at `lg` and above, collapsible to icons only (state saved in a cookie so the server renders the right width).
- Below `lg` it becomes a drawer opened from the header menu button. The drawer traps focus and closes on `Esc`.
- Active item: `bg-primary-soft text-primary` plus `aria-current="page"`.
- Items the current role cannot use are hidden, not disabled (see role matrix in `SECURITY_ARCHITECTURE.md`).
- Workspace switcher at the top: current workspace name and logo, list of memberships, "Create workspace".

**Header**
- Left: drawer button (mobile), page title or breadcrumb.
- Right: command palette trigger (`Ctrl/⌘ K`), notifications bell with unread count, user menu (profile, theme, sign out).

**Mobile (below `md`)**
- Bottom tab bar with five items: Dashboard, Calendar, Create (centre, primary), Inbox, More. "More" opens the drawer.

## 6. Component library

All components live in `src/components/ui/` and are built in-house with Tailwind. Each one accepts `className` and merges it with `cn()`.

| Component | Notes |
|---|---|
| `Button` | Variants: `primary`, `secondary`, `ghost`, `danger`, `link`. Sizes: `sm` (h-8), `md` (h-9), `lg` (h-10). Props: `loading` (shows spinner, sets `aria-busy`, disables). Add `cursor-pointer` explicitly (v4 buttons default to `cursor: default`). |
| `IconButton` | Square button. `aria-label` is required by the type. |
| `Input`, `Textarea`, `Select`, `Checkbox`, `Radio`, `Switch` | Native elements, styled. `Select` is the native `<select>` for simple lists. |
| `Field` | Wraps a control with `<label>`, hint, and error text. Links them with `htmlFor`, `aria-describedby`, `aria-invalid`. |
| `Card` | `rounded-card border border-border bg-surface`. Parts: `CardHeader`, `CardTitle`, `CardContent`, `CardFooter`. |
| `Badge` | Variants: `neutral`, `success`, `warning`, `danger`, `info`, `primary`. Always contains text. |
| `StatusBadge` | Maps a domain status to a `Badge` (section 7). The single place where status → colour is decided. |
| `Avatar`, `PlatformIcon`, `AccountChip` | `AccountChip` = avatar + platform icon + handle. |
| `Dialog` | Built on the native `<dialog>` element with `showModal()`: focus trap, `Esc` to close and top layer come from the browser. Sizes `sm`, `md`, `lg`. |
| `ConfirmDialog` | For destructive actions. States the consequence in plain words. Danger button is not the default focus. |
| `Drawer` | Side panel variant of `Dialog` (post details, comment thread). |
| `DropdownMenu` | In-house: `role="menu"`, arrow keys, `Home`/`End`, type-ahead, closes on `Esc` and outside click. |
| `Combobox` | Searchable select (accounts, timezones, hashtags). `role="combobox"` + `listbox`. |
| `Tabs` | `role="tablist"`, arrow-key navigation. For page-level tabs prefer URL-driven tabs (links with `aria-current`) so the state is shareable and server-rendered. |
| `Tooltip` | Hover and focus. Never the only way to learn something essential. |
| `Toast` | Region with `aria-live="polite"`; errors use `role="alert"`. Auto-dismiss after 5s, except errors. |
| `Table` | Sticky header, sortable columns (`aria-sort`), row selection, bulk action bar. Below `md` rows become stacked cards. |
| `Pagination` | Cursor-based "Previous / Next". No page-number jumps on large lists. |
| `Skeleton` | `animate-pulse bg-surface-2`. Shaped like the content it replaces. |
| `EmptyState` | Icon, title, one sentence, one primary action. |
| `ErrorState` | Message, "Try again" button, support reference (error digest). |
| `Spinner`, `ProgressBar` | `ProgressBar` used for uploads and plan usage. |
| `DateTimePicker` | Date grid + time input + timezone label. In-house. Always shows the timezone. |
| `CommandPalette` | `Ctrl/⌘ K`. Navigate, create post, switch workspace. |

Shared composites live in `src/components/shared/`: `PageHeader` (title, description, actions), `FilterBar`, `PlatformFilter`, `DateRangePicker`, `PermissionGate` (hides children when the role lacks a permission — UI convenience only; the server always re-checks).

## 7. Status vocabulary

One mapping, used everywhere through `StatusBadge`.

| Domain | Status | Badge |
|---|---|---|
| Post | `draft` | neutral |
| Post | `pending_approval` | warning |
| Post | `approved` | info |
| Post | `scheduled` | primary |
| Post | `publishing` | info (with spinner) |
| Post | `published` | success |
| Post | `partially_published` | warning |
| Post | `failed` | danger |
| Post | `cancelled` | neutral |
| Social account | `active` | success |
| Social account | `expiring_soon` | warning |
| Social account | `needs_reauth` | danger |
| Social account | `disconnected` | neutral |
| Automation | `active` / `paused` / `error` | success / neutral / danger |
| AI reply suggestion | `pending_approval` / `approved` / `sent` / `rejected` | warning / info / success / neutral |

## 8. States every page must implement

| State | Rule |
|---|---|
| Loading | Each route segment has `loading.tsx` with skeletons shaped like the page. Slow widgets sit in their own `<Suspense>` boundary so the rest of the page shows first. |
| Empty | `EmptyState` with a clear next action. Example (Posts): "No posts yet. Create your first post." |
| Error | Each route segment has `error.tsx` (client component) with "Try again". Root has `global-error.tsx`. Never show a stack trace. |
| Partial failure | When one platform fails and others succeed, show per-platform results, not one generic error. |
| No permission | A dedicated "You do not have access" panel that names the role needed. |
| Limit reached | Inline banner that names the limit and the plan that raises it. |
| Not supported | Disabled control with a tooltip and a "Why?" link to the platform limits page. |
| Offline / pending | Buttons show `loading` while a Server Action runs (`useActionState` pending flag or `useFormStatus`). Use `useOptimistic` only for low-risk actions such as marking a comment as read. |

## 9. Charts

Charts are built in-house as small SVG React components in `src/components/charts/`. No chart library is installed at the start.

| Component | Use |
|---|---|
| `LineChart` | Trends over time (impressions, followers, engagement rate) |
| `BarChart` | Comparison by platform, by weekday, by post type |
| `StackedBarChart` | Engagement split (likes, comments, shares) |
| `DonutChart` | Share by platform |
| `Sparkline` | Inline trend in stat cards |
| `Heatmap` | Best time to post (7 × 24 grid) |

Rules:
- Colours come from tokens (`--chart-1` … `--chart-6`, added to the token file in Phase 11), chosen to stay distinguishable for colour-blind users.
- Every chart has a visible title, axis labels, and a "View as table" toggle that renders the same data in a real `<table>`.
- Hover and keyboard focus show the exact value. Numbers use `tabular-nums`.
- Empty data shows `EmptyState`, never a blank axis.
- Predicted values are drawn with a dashed line and labelled "Estimate", with the confidence range shaded. Real and estimated data are never drawn in the same style.

## 10. Page layouts

Each page uses `PageHeader` followed by the content described here.

Workspace pages live under `/w/[workspaceSlug]`. The table shows the short form: `/dashboard` means `/w/[workspaceSlug]/dashboard`. Marketing, auth, `/onboarding` and `/workspaces` routes have no workspace prefix.

| Route | Layout |
|---|---|
| `/` (marketing) | Hero, feature grid, platform logos with honest capability notes, pricing teaser, footer. |
| `/pricing`, `/features` | Plan cards; feature sections. |
| `/login`, `/register`, `/forgot-password`, `/reset-password` | Centred card (`max-w-sm`), logo above, one form, link to the sibling page below. OAuth buttons appear only if that provider is configured. |
| `/onboarding` | Three steps: create workspace → choose timezone → connect first account (skippable). |
| `/dashboard` | Row of 4 stat cards (scheduled, published this week, engagement, unread inbox). Then a 2/3 + 1/3 grid: "Upcoming posts" and "Recent performance" on the left; "Account health", "Needs attention" (failed posts, expiring tokens, approvals) on the right. |
| `/accounts` | Grid of account cards: avatar, platform, handle, status badge, token expiry, last sync, actions (Reconnect, Disconnect). "Connect account" opens a platform picker that shows requirements for each platform before the OAuth redirect. |
| `/create` and `/posts/[postId]/edit` | Two columns at `lg`. Left: account selector, editor, media picker, per-platform tabs for variants, AI assistant panel, validation list. Right: live preview per platform. Sticky footer: Save draft · Schedule · Publish now (or Submit for approval). |
| `/calendar` | Month / week / list toggle, timezone label, filters by account and status. Posts appear as chips with platform icon and status colour. Drag to reschedule (with keyboard alternative: "Reschedule" in the chip menu). Click opens a drawer. |
| `/posts` | Status tabs (All, Drafts, Scheduled, Published, Failed, Needs approval), filter bar, table, bulk actions. |
| `/posts/[postId]` | Post summary, per-platform targets with status and link to the live post, publishing attempt history, metrics. |
| `/inbox` | Three panes at `lg`: conversation list · message thread · contact and context panel. Reply box shows the messaging-window state (for example "Reply window closes in 3h"). Below `lg`: list → thread navigation. |
| `/comments` | Filter bar (account, sentiment, status), list of comments grouped by post, reply drawer with AI suggestion and approval controls. |
| `/ai-studio` | Tool tabs: Captions, Hashtags, Rewrite, Repurpose, Ideas, Campaign. Each tool: input form on the left, results on the right with "Use in composer". |
| `/automations` | List of workflows with status and last run. Builder page: trigger → conditions → actions as a vertical step list (form-based, no canvas library). Run history tab. |
| `/analytics` | Date range and account filter, KPI row, trend chart, platform comparison, top posts table, export button. |
| `/predictions` | Best-time heatmap, prediction for a draft, and a **model quality panel** that shows sample size and measured error. If there is not enough history, it says so instead of showing numbers. |
| `/media` | Folder tree and tag filter, grid of assets, upload dropzone, details drawer (dimensions, size, where used). |
| `/team` | Members table with role selector, pending invitations, "Invite member" dialog. |
| `/settings/*` | Left sub-navigation: Profile, Workspace, Notifications, Billing, Security, Audit log. |
| `/notifications` | Full list with filters; the bell shows the latest ten. |

## 11. Key user journeys

**A. First run**
1. Register → verify email → land on `/onboarding`.
2. Create workspace (name, timezone auto-detected and editable).
3. Connect first account: pick platform → read requirements → OAuth → return to `/accounts` with a success toast. If the platform returns several pages or channels, choose which to add.
4. Dashboard shows a short checklist until the first post is scheduled.

**B. Create and schedule a post**
1. `/create` → choose accounts.
2. Write text; optionally ask AI for a caption or hashtags (result is inserted as editable text).
3. Add media from the library or upload.
4. Review per-platform tabs. Validation runs live (character limits, media rules, missing required fields).
5. Choose "Schedule" → pick date and time (timezone shown) → confirm.
6. Post appears on the calendar as `scheduled`. Members with the `editor` role and approval turned on see "Submit for approval" instead.

**C. Publishing failure**
1. A target fails → notification "Post failed on LinkedIn: token expired".
2. Notification opens `/posts/[postId]` with the attempt history and a plain-language reason.
3. User fixes the cause (for example reconnects the account) → "Retry" on that target only.

**D. Reply to a comment with AI help**
1. `/comments` → open a comment.
2. "Suggest reply" → AI draft appears in the reply box, marked as a suggestion.
3. User edits and sends, or (in an automation) the draft waits in the approval queue until someone with permission approves it.

**E. Reconnect an account**
1. Banner on every page: "Instagram @brand needs to be reconnected".
2. Click → OAuth → return. Scheduled posts for that account that were paused resume.

## 12. Accessibility requirements (WCAG 2.2 AA)

- Semantic HTML first: `<button>`, `<a>`, `<nav>`, `<main>`, `<table>`, `<dialog>`, `<label>`.
- One `<h1>` per page; headings do not skip levels.
- Focus ring on every interactive element: `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`.
- Minimum target size 24×24 CSS px; primary touch targets 44×44 on mobile.
- "Skip to content" link as the first focusable element.
- Colour is never the only signal (status badges have text; charts have labels).
- Motion is short (150–200ms) and wrapped in `motion-safe:`; nothing essential depends on animation.
- Forms: visible labels, errors as text linked with `aria-describedby`, error summary focused after a failed submit.
- Drag-and-drop always has a non-drag alternative.
- Images in previews and the media library carry alt text; the composer asks for alt text where the platform supports it.

## 13. Content and tone

- Sentence case for all UI text. Short, plain sentences.
- Buttons use verbs: "Schedule post", "Connect account", "Retry".
- Errors say what happened and what to do next. Example: "Instagram rejected this video because it is longer than the allowed length. Shorten it and try again."
- Dates and times are always shown in the workspace timezone with the zone name visible on scheduling screens.
- Numbers are formatted with `Intl.NumberFormat`; large numbers are compacted (12.4K) with the exact value in a tooltip.
