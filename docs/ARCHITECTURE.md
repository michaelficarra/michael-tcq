# TCQ — Architecture Design Document

This document describes the technical architecture for TCQ, a real-time meeting discussion queue application. All decisions are guided by the constraints that the application will serve at most ~50 concurrent users, should be easy to run locally for development, and should use common, well-understood technologies.

## Overview

TCQ is a monolithic Node.js application that serves a single-page React frontend and handles real-time communication via Socket.IO. Meeting state is held in memory on the server and periodically synchronised to Google Cloud Firestore for persistence across restarts. Firestore also stores user sessions.

```
┌─────────────────────────────────────────────────┐
│                    Client                        │
│  React SPA (served as static files by Express)   │
│                                                  │
│  ┌──────────────┐    ┌───────────────────────┐   │
│  │ HTTP (fetch)  │    │ Socket.IO Client      │   │
│  │ - OAuth flow  │    │ - Join meeting room   │   │
│  │ - Create mtg  │    │ - Send actions        │   │
│  │ - Get user    │    │ - Receive broadcasts  │   │
│  └──────┬───────┘    └──────────┬────────────┘   │
└─────────┼───────────────────────┼────────────────┘
          │                       │
          │       HTTPS / WSS     │
          │                       │
┌─────────┼───────────────────────┼────────────────┐
│         │        Server         │                 │
│  ┌──────▼───────┐    ┌──────────▼────────────┐   │
│  │ Express      │    │ Socket.IO Server      │   │
│  │ - REST routes│    │ - Room per meeting    │   │
│  │ - Sessions   │    │ - Auth via session    │   │
│  │ - Static     │    │ - Validate & mutate   │   │
│  │   files      │    │ - Broadcast state     │   │
│  └──────┬───────┘    └──────────┬────────────┘   │
│         │                       │                 │
│  ┌──────▼───────────────────────▼────────────┐   │
│  │           In-Memory Meeting State          │   │
│  │         Map<meetingId, MeetingState>        │   │
│  └──────────────────┬─────────────────────────┘   │
│                     │ periodic sync                │
│  ┌──────────────────▼─────────────────────────┐   │
│  │    Firestore (meeting state + sessions)     │   │
│  └────────────────────────────────────────────┘   │
└───────────────────────────────────────────────────┘
```

## Repository Structure

A single repository using npm workspaces with three packages:

```
tcq/
├── package.json                 # Workspace root
├── Dockerfile
├── packages/
│   ├── shared/                  # Code and types shared by client and server
│   │   └── src/
│   │       ├── types.ts         # MeetingState, User, QueueEntry, PollOption, etc.
│   │       ├── messages.ts      # Socket.IO event definitions and their Zod schemas
│   │       ├── applyDelta.ts    # Applies a delta event to a MeetingState
│   │       ├── limits.ts        # Maximum sizes of client input
│   │       ├── markdown.ts      # Markdown subset, validators, and sanitisers
│   │       ├── remarkQuickAutolinks.ts  # Parser plugin that finds bare URLs in linear time
│   │       ├── eom.ts           # EOM marker parsing
│   │       ├── migrate.ts       # Upgrades data persisted before multiple providers
│   │       ├── constants.ts     # Queue entry types, default poll options
│   │       └── helpers.ts       # Shared utilities (userKey, queue ordering rules)
│   ├── client/                  # React + Vite frontend
│   │   └── src/
│   │       ├── App.tsx
│   │       ├── assets/help/     # The Help tab's pictures, from scripts/screenshots
│   │       ├── contexts/        # MeetingContext, AuthContext, PreferencesContext, etc.
│   │       ├── components/      # NavBar, AgendaPanel, QueuePanel, HelpPanel, etc.
│   │       ├── hooks/           # useSocketConnection, useNativeDialog, usePopover, etc.
│   │       ├── lib/             # Pure helpers: queue layout, time formatting, etc.
│   │       └── pages/           # HomePage, MeetingPage, LoginPage
│   └── server/                  # Express + Socket.IO backend
│       └── src/
│           ├── index.ts         # Server entry point, store selection
│           ├── routes.ts        # REST routes under /api
│           ├── meetingPreview.ts # What a meeting's link shows before signing in
│           ├── auth.ts          # Generic OAuth routes (/auth/:providerId)
│           ├── auth/            # AuthenticationProvider interface, registry, GitHub + ORCID + Discord + Google + Microsoft impls
│           ├── meetings.ts      # MeetingManager class and mutations
│           ├── socket.ts        # Socket.IO event handlers
│           ├── parseAgenda.ts   # TC39 agenda markdown parser
│           ├── agendaParser.ts  # Runs that parser on a worker thread, with a time limit
│           ├── resolveUser.ts   # Resolves typed names and picked accounts to users
│           ├── githubDirectory.ts # GitHub username autocomplete directory
│           ├── rateLimit.ts     # Per-user and per-address rate limiter
│           ├── publicFetch.ts   # Fetches user-supplied URLs from public hosts only
│           ├── logger.ts        # Structured JSON logging
│           ├── meetingId.ts     # Word-based ID generation (human-id)
│           ├── store.ts         # MeetingStore interface
│           ├── fileStore.ts     # File-backed store (local dev)
│           ├── firestoreStore.ts # Firestore-backed store (production)
│           ├── mockAuth.ts      # Mock auth for development
│           └── requireAuth.ts   # Auth middleware for API routes
├── e2e/                         # Playwright end-to-end tests
├── scripts/
│   ├── seed-meeting.mjs         # Populate a meeting with sample data
│   ├── regenerate-screenshots.mjs # Regenerate the README screenshots and Help pictures
│   ├── screenshots/             # One Playwright script per README screenshot or set of Help pictures
│   ├── load-test/               # Load-test harness
│   ├── setup.sh                 # Provision GCP and apply configuration changes
│   ├── deploy.sh                # Deploy a commit on main to the Compute Engine VM
│   └── lib/common.sh            # Helpers shared by setup.sh and deploy.sh
└── docs/                        # PRD, Architecture, Contributing, Testing, Deployment
```

**Why a monorepo?** The primary motivation is the `shared` package. The type definitions for meeting state, queue entries, and Socket.IO event payloads must be identical on client and server. With npm workspaces, both sides import from `@tcq/shared` and get compile-time type checking across the boundary.

**Why npm workspaces over alternatives?** npm workspaces is built into npm — no additional tooling is required. Turborepo, Nx, and Lerna add complexity that is not justified for a three-package repository. A root-level `npm run dev` script uses `concurrently` to start both the Vite dev server and the Express server.

## Frontend

### Framework: React with Vite

React is the most widely known frontend framework, which maximises the pool of potential contributors. The ecosystem for the specific things TCQ needs — drag-and-drop reordering (for agenda items and queue entries), accessible form components, and WebSocket integration patterns — is most mature in React.

Vite provides fast dev server startup, hot module replacement, and a straightforward production build.

**Alternatives considered:**

- **Vue** — A solid choice with a good reactivity model, but a smaller contributor pool. No meaningful advantage for this use case over React.
- **Svelte** — Excellent developer experience and small bundles, but the ecosystem for drag-and-drop libraries is thinner. Bundle size is irrelevant at 50 users.
- **SolidJS** — Best raw performance, but the smallest ecosystem and community. Would raise the contribution barrier without providing any practical benefit at this scale.

### Styling: Tailwind CSS

The application has a simple visual design: text, badges, buttons, and lists. Tailwind CSS avoids the need for a component library while keeping styles co-located and easy to iterate on. It adds no runtime overhead.

Two things are exceptions to co-location. The first is the focus ring: components don't style focus themselves. `index.css` defines it once, as a `focus-ring` utility (a 2px outline in `--tcq-focus-ring`, teal-700 or, in the dark palette, teal-500, set 2px clear of the control), and applies it to every `:focus-visible` element from `@layer base`, so a button, a text field, and a poll option all show focus alike. It is an `outline` rather than a `ring-*` `box-shadow` because forced-colours mode keeps outlines and drops shadows. Being in the base layer lets a utility adjust it where a control needs to: menu items and controls flush against a clipping edge inset it, a control whose box the nav would clip has an inner element draw it (`group-focus-visible:focus-ring`), and the button on the amber new-version banner, where teal barely shows, draws it in the text colour (`outline-current`).

The second is the dark palette. Components choose a stop for each dark style, as in `dark:bg-stone-800`, but `index.css` decides what the stops are: Tailwind's utilities read their colours from `--color-*` variables, which `index.css` redefines under `.dark` for every ramp the client uses. The dark theme's colours therefore change in one place, without touching a component, while the light theme keeps Tailwind's own, plus 1 grey that Tailwind lacks: `field`, for the borders of text fields and selects (`border-field`), which `index.css` defines for both themes. Under `.dark`, `stone` names the dark palette's near-neutral grey rather than Tailwind's stone.

**Alternatives considered:**

- **Component libraries (MUI, Chakra, Mantine)** — Bring opinionated visual design and large bundle sizes. The app's UI is simple enough that these would add more friction than value.
- **CSS Modules / vanilla CSS** — Viable, but Tailwind's utility classes are faster to work with for a small team and produce more consistent output.

### State Management: React Context + useReducer

The server is the single source of truth for meeting state. The client receives the full state when it joins and a typed delta for each change after that (see **Message Architecture**), so a single `MeetingContext`, with a reducer that applies them, is sufficient.

No external state library (Redux, Zustand, Jotai) is needed. The state shape is small and well-defined, and there is only one source of state updates (the server).

The one place the client doesn't wait for the server is a drag reorder. It applies a dropped agenda row or queue entry at once (`optimisticAgendaReorder`, `optimisticQueueReorder`), so the row stays where it was let go rather than jumping back while the server's `agenda:reordered` or `queue:reordered` delta is in flight; that delta, which carries the whole new order, then confirms it. If the server refuses the move, because the agenda or the queue changed or the mover stopped being a chair in the meantime, it answers with the full `state` as well as the error, which puts the entry back.

`MeetingState` is grouped into domain subobjects: `queue` (entries, ordering, closed flag), `current` (agenda item, speaker, topic, topic-group accumulator), `poll` (present when a poll is running), `pollRequests` (participant-proposed polls awaiting chair approval; absent rather than empty when there are none — unlike the rest of `MeetingState` it is viewer-specific: snapshots include only the requests the viewer may see, and the `poll:requested` / `poll:requestRemoved` events are unversioned and sent only to chairs and the requester), and `operational` (the delta version, advancement attribution, the last connection and activity times, and the peak number of concurrent connections). Alongside them sit the durable top-level fields: `title` (the meeting's ID until a chair names it; meetings saved before titles existed are given their ID when restored), `users`, `participantIds`, `chairIds`, `agenda`, `prologue`, and `epilogue`. The log is kept apart from it (see **Meeting Log**). The current speaker is a first-class struct on `current.speaker` rather than a reference into the queue entries map.

`current.startedAt` is the lifecycle marker for "the meeting has been advanced at least once". It's stamped the first time `nextAgendaItem` advances, and is **never cleared** — so when the chair advances past the final agenda item the meeting enters a **past-final** state (`current.agendaItemId` becomes undefined again while `current.startedAt` remains set). `current` alone distinguishes 3 states: pre-start (`startedAt` and `agendaItemId` both undefined), in-progress (`agendaItemId` set), and past-final (only `startedAt` set). Past-final is what enables conclusions to be recorded for the final item via the same advance dialog, and it's the signal `addAgendaItem` checks to auto-activate a newly added item rather than waiting for a separate Start Meeting click. The field is backfilled on `MeetingManager.restore` from the `meeting-started` log entry's timestamp for meetings persisted before the field existed. Queue-entry admission keys off these states: `meetingNotRunningReason` (in `@tcq/shared`) returns a reason string in the pre-start and past-final states, and both the `queue:add`, `queue:edit`, `queue:reorder`, and `queue:restore` handlers and the client's button-disabling logic consult it to allow only Points of Order there. `queueBlockReason`, beside it, adds the closed queue, which binds everyone but chairs: `queue:add` and new poll requests are refused by it on the server, and the client shows its reason in place of the buttons it rules out.

The `agenda` field is an ordered list of `AgendaEntry`s — a discriminated union on `kind` (`'item' | 'session'`) of `AgendaItem` (regular items) and `Session` (session headers that group items by capacity). Items and sessions share the same UUID id-space, the same reorder protocol (`agenda:reorder`), and the same way of placing a new entry: `agenda:add` and `session:add` take an optional `afterId` (insert just after that entry, first when it is null, last when it is omitted), which the `agenda:added` delta repeats so that every client inserts in the same place. The server refuses an add after an entry that no longer exists — another chair may have deleted it — rather than guessing where the new entry belongs. Session containment — which items are rendered inside which session, and the run totals behind each session header and capacity bar — is a pure display concern derived on the client from the agenda order and item durations; it is not stored in the meeting state. `AgendaItem.durationMs` is dual-purpose: for items ahead of the current one it holds the chair's estimate; when the chair advances past an item, the server overwrites it with the exact realised elapsed time, and the client labels the value accordingly ("Estimate" vs "Duration"). Chairs enter estimates in whole minutes (the `agenda:add`/`agenda:edit` payloads carry whole minutes, which `MeetingManager` converts), but the field is stored in milliseconds so that a realised duration keeps its exact value: rounding each one would accumulate across a session's items into a phantom overflow. For the same reason, the agenda export writes a completed item's duration as unrounded fractional minutes, which the file import accepts and rounds back to the exact millisecond. The client therefore sums exact values and rounds only for display (`roundToMinutes`), and judges overflow at display precision (`exceedsCapacity`, shared with the server's import slotting) so it never reports a 0m overflow. Meetings persisted before this field existed carry a whole-minute `duration` instead; `MeetingManager.restore` converts it on load and writes the result back.

## Client Mechanisms

Beyond the framework choices above, the client's design lives in a few mechanisms that many components share (overlays built on native dialogs and popovers, toasts, form submission, clipboard feedback, form validation, date-time formatting, and browser notifications), in the layout for phones, and in a few components whose behaviour needs more than the obvious implementation.

### Modals: native `<dialog>` via `useNativeDialog`

Every modal (the PRD's **Dialogs** lists them) is a native modal `<dialog>` opened with `showModal()`, so focus trapping, focus restoration, top-layer stacking, and Esc/back-gesture dismissal come from the platform rather than hand-rolled handlers. The shared `hooks/useNativeDialog` hook owns the lifecycle: it mirrors a React `open` boolean onto `showModal()`/`close()`, bridges platform-driven closes back to an `onClose` callback, and enables light dismiss via `closedby="any"` (with a coordinate-based outside-click fallback for browsers without it, e.g. Safari).

Two subtleties the hook handles: it tracks the `<dialog>` node as state (set by a callback ref) so its listeners attach even when the element mounts later than the hook first runs (e.g. a dialog inside a panel that renders nothing until data loads); and it **gates the dialog's contents** behind a `renderContents` flag that stays true through the exit transition but is otherwise false — a dismissed modal contributes no form controls to the DOM, which keeps its labels/text from colliding with unrelated test queries (Playwright's `getByLabel`/`getByText` match hidden elements). The `.tcq-dialog` class in `index.css` supplies the `::backdrop` tint and the `@starting-style`/`allow-discrete` entry-and-exit animation.

`showModal()` focuses a dialog's first focusable element unless a descendant carries the `autofocus` attribute, which React's `autoFocus` prop never sets; `dialogAutoFocus`, a ref callback, sets it. A dialog built around a field marks that field. A dialog whose first control would be a choice or an action marks its title instead, by spreading `dialogTitleFocus` (`dialogAutoFocus` plus `tabIndex: -1`) onto it, so nothing appears chosen and a stray key does nothing until the first Tab. Contents that mount once the dialog is already open, as the lazily loaded poll setup form does the first time it opens, come too late for `showModal()`'s focusing, so `dialogAutoFocus` focuses such an element itself.

The active poll's dialog opens by itself, when the server's state gains a poll, and each viewer can hide it. `MeetingBody` keeps hiding client-side, as the start time of the poll the viewer hid: the dialog is open while a poll runs whose start time differs, so the next poll opens without any reset. The bar that reopens it (`components/PollSummary`) stays mounted while the dialog is open, so the platform's focus restoration has a live **Vote** to return to. Below Tailwind's `sm` breakpoint, `.tcq-sheet` restyles the same dialog as a sheet along the bottom edge. `hooks/useSheetSwipe` drives its grab handles. It follows a swipe with `window` listeners rather than pointer capture, which would retarget the click of a tap on Hide or Vote. The swipe up on the bar shows the dialog only after the gesture's events, because the `pointerup` that ends it falls outside the dialog and would light-dismiss it the moment it opened.

The active poll's dialog is a flex column of limited height, in which only the options scroll, inside `components/ScrollPane`, so the heading, **Hide**, and the chair's buttons stay put. A second `ScrollPane` holds the poll's topic, whose maximum height keeps a long one from squeezing out the options. `ScrollPane` keeps a scrollbar on screen for as long as its content overflows. Native scrollbars that take up space beside the content already do, and are left as they are. Those that overlay it, as on phones and by default on a Mac with a trackpad, show only during scrolling, and styling them with `::-webkit-scrollbar` would change that only in some browsers: not in Firefox, nor in any browser on iOS. `ScrollPane` tells the two apart by measuring whether the scrollbar narrows the content, and in place of an overlaid one draws its own, with a thumb that can be dragged. The scrolling itself stays native.

The invite-people dialog (`ShareMeetingDialog`) draws its QR code (`QrCode`) as an inline SVG from the module matrix of `lean-qr`, a small, dependency-free encoder, which keeps it crisp at any size without an image round-trip.

### Dropdowns: native `popover` via `usePopover`

The non-modal overlays — the hamburger menu (`UserMenu`), the saved-topics dropdown (`SpeakerControls`), each queue entry's actions menu (`QueueEntryMenu`), the chair dock's Queue menu (`ChairDock`), the agenda's Add item and row menus (`DropdownMenu`), the home page's New meeting popover (`HomePage`), the username-combobox suggestion list (`UserCombobox`), and the poll setup form's emoji picker (`PollSetup`) — are native `popover` elements rather than `createPortal`'d `<div>`s. The Popover API gives top-layer stacking (so they escape the navbar's `overflow-x-auto` clipping and `z-index` cap without a portal), plus, for `popover="auto"`, platform light-dismiss and Esc. The top layer matters inside a modal too: `.tcq-dialog`'s entry animation leaves a `transform` on the open dialog, which makes the dialog, not the viewport, the containing block of any `position: fixed` descendant, so an overlay inside a dialog must be a popover for its measured viewport coordinates to hold. The emoji picker also takes over Esc, because Safari otherwise closes the dialog along with the popover. The menus, the New meeting popover, and the emoji picker use the shared `hooks/usePopover` hook (the dropdown analogue of `useNativeDialog`): it shows the element on mount, bridges platform closes back to `onClose` via the `toggle` event, and resolves the auto-popover "click the open trigger" race (a pointerdown light-dismisses the menu, and the same click would otherwise reopen it) by snapshotting the open state on the trigger's pointerdown. The combobox list uses `popover="manual"` instead, because it owns its own open/close (light dismiss would fight typing in the input, which sits outside the list). `DropdownMenu` is the general-purpose menu button built on the hook: it adds the WAI-ARIA menu keyboard model, and it stops pointer presses at its trigger and menu, and key presses inside its menu, because the agenda rows it sits in are dnd-kit drag sources that would otherwise start a drag. A session header, whose whole row is the drag source, also names itself the drag activator, so Enter or Space on its ⋯ button doesn't start a keyboard drag either.

**Positioning stays in JS** — each overlay measures its anchor with `getBoundingClientRect` and sets a fixed `top`/`left`. CSS anchor positioning would be the declarative replacement, but it still isn't in Firefox or Safari, and a JS path would be needed for them regardless; keeping one positioning mechanism for all engines is simpler than maintaining two. The `.tcq-popover` class in `index.css` neutralises the UA popover box (`inset`/`margin`/`border`/`padding`) so those measured insets and the Tailwind chrome take over. The saved-topics, queue-entry, and chair dock's menus, the bottom tab bar's More, every `DropdownMenu`, and the New meeting popover are placed by `hooks/useMenuPlacement`, which shows the popover itself in a layout effect so it can measure the menu before the first paint, then places it below its button, aligned with one edge, and clamped into the window by the pure `lib/menuPosition` (flipped above the button when there's no room below). A fixed-position overlay drifts away from its button when the page scrolls, so `DropdownMenu` closes on scroll or resize. The New meeting popover holds a text field, and on a phone, focusing it opens the keyboard, which can scroll or resize the window, so it asks `useMenuPlacement` to `follow` its button instead, placing it again on every scroll and resize. jsdom doesn't implement the Popover API, yet its UA stylesheet still hides `[popover]` elements, so `test/setup.ts` provides `showPopover`/`hidePopover` stubs that toggle inline display; real dismissal behaviour is covered by the Playwright e2e suite.

### Toasts: in-app notifications via `popover="manual"`

Transient in-app messages — server-reported errors, failed actions, the agenda edit-conflict warning, and the offer to undo Next Speaker — are unified into one toast region built on the same Popover-API foundation as the dropdowns. `ToastProvider` (`contexts/ToastContext.tsx`) sits above the router so any surface (home page, meeting page, and the socket layer inside `MeetingProvider`) can call `useToast().showToast(...)`; it owns the queue and renders `ToastRegion` (`components/ToastRegion.tsx`). Each toast is a `popover="manual"` element — `manual` (not `auto`) because toasts must survive interaction elsewhere on the page, where `auto`'s light-dismiss would close them. They promote to the top layer on mount via `showPopover()` (the same callback-ref → state → effect pattern as `usePopover`), funnel every close — the native `popovertargetaction="hide"` button, the JS auto-dismiss timer's `hidePopover()`, Esc — back through the `toggle` event so React state stays in sync, and dismissal is made idempotent so those paths can't double-fire a toast's `onDismiss`. Transient toasts auto-dismiss on a timer; the edit-conflict toast is persistent (`durationMs: null`) and is driven _controlled_ by `AgendaPanel`, whose local `conflict` flag still gates the overwrite confirmation — the toast is only its presentation. A toast can carry an `action`, which puts a button in it, as the offer to undo Next Speaker does (see **Undoing Next Speaker**). Such a toast also shows its time left, as a CSS animation on `.tcq-toast-time`, and stops its timer, and the animation with it, while the pointer or keyboard focus is on it. Stacking offsets are measured in JS (a `ResizeObserver` per toast feeds a `--toast-offset` custom property) rather than with `sibling-index()`: that CSS feature isn't Baseline and couldn't handle variable-height toasts anyway. The `.tcq-toast` class supplies the bottom-right anchor (lifted above the meeting's footer by `--tcq-dock-height`, and above the phone layout's bottom tab bar by `--tcq-tab-bar-height`; see **The meeting footer**) and the `@starting-style`/`allow-discrete` entry-and-exit animation (guarded by `@supports`), with a `prefers-reduced-motion` fallback. The app-out-of-date `StaleVersionBanner` adopts the same `popover="manual"` foundation (for guaranteed top-layer placement) but stays a standalone full-width banner with its own countdown and auto-reload — it is not part of the toast stack.

A join failure that arrives before any meeting state is the exception: it's dispatched to `MeetingContext.error` for a full page rather than a toast that would vanish. `useSocketConnection` branches on whether the version cursor is still null to tell the two apart. `MeetingPage` renders `MeetingNotFound`, which offers to correct the ID, for `MEETING_NOT_FOUND_ERROR` (shared with the server, which emits it), and shows the message of any other failure, such as having too many connections open, as it is. Correcting the ID navigates within the same route, so `MeetingPage` keys its `MeetingProvider` by meeting ID to start afresh rather than keep the error, and the socket's version cursor, of the meeting before.

### Submitting forms: `useSubmission`

A form that sends something its user typed stays open until the server accepts it, so that a refusal can't lose the text. `hooks/useSubmission` does this for all of them: it sends the message with an ack, ignores further submissions until the answer comes, and calls the form's `onAccepted`, which closes it, only on success. A drag, a menu action, or a button that sends no typed text uses `socket.emit` alone, and the server reports its refusal with an `error` event, which becomes a toast.

- **Where the reason appears.** A refusal is shown as a toast, except in a modal dialog, which shows it above its buttons (`DialogError`). Everything outside an open modal is inert: a screen reader couldn't reach a toast there, and a click on its close button would land on the backdrop, dismissing the dialog along with the text it was kept open to save.
- **No answer.** The message is sent with Socket.IO's `timeout`, so the hook hears of an answer that will never come, whether the time ran out or the connection dropped. Without it, an ack outstanding when the connection drops is silently discarded, and the form would wait for good. The timeout also removes a message still buffered for want of a connection, so the user's next attempt can't arrive alongside it.
- **Closing early.** Closing a form abandons its submission. An acceptance that arrives later is ignored, as the form may since have been opened for something else, while a refusal is still shown, as a toast.
- **Leaving the tab.** A hidden tab renders nothing, so that a change to the meeting redraws only the tab on show. An open form would lose its text with it, so the hook also counts the form among its tab's drafts (`contexts/TabDraftsContext`), and a tab with any stays rendered while hidden. The agenda's URL import form, which is sent over HTTP, counts itself.

On the server, such a handler answers through `answerTo` (`socket.ts`), which falls back to an `error` event for a sender that asked for no answer, as scripts do. It accepts a message _before_ it broadcasts the change, so the sender's form has closed by the time their own change reaches the page. In the other order, a prologue's editor would take its own save for another chair's and warn of a conflict, and a poll's dialog would open on top of the form that set it up.

### Copy confirmation: `useCopyConfirmation`

The copy-to-clipboard controls (Copy Queue, Copy Results, Copy link) share one hook, `hooks/useCopyConfirmation`, that owns both the `navigator.clipboard.writeText` call and a transient "Copied" confirmation raised on success. That confirmation is another `popover="manual"` element on the same foundation as the toasts — promoted to the top layer on the same callback-ref → state → effect → `showPopover()` pattern, so it escapes any clipping ancestor without a portal — but anchored to an element rather than the viewport corner: `copy(text, anchor)` measures the anchor with `getBoundingClientRect` and the confirmation centres itself just above — or, when the caller asks, just below, as Copy link does to stay clear of its dialog's close button — via an inline fixed `top`/`left` plus the `.tcq-copied-tooltip` transform (the same JS-positioning choice as the dropdowns). Centred on an anchor near the window's side, as the phone layout's chair dock ⋯ is, it would overhang the window, so before it paints it is measured and moved inside by an inline `translate`, which composes with that transform. It auto-hides on a short timer (and on a scroll that moves its anchor, since it doesn't re-anchor), and reuses the toast's `role="status"`/`role="alert"` split so success and the denied-clipboard fallback ("Copy failed") are announced to assistive tech. The hook returns the confirmation as a node for the caller to render, so it can outlive the control that copied: `components/CopyButton` (Copy Results, Copy link, and the Copy Queue beside the Next Agenda Item dialog's warning) renders it beside itself and anchors it to itself, while the dock's Copy Queue, a menu item that unmounts with the chair dock's menu the moment it is chosen, leaves it to the menu's button, which renders it and serves as the anchor. The hook is the single place clipboard feedback lives, so new copy controls get it for free.

### Failures to render: `ErrorBoundary`

React removes the whole page when a component throws while rendering, unless an error boundary contains it. Most of what is rendered comes from the meeting, so whatever one participant's browser fails on, everyone's does. `components/ErrorBoundary` therefore wraps each of the meeting's tabs separately (`TabBoundary`), so that the others, and the footer below them, stay usable. It tries the tab again whenever the meeting changes. A last boundary around the whole app (`ErrorPage`, in `main.tsx`) offers to reload.

### Form validation: native `:user-invalid` + `useAriaInvalidSync`

Constrained form controls style their validity with the native `:user-invalid` / `:user-valid` pseudo-classes, so error/success feedback is deferred to _after_ the user interacts rather than firing on first paint, with no per-field "touched" bookkeeping in React. The shared variant classes live in `lib/inputStyles.ts` (`inputValidation`). Since the pseudo-classes are purely visual, the `hooks/useAriaInvalidSync` hook — installed once at the app root — bridges them to `aria-invalid` for assistive tech, setting the attribute from capture-phase listeners (React owns these inputs' `value` but never renders `aria-invalid`, so it won't clobber it).

### Date-times: native `Temporal` with a `Date` fallback

Zoned date-times in user text (see the PRD's **Local date-times**) are found and resolved by `lib/zonedDateTime.ts` and formatted for the viewer by `formatLocalDateTime` in `lib/timeFormat.ts`. A regex finds candidates. Each one is then resolved to an instant by native `Temporal` (`ZonedDateTime.from` when it names a time zone, `Instant.from` otherwise) where the browser has it, and by a small hand-written resolver built on `Date.UTC` and `Intl.DateTimeFormat#formatToParts` where it doesn't, as in Safari, which has no stable `Temporal`. A polyfill would add a large dependency to do what a few dozen lines of fallback do. The fallback matches `Temporal`'s defaults: it rejects an offset that contradicts its named zone, and it resolves a wall-clock time that a transition skips or repeats as `disambiguation: 'compatible'` does, by trying the offsets in force a day either side. The fixture corpus in `src/test/fixtures/zoned-date-times/` holds both resolvers to the same answers.

These and every other date and time the client displays are formatted in the locale returned by `displayLocale` in `lib/timeFormat.ts`. It is English, to match the interface, with the region and hour cycle of the browser's own locale, and is worked out once per page. An engine without English for a region resolves `en-<region>` to plain `en`, which has US conventions, so `displayLocale` checks that the region survived and otherwise uses international English (`en-001`).

The fallback caches one `Intl.DateTimeFormat` per time zone it reads. Only names that `Intl` accepts are cached, so the cache is bounded by the set of IANA time zones, however many invalid names users type.

### Browser notifications: displayed through a service worker

Browser notifications are generated by the open meeting page: `hooks/useMeetingNotifications` diffs successive `MeetingState` snapshots and fires when a transition the user opted into occurs. `lib/notifications.ts` displays them through a service worker, `public/sw.js`, with `ServiceWorkerRegistration.showNotification`, for 2 reasons: Chrome on Android, like any browser that supports only service-worker notifications, rejects the page-level `new Notification()` constructor; and clicks on a notification shown that way go to the worker, which focuses the meeting's most recently focused tab or, if none shows it, opens the meeting. (It searches with `includeUncontrolled`, since tabs opened before the worker activated aren't controlled by it.) The worker does nothing else. It has no `fetch` handler, because TCQ has no offline mode and without one the browser never starts the worker to load a page, and no `push` handler, because the server never sends notifications, so none arrive once the meeting's tab has closed. `PreferencesContext` registers it only while notifications are enabled, so people who never opt in never have a worker installed, and it calls `skipWaiting()` on install so a new version takes effect without waiting for every tab to close, which is safe because it holds no state. Where no worker is available (no service-worker support, or registration failed), notifications fall back to the constructor, with an `onclick` that focuses the tab.

Every open tab of a meeting runs the hook and notifies independently, so each notification carries a `tag` built from the meeting ID, the kind of event, and the server-assigned state that identifies this occurrence of it: a queue entry or poll request ID, or an agenda item's start time. A browser replaces a notification on screen with a new one of the same tag without alerting again, so several tabs produce a single notification, while a later occurrence gets a new tag and alerts. The identifying state must be the same in every tab that fires the notification, even though a tab can apply several deltas in one render and so skip states other tabs see. That rules out the delta `version` for the 2 events that can recur for the same entry or item. "You're up next" is keyed instead by the current speaker turn, which can't change while an entry stays at the head of the queue, because the server only changes it by advancing that entry or the agenda. "Your agenda item is next" is keyed by the current agenda item's start time, which can't change while an item stays next. The cost is that a recurrence within the same speaker turn or agenda item quietly updates the earlier notification rather than alerting again.

The worker is served unbundled from `public/`, so it's a classic script, type-checked through JSDoc by `tsconfig.sw.json` (with the `WebWorker` lib) and linted with service-worker globals.

### The meeting footer

Below whichever tab is open, the meeting page has a footer, `components/MeetingFooter`: the running poll's bar, then the entry type buttons (`SpeakerControls`), then, for chairs, every chair action in the chair dock (`ChairDock`). It sits below every tab rather than inside the Queue tab, so that queueing and running the meeting never need a trip there. That puts what its controls open beyond the Queue tab too, whose panel renders only an empty shell while hidden. So `components/MeetingBody`, which renders the tab panels and the footer, also holds what the two share: the poll setup dialog, which the entry buttons' Request Poll and the dock's Create Poll both open; the running poll's dialog, which the footer's bar reopens; and the meeting's one `usePollRequestGuard`. Restore Queue's paste box stays on the Queue tab: the dock's menu item switches to that tab synchronously (`flushSync`), then calls `openRestore` on the panel's imperative handle (`QueuePanelHandle`), once the textarea it focuses exists.

The footer must never cover a tab's content. A `sticky` footer inside the page's scroller would cover the rows scrolling beneath it, and the usual remedy, `scroll-padding-bottom`, makes the browser scroll the content whenever focus moves into the footer itself, since the footer then counts as under the padding. So the footer is an ordinary row of the page's flex column, below the scroller (`<main>`), which each tab scrolls within. The Queue tabpanel is exactly as tall as that scroller and scrolls its own content in an inner element, over the top of which it positions the now strip. That inner element is itself `relative`, so that it clips absolutely positioned descendants, such as `sr-only` text. Positioned against the tabpanel instead, they would overflow it, and the outer scroller would scroll as well.

The Queue tab's interaction lock holds every control on the tab while the Poll Requests section shifts the layout. `hooks/useInteractionLock` supplies both its halves, capture-phase handlers and the `[data-interaction-locked]` attribute that `index.css` dims, as props to spread: the Queue tabpanel spreads them, and so does the footer while that tab is open. On other tabs nothing shifts, so the footer stays live. The lock reaches a control only as a DOM and React descendant of one of those elements, so the footer's menus are rendered in place rather than portalled.

The poll's bar comes first, so the rows below it stay put as a poll is hidden and shown. The entry buttons and the dock each take one line. On phones both are `compact`, the dock holding its main action and a ⋯ menu for the rest, and the entry buttons starting in their short forms, with only Reply's label left to give up. On wider screens they shorten themselves a step at a time as the window narrows: the entry buttons one by one, and the dock by folding Create Poll and the Queue menu into the ⋯ menu. `hooks/useStepsToFit` says how many steps a row must take. It measures, drawing the row with one more step for as long as its contents overflow, all in layout effects (and, on a resize, in a `ResizeObserver` callback with `flushSync`), so that only the result is ever painted. Breakpoints or container queries would have to guess at the width a row needs, which depends on the platform's own UI font, on whether key hints are shown, and on what the row says at the time. The meeting page's top bar uses the same hook, so that its other parts give way before the meeting's title is cut short. There the title, which could shrink to nothing, has to refuse to until every other step is taken, or the bar would never overflow and so never take one. The dock's preview of the next speaker asks for a fixed width and truncates, so that a long name never moves the buttons. The footer casts one shadow up over the content, rather than each row its own onto the row above. The toasts are `position: fixed` to the bottom of the viewport, so they would land on the footer, or on the bottom tab bar below it. The footer publishes its height as `--tcq-dock-height` on the root element through `hooks/usePublishedHeight`, which measures it with a `ResizeObserver` (so without the entry buttons and the dock in presentation mode, which leaves them out), and the tab bar publishes its own as `--tcq-tab-bar-height`; `.tcq-toast` adds both to its bottom offset.

### The agenda beside the queue

In a wide window, the Queue tab can show an abbreviated agenda (`components/AgendaBeside`) beside the queue. The tabpanel is a row of 2 elements of its own height, each with its own scroller, so neither scrolls the other or the page.

`hooks/useAgendaBeside`, called by `MeetingPage`, owns the panel's only state, a boolean that starts as `true` and is never stored. Everything else is derived: the hook returns `null` unless the window matches `AGENDA_BESIDE_MEDIA_QUERY`, the page isn't presenting, and `lib/currentAgenda` finds something to list. That one value, passed down to the now card, says which form the card's agenda line takes: plain text (`null`), the switch that opens the panel, or left out because the panel has it. Before the meeting starts, `MeetingStatus` takes the line's place, with the switch while the panel is closed. Keeping the width out of the state is what lets a narrow window hide the panel without closing it.

The button that opens the panel and the one that closes it are the same component in 2 places (`components/AgendaSwitch`), and only one is ever rendered, so they share an element ID. `toggle` uses it to carry keyboard focus from one to the other: it notes whether the button has focus, renders the change synchronously (`flushSync`), and focuses the replacement, without scrolling to it, as the queue may be scrolled away from the now card.

The list hides its scroll bar, so a fade along its bottom edge is the only sign of more below. The fade is a constant CSS mask (`.tcq-fade-end` in `index.css`) over padding of the same height, so at the end of the list it covers nothing but the padding. That needs no scroll listener, nor the scroll-driven animations or scroll-state container queries that could remove the fade at the end, which not every engine has. The rows share their parts with the Agenda tab's (`DurationPill`, `SessionTime`, `SessionCapacityBar`, and `NowChip`), so the two can't drift apart.

### Presentation mode: the Queue tab as a slide

Presentation mode is a flag in `MeetingPage`. On most tabs it works by CSS alone: the page gains `.presentation-mode`, and `index.css` hides every element tagged `.presentation-hidden` beneath it. The Queue tab is drawn for a projector instead, which takes more than hiding controls, so `MeetingPage` passes the flag down, through `MeetingBody`, as `QueuePanel`'s `presenting` prop, and `MeetingFooter` leaves out the entry buttons and the chair dock, and draws the running poll's bar larger. While it is set, the panel renders a different, read-only tree: the now card, as on the Queue tab, and `PresentedQueue`, which shows the head of the queue without dnd-kit, menus, or editors. Its entries are drawn by `QueueEntryRow`, as the sortable list's are, which takes the list's controls (the drag handle, the actions menu, the +1 toggle) as optional slots and props, so the two lists can't drift apart.

That tree sits on a stage, `.tcq-stage`, which restates Tailwind's spacing, type, and radius variables (`--spacing`, `--text-*`, `--radius-*`) in a unit that grows with the screen: the stage is laid out as on a 1024×576 screen and scaled to fit the real one. Tailwind v4's utilities read those variables rather than inlining their values (`p-4` is `calc(var(--spacing) * 4)`), so everything on the stage scales with it, components shared with the rest of the app included, and the presenting markup uses the ordinary scale. Only lengths written outside the scale don't follow: inline styles in px, and arbitrary values in rem. The avatars are such inline styles, so their sizes accept any CSS length, and those drawn on the stage are given lengths on the spacing scale (`lib/spacing.ts`). The running poll's dialog, which the browser draws in its top layer rather than inside the stage, and the poll's bar, which is in the footer, are each made a stage of their own while presenting, so the room can read them too; the tab's other dialogs, for the chair's eyes rather than the room's, keep their usual size.

The now card's height depends on its content (a current topic, a topic on 2 lines), as do the entries' (a topic that wraps), so the 5 entries `PresentedQueue` shows don't always fit below it. Rather than letting the screen's edge cut one off, it measures which rows fit whole, in a layout effect and again whenever a `ResizeObserver` sees the list change size, and hides the rest with `visibility: hidden`. Those rows keep their place in the layout, so measuring them again finds them where they would be, and the hiding can't feed back into the measurement.

**Alternatives considered:**

- **CSS `zoom`, or scaling the root font size** — `zoom` would scale the px lengths too, but needs a ratio of lengths to set from CSS, which isn't widely supported, so it would be set from JS on every resize. Scaling the root font size would reach every rem on the page, the dialogs and toasts included, and still miss the px lengths.
- **Viewport units throughout** — Writing every size as `calc(var(--u) * n)` is explicit, but leaves the shared components (the EOM label, the entry-type chips, the connection status) at their usual size, unless each is given its own variants.

### Phone layout

Below Tailwind's `sm` breakpoint (40rem) the meeting page is laid out for a phone: the tabs move from the top bar to a bottom tab bar (`components/BottomTabBar`), the footer's entry type buttons and chair dock take their `compact` forms, and agenda rows lose their drag handles. Presentation mode (see **Presentation mode: the Queue tab as a slide**) takes precedence on any screen: it hides both tab bars, and the Queue tab's stage replaces the phone's layout of the tab as it does the wider one. The breakpoint is written once, as `PHONE_MEDIA_QUERY` in `hooks/usePhoneLayout`, which the `.tcq-sheet` media query in `index.css` repeats.

Each kind of difference has one mechanism. **What renders where** follows `usePhoneLayout()`, a `useSyncExternalStore` subscription to `matchMedia` (through `hooks/useMediaQuery`, as is the width that the agenda beside the queue needs), so the page re-renders as the window crosses the breakpoint. Only the layout in use renders its controls, rather than both layouts with one hidden by CSS, which would leave two controls with the same name, the same keyboard shortcut, and the same test locator; the sliding tab underline also measures its tablist as it mounts, so the top bar's tablist mounts afresh when the window widens. **How a thing looks** on a phone uses Tailwind's `max-sm:` and `sm:` variants, which test the same condition, so most components need no JS for it. Only the page-level components (`MeetingPage`, `MeetingFooter`, `QueuePanel`, and `AgendaPanel`) call the hook; what they render takes a prop instead (`compact` or `reorderable`), which keeps those components testable without a stubbed `matchMedia`. The test setup's `matchMedia` stub never matches, so component tests get the wide layout, without the agenda beside the queue, unless they call `test/matchPhone` or `test/matchMediaQuery`.

The now strip (`components/NowStrip`), which stands in for the now card once it has scrolled away, is an overlay positioned over the top of the Queue tab's scroller rather than a `sticky` element inside it, which would take room in the content and shift it as the strip came and went. `hooks/useOutOfView`, an `IntersectionObserver` rooted on the scroller, says when to show it. As the strip covers the top of the content, the scroller's `scroll-padding-top` covers the strip's height, so that a row scrolled into view, as a newly focused editor is, stops below it. Unlike the meeting's footer (see **The meeting footer**), the strip holds nothing to focus, so the padding never scrolls the content for the strip's own sake. The strip is `aria-hidden`, as everything it says is in the now card.

The tab bar stows away while the reader scrolls a tab down, giving the queue its room, and comes back as they scroll up (`hooks/useStowOnScroll`). A scroll-state container query can track the direction of scrolling in CSS, but it styles only the scroller's descendants, and the tab bar sits below the scroller and the footer. So a capturing `scroll` listener on the document hears each tab's scroller, which carries `data-tab-scroller`: `<main>` for Agenda, Log, and Help, and the Queue tab's inner scroller. Stowing collapses the bar's row of the page's flex column (`grid-template-rows: 0fr`, which, unlike a height of `auto`, transitions in every engine), so the footer and the scroller take the room, rather than the bar sliding over them. That makes the scroller taller, and at the bottom of the content the browser moves the scroll position up to match, which would read as the reader scrolling up and bring the bar straight back. So the hook ignores a scroll event whenever the scroller's or its content's height has changed since the last, as it does too when the browser's scroll anchoring moves the content for entries added above it. It notes where each scroller starts as the reader's input begins a scroll (a key, a touch, a wheel, a press on a scrollbar), so that the first scroll in a view, or since a height last changed, counts even when it is a lone event, while a view's scroll of itself as it opens, such as the Agenda tab's centring of its current item, doesn't. A key or a touch reaches the page before the scrolling it causes; a wheel's event can arrive after the first scroll of its gesture, as Chromium scrolls off the main thread, but a wheel gesture makes many scroll events. The bar stays in the tab order while stowed, and `:focus-within` shows it, so the keyboard can always reach it.

### Queue drag-and-drop across group headers

The queue is reordered with dnd-kit's sortable preset, but its rows are grouped under a header for each run of one type (`lib/queueLayout`'s `groupRuns`), and which side of a header an entry is dropped on decides its type: in a Reply followed by two New Topics, the second New Topic dropped just above the New Topics header becomes a Reply, and just below it stays a New Topic, though both drops give the same order. So a drop isn't an index but a **drop slot** (`dropSlots`): just after one of the items drawn, with the dragged row left out, as the type of the nearest header at or above that item. Every header offers two slots, the end of the group above it and the start of its own, and the dragged entry's own header stays even when the entry is its only row, so dropping it back where it was keeps its type. Slots whose type wouldn't fit between their neighbours (`queueTypeFits` in `@tcq/shared`) are left out, and so are those the viewer may not use (`queueMoveError`, the rule the server applies).

The headers are therefore drop targets (`useDroppable`) and are listed among the `SortableContext`'s items alongside the rows, in drawn order, under ids from `runHeaderId`. They must be among the items: `useSortable` only moves the dragged row with the pointer while `over` is one of its context's items. A custom collision detection (`queueSlotCollision`) replaces `closestCenter`: it finds the last item whose centre the dragged row's centre has passed, as measured when the drag began, and reports that item, the one the slot follows, as `over`, falling back to the nearest slot the viewer may use (a participant's slots can have gaps, such as a header they may not cross upwards). A custom keyboard coordinate getter (`queueSlotKeyboardCoordinates`) steps through the same slots, so an arrow key stops on both sides of each header. Neither can read React state, so each row carries its drag (the items, its index, and the viewer's slots) in its dnd-kit `data`, worked out the first time it's asked for (`queueDragData`), and they read it back from the active draggable (`activeQueueDrag`). The data is made afresh whenever the queue changes, so a drag in progress always uses the queue as it is.

dnd-kit's `verticalListSortingStrategy` would slide rows past the headers, previewing the target row on the wrong side of one. Instead, `projectQueueLayout` works out the whole layout after a drop in the slot the drag is over — the dragged entry's type, the runs that leaves, and where each row and header goes — from the items' measured rects. `groupedSortingStrategy` feeds the row offsets to dnd-kit, and each header reads the same projection through `useDndContext` to move or fade out. A header's count stays as it is until the drop, so it never counts an entry that may yet land elsewhere. A slot's type is always that of a header already drawn, so every header the drop needs is already on screen, and the preview is all transforms. The drop sends `queue:reorder` with the entry it lands after and the slot's type, and the optimistic reducer applies both, so the list renders straight into the projected layout. Only the dropped row moves: it notes where it was let go in `onDragEnd`, which dnd-kit calls before React renders the drop, and eases from there into its place with the Web Animations API. dnd-kit's own post-drop layout animation is turned off for the rows (`animateLayoutChanges` in `QueuePanel`): it starts any item whose new index it didn't predict from where the item was when the drag began, and it predicts that the dragged item takes the index of the item it's over, which is one short for every upward drop, since a drop lands after that item.

The projection assumes that the rows of a run touch, and that a header's share of the list runs from its top to its first row's: the rows' and headers' list items have no outer margins (`flow-root` contains the Point of Order row's margin). A keyboard drag places the dragged row midway between two items rather than where the drop will put it, so during a keyboard drag that row is drawn in its projected place instead. The drag's screen-reader announcements (`lib/queueAnnouncements`) describe entries by position, topic, and the type a move would give them, including a change of type in place, rather than dnd-kit's default of naming them by id.

## Backend

### Framework: Express

Express is the most widely known Node.js server framework. For an application with a small set of REST endpoints (sign-in, meeting creation, imports, admin tools) plus WebSocket connections serving 50 users, Express is perfectly adequate. Its middleware ecosystem is extensive and every session/auth library supports it.

**Alternatives considered:**

- **Fastify** — Genuinely better TypeScript support and faster, but the performance difference is irrelevant at 50 users. Some ecosystem libraries (session stores, OAuth helpers) have more mature Express integrations.
- **Hono** — Designed for edge/serverless runtimes. TCQ requires a long-lived server process for WebSocket connections and in-memory state, which is not Hono's sweet spot.
- **NestJS** — A full enterprise framework with decorators, dependency injection, and modules. Massively over-engineered for an application with about 20 REST routes and a Socket.IO handler.

### REST Endpoints

The server exposes a small number of REST endpoints:

| Route                                  | Method    | Purpose                                                                                               |
| -------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `/auth/:providerId`                    | GET       | Redirect to a provider's OAuth (e.g. `/auth/github`)                                                  |
| `/auth/:providerId/callback`           | GET       | Handle OAuth callback, create session                                                                 |
| `/auth/logout`                         | GET       | Destroy session                                                                                       |
| `/api/auth/providers`                  | GET       | List enabled login providers (`{ id, label }`)                                                        |
| `/api/health`                          | GET       | Health check                                                                                          |
| `/api/me`                              | GET       | Return current authenticated user (includes `mockAuth` flag)                                          |
| `/api/meetings`                        | POST      | Create a new meeting                                                                                  |
| `/api/meetings/:id`                    | GET       | Get a meeting's current state, as the caller may see it                                               |
| `/api/meetings/:id/preview`            | GET       | A meeting's title and, while it is live, its connection count, for the login page (public)            |
| `/api/meetings/:id/log`                | GET       | Fetch the meeting log (supports `?since=<id>` and ETag)                                               |
| `/api/dev/switch-user`                 | POST      | Switch mock auth identity (dev mode only)                                                             |
| `/api/version`                         | GET       | The deployed commit, or with `Accept: application/json` also the revision (public; see DEPLOYMENT.md) |
| `/api/my-meetings`                     | GET       | The current user's meetings, for the home page's lists                                                |
| `/api/users/autocomplete`              | GET       | Username suggestions from the searcher's provider directory                                           |
| `/api/meetings/:id/import-agenda`      | POST      | Import an agenda from a URL                                                                           |
| `/api/meetings/:id/import-agenda-file` | POST      | Import an agenda from an uploaded JSON file                                                           |
| `/api/admin/meetings`                  | GET       | List every meeting, soft-deleted ones included (admins only)                                          |
| `/api/admin/meetings/:id`              | DELETE    | Soft-delete a meeting (admins only)                                                                   |
| `/api/admin/meetings/:id/restore`      | POST      | Restore a soft-deleted meeting (admins only)                                                          |
| `/api/admin/diagnostics`               | GET       | Server health for the Admin tab's diagnostics panel (admins only)                                     |
| `/api/admin/premium-users`             | GET, POST | List or add premium users (admins only)                                                               |
| `/api/admin/premium-users/:username`   | DELETE    | Remove a premium user (admins only)                                                                   |

All other interaction happens over Socket.IO. The server also serves the Vite-built client assets in production and has a catch-all for client-side routing.

### Abuse Limits

The server is a single process on a small VM, each meeting is persisted as one Firestore document, and anyone can sign in and create a meeting, which makes them its chair. So chair-only actions are no barrier to abuse, and every input that makes the server do or store more is bounded. Each limit is a multiple of the most a real user plausibly needs: about 2–3× for per-user rate limits, about 5× for input sizes, and at least 10× for per-meeting caps, which back up the per-user limits and should never be what a real meeting reaches. The user-visible limits are listed in the PRD's **Limits** section; this is how they are enforced.

- **Content limits.** The maximum length of every text field and the maximum size of every array in a client message live in `packages/shared/src/limits.ts`. The Zod schemas in `messages.ts` enforce them on the server, and the client uses the same constants for its inputs' `maxLength` and its disabled-at-the-limit buttons. Agenda imports don't pass through those schemas, so `importLimitError` (`importAgendaEntries.ts`) applies the same limits to each imported entry. Socket.IO's `maxHttpBufferSize` caps a single inbound message at `MAX_SOCKET_MESSAGE_BYTES` (64 KiB), which every message the schemas accept fits within.
- **Markdown nesting.** Everything that walks a parsed document recurses, so a field well within its length limit could nest deeply enough to exhaust the stack, and an exception in a socket handler stops the server. `markdown.ts` therefore measures each document's depth, and that of each piece of raw HTML in it, as soon as it is parsed and without recursing. Inline tags such as `<b>` nest only once rendered, so for a document with any, it renders it and measures that as well. Past `MAX_MARKDOWN_DEPTH`, the validators refuse the field, and the lenient functions used for rendering and imports return the source as literal text.
- **Markdown processing time.** The server parses each field on the thread that serves everyone, and parts of the parser take time proportional to the square of their input, so what matters is the slowest field that fits the length limits, not the typical one. `markdown.ts` refuses, before parsing, a document with more than `MAX_MARKDOWN_FORMATTING` formatting characters, more than `MAX_MARKDOWN_WORD_PUNCTUATION` punctuation marks in one word, or longer than `MAX_MARKDOWN_SOURCE_LENGTH`, which only a field whose sanitised form outgrew it can be: a table with rows short of cells gains them all. The limits leave a margin of about 3 over the busiest TC39 agendas. The plugin in `remarkQuickAutolinks.ts` removes one quadratic step that no such limit could contain without refusing long prose. In a search of 100,000 repetitive documents at the length limit, the slowest took about 0.1 seconds; before these measures, some took 40. When upgrading `remark-gfm` or `remark-parse`, check that the timing tests in `markdown.test.ts` still pass.
- **Per-meeting caps and the size budget.** `MeetingManager.capacityError` checks a proposed addition against the caps on agenda entries, queue entries (overall, and per non-chair), people recorded in `meeting.users`, and +1s on EOM entries (counted across the queue and the current topic group by `countSupporters`, since the topic group's +1s stay in the document until it is logged). Socket handlers and import routes call it before they mutate, the way they run their authority checks, and bulk additions (imports, `queue:restore`) are accepted or refused whole. Separately, a meeting whose state serialises to more than `MEETING_SIZE_BUDGET_BYTES` (800 KiB of UTF-8 JSON) refuses every action that adds content until some is deleted: the limits middleware in `socket.ts` checks this for the events `addsContent` picks out (those in `CONTENT_ADDING_EVENTS`, an advance that records a conclusion, and a `queue:support` that gives a +1), and the import routes add an estimate of the import's size first. Deletions, reorders, advances, and withdrawn +1s are never refused, so an oversized meeting can always be run and cleaned up. The size is computed on demand rather than cached, because not every mutation marks the meeting dirty (a returning participant's refreshed profile, for one), and only content-adding actions, which are rate-limited, pay for it. The budget keeps the document under Firestore's 1 MiB limit with room for one maximum-size message, and the caps keep it under Firestore's 40,000 index entries; the users cap is the one that binds there.
- **Rate limits.** `rateLimit.ts` provides a sliding-window `RateLimiter` keyed by string — the user's `UserKey`, or the client IP for what visitors can do before signing in: starting a login, and looking up the meeting a link leads to. The second limit also bounds how fast someone can guess at meeting IDs, whose titles that lookup reveals. Rejected attempts aren't counted, so a client hammering the limit doesn't extend its own lockout. Expired keys are swept at most once per window, without a timer. The limiter's state is in memory, which is correct only because the server is a single process; it resets on restart. REST routes answer 429 with `Retry-After`. Socket events are limited per user (shared across all their sockets) by a `socket.use` middleware that runs before the event logger, so a flood of dropped events isn't logged either; a dropped event is answered through its ack if it has one, and otherwise with one `error` event per run of rejections. The connection handler caps a user's simultaneous connections, counting them down on each `disconnect` event. Socket.IO raises that event itself, but the MessagePack parser, unlike the default one, lets a client send an event of the same name, so a `socket.use` middleware closes the connection of any client that does. Admins are exempt from rate and connection limits, and from nothing else.
- **Outbound calls.** Every request to a provider's API carries `AbortSignal.timeout(PROVIDER_TIMEOUT_MS)`. Resolving a typed name or account to a user (`resolveUser.ts`) runs on the app's shared provider quota, so it deduplicates within a batch, remembers for an hour the lookups that found nobody (at most 10,000, oldest dropped first), and gives each user an hourly lookup budget. While a lookup is remembered, or the budget is spent, a name is recorded as a placeholder, exactly as when the provider finds nobody. A provider that fails to answer, as in an outage, also gives a placeholder, but isn't remembered, so the next attempt asks it again. The GitHub directory evicts org and user entries that have gone unrefreshed for twice their TTL.
- **Agenda parsing on a worker thread.** A document fetched for a URL import is far longer than any field, and the markdown parser's time can grow with the square of its length, so parsing a hostile one on the main thread would stop the server for minutes. `parseAgendaInWorker` (`agendaParser.ts`) parses each document, of up to 128 KB, on a thread of its own, which it stops after 10 seconds or 256 MB. Documents are parsed one at a time, so that several slow ones together still use only one core. Real agendas, of up to 17 KB, take under 0.2 seconds, most of it spent starting the thread.
- **Public-only fetching.** Agenda import by URL fetches a user-chosen address from a host with access to the cloud metadata service, so it goes through `fetchPublicText` (`publicFetch.ts`) rather than `fetch`. That allows only `http:`/`https:` on default ports, and checks every address a hostname resolves to inside the socket's own DNS lookup, so the address checked is the one connected to and DNS rebinding can't slip past it. IP-literal hosts, which skip the lookup, are checked directly. Only public unicast addresses pass (`isPublicAddress`). Redirects are followed by hand, each hop held to the same rules, under one timeout and byte cap. Failures are reported generically, never echoing the remote server.
- **Persistence resilience.** `MeetingManager.sync` saves each dirty meeting independently with `Promise.allSettled`, so one meeting Firestore refuses can't stop the others from being saved. It clears dirty marks before the saves begin, so a change made mid-save marks the meeting dirty again rather than being lost, and re-marks only the meetings that failed. The log is capped at `MAX_LOG_ENTRIES`, each log entry's remaining-queue snapshot at 100 entries, and a meeting's log documents are deleted in batches of 500 when it expires.
- **Errors and logging.** Body-parser failures (an oversized or malformed body) are answered with their own 4xx status and logged as warnings, so they stay out of the admin error buffer. Logged socket payloads, which are logged before validation, are truncated (`truncateForLog`).

## Real-Time Communication: Socket.IO

Socket.IO is the right transport for TCQ because it directly maps to the application's needs:

- **Rooms** — Each meeting is a Socket.IO room. When a client joins a meeting, they join the room. When state changes, the server broadcasts to the room. This is a single line of code.
- **Bidirectional communication** — Clients send actions (add to queue, reorder agenda) and the server sends state updates. Both directions use the same connection.
- **Automatic reconnection** — If a participant's connection drops (laptop sleep, network hiccup, an upstream restart), Socket.IO reconnects and the client re-syncs state. This is critical for a meeting tool and survives upstream connection-drop conditions transparently. Socket.IO doesn't reconnect a client whose connection the server itself closed, as it does when nobody is signed in, when a user has too many connections, and when a meeting is deleted. There `useSocketConnection` reconnects, with a growing delay, after checking who is signed in, so the page either carries on or says why it can't.
- **Fallback transports** — Socket.IO falls back to long-polling if WebSocket connections are blocked by corporate proxies or firewalls, which is relevant for a standards committee tool where participants may be on restricted networks.
- **Typed events** — Socket.IO supports TypeScript event type definitions on both client and server, using the shared types from `@tcq/shared`.

**Per-message compression.** The Socket.IO server is configured with `perMessageDeflate: { threshold: 1024 }`. Socket.IO v4 disables WebSocket compression by default because most apps emit many small messages where DEFLATE adds CPU overhead without meaningful savings; TCQ's large messages are the opposite case: the `MeetingState` snapshot a socket receives when it joins or resyncs, and the deltas that carry whole agenda items, queue entries, and user records, are repetitive structures with many shared keys, which compress well. The threshold skips compression for sub-1 KB messages (acks, small deltas, and admin events) where it is not worth the work.

**MessagePack parser.** Both ends use `socket.io-msgpack-parser` (`parser: msgpackParser` on the server constructor and the client `io()` call). MessagePack encodes typed values directly — numbers as a few bytes rather than decimal strings, booleans as a single byte rather than `"true"` — so the pre-compression baseline is roughly 20–40 % smaller than JSON. The two parsers must match: a JSON client cannot decode an msgpack server. Note that msgpack is stricter than JSON about `undefined`: `JSON.stringify` silently drops keys whose value is `undefined`, while msgpack-parser will encode them. Keep emit payloads explicitly free of `undefined` properties — the existing TypeScript types make this hard to violate accidentally.

### Message Architecture

The server is the single source of truth. The flow for every state change is:

1. Client emits an **action** via Socket.IO (e.g. `queue:add` with a payload).
2. Server **validates** the action — the payload is parsed against a shared Zod schema (defined in `@tcq/shared`) for shape / trim / length / enum checks, then authority checks (is the user authenticated? are they in this meeting? do they have permission?) run in the handler.
3. Server **mutates** its in-memory `MeetingState`.
4. Server emits a **typed delta event** (e.g. `queue:added` with `{ entry, position, version, users? }`) to every socket in the meeting room. Each delta carries a per-meeting monotonic `version` (mirrored on `OperationalState.version`) so clients can detect missed deltas.
5. Clients **apply** the delta to their locally-cached state via the reducer.

Clients wait for the server's delta rather than updating optimistically, with one exception, drag reorders (see **State Management**). At 50 users on a typical network, the round-trip latency is imperceptible, and waiting eliminates conflict resolution: even a reorder's delta carries the whole new order, so it simply replaces the client's guess.

**Versioned deltas instead of full-state broadcasts.** Earlier the server re-broadcast the full `MeetingState` after every mutation. With ~50 users, ~40 agenda items, and multi-day meetings, that pattern dominated egress: each broadcast carried tens of kilobytes of state to every connected socket on every change. The current architecture instead emits one of 19 typed delta events per mutation (defined on `ServerToClientEvents` in `@tcq/shared`), each carrying only the changed fields. A mutation that changes several things is still a single delta, so no client draws the state in between: a chair's type change that moves an entry is sent as a `queue:reordered` carrying the retyped entry alongside the new order. State broadcasts are reserved for the resync path:

- **Initial join** — the client names its meeting in the Socket.IO handshake (`auth.meetingId`), and the server joins the socket to the meeting's room as it connects, then `socket.emit('state', meeting)` to that socket only. Joining in the handshake, rather than by an event sent on `connect`, puts the socket in its meeting before the server handles anything it sends, including the emits Socket.IO buffered while it was connecting. Scripts that drive the server join with a `join` event instead.
- **Automatic reconnect** — Socket.IO repeats the handshake when it reconnects, so the same path rejoins the socket and emits `state`.
- **Explicit `state:resync` request** — when a client detects a gap in delta versions, it emits `state:resync` and the server replies on the same socket with a fresh `state`.
- **Bulk operations** — agenda import calls `emitFullState` once after adding many items, since a single resync is cheaper than dozens of `agenda:added` deltas. Restore Queue works the same way: the client sends the whole pasted queue as one `queue:restore` action, which the server accepts or refuses as a whole and answers through its ack, then broadcasts once with `emitFullState`.

**Gap detection.** Each delta's `version` is exactly `lastSeenVersion + 1` in the happy case. The client tracks `lastSeenVersion` in `MeetingContextState` (seeded from `operational.version` in the bootstrap `state` payload, bumped by each applied delta). A delta whose version doesn't match the expected next value triggers a `state:resync` request and is dropped — the replayed `state` reseeds the cursor. Late or duplicate deltas (`version <= lastSeenVersion`) are dropped silently. This makes divergence self-healing: any path that drops a delta (transient disconnect mid-flight, reducer bug, etc.) is corrected on the next event.

**User-record propagation.** Some deltas (e.g. `chairs:updated`, `agenda:added`, `queue:added`) carry an optional `users?: Record<UserKey, User>` slot with newly-introduced user records. The client merges these into `meeting.users` so badges render immediately without a separate fetch. Already-known users are simply overwritten with their (presumably identical) latest snapshot.

**Alternatives considered:**

- **Native WebSockets (`ws` library)** — Would require reimplementing rooms, reconnection, heartbeats, and message serialisation. Socket.IO provides all of this out of the box. The bundle size overhead (~45KB gzipped) is irrelevant at this scale.
- **Server-Sent Events (SSE)** — Unidirectional (server to client only). TCQ needs bidirectional communication. Using SSE for server-to-client plus REST endpoints for client-to-server is more complex than a single Socket.IO connection and loses the elegance of a unified transport.
- **PartyKit** — An interesting model where each meeting would be a "party", but it is a hosted platform that adds vendor lock-in. For a self-hostable tool, a standard Socket.IO server is more portable.

## Data Storage

### Meeting State: In-Memory with Firestore Sync

The primary copy of meeting state lives in memory on the server as a `Map<string, MeetingState>`. All reads and mutations happen against this in-memory map for minimal latency. In-memory state is periodically synchronised to Google Cloud Firestore so that active meetings can be recovered after a redeployment or container restart.

**Sync strategy:**

- **Periodic writes** — Each meeting's state is written to Firestore every 30 seconds if it has changed since the last sync. `MeetingManager` keeps the set of changed ("dirty") meetings to track this.
- **Write on significant events** — In addition to the periodic sync, state is written immediately after high-value mutations (advancing the agenda item, advancing the speaker) to minimise data loss for important transitions.
- **Write on shutdown** — On `SIGTERM`, which every deploy sends, or `SIGINT`, the server closes its connections, writes every unsaved change, and only then exits (`shutdown.ts`). It gives up after 8 seconds, as Docker kills a container 10 seconds after asking it to stop. The image runs `node` directly, so that the signal reaches it.
- **Recovery on startup** — When the server starts, it reads all meeting documents from Firestore and restores them into the in-memory map. Clients that reconnect (via Socket.IO's automatic reconnection) receive the recovered state.
- **Expiry** — An hourly sweep deletes, from memory and from the store, every meeting nobody has interacted with for 90 days (`operational.lastActivityTime`; the PRD's **Persistence** lists what counts as an interaction). Meetings are otherwise never evicted: an idle meeting stays in memory, so the in-memory map holds every meeting from the last 90 days.
- **Admin soft-delete** — Deleting a meeting from the admin panel does **not** remove it from memory or the store; it stamps a `deletedAt` ISO timestamp on the `MeetingState`. Soft-deleted meetings are hidden from non-admin REST/socket access (joins respond as not-found and active sockets are evicted), but stay visible to admins so they can be restored (`POST /api/admin/meetings/:id/restore` clears `deletedAt`). The 90-day inactivity sweep is the eventual hard-deleter — nobody can join a soft-deleted meeting, let alone change it, so its `lastActivityTime` stays frozen and it falls out of the next sweep window naturally.

**Why Firestore?** Firestore is a managed, serverless document database on GCP with an Always Free tier of 50,000 reads, 20,000 writes, and 20,000 deletes per day, plus 1 GiB of storage. Meeting state is a natural fit for a document model — each meeting is a single JSON document. At ~50 users and a handful of active meetings, the free tier is more than sufficient. There is no infrastructure to manage and no connection pooling to configure.

**For local development**, Firestore is replaced by a filesystem-backed implementation that writes meeting state as JSON files to disk. See [Local Development](#local-development) for the persistence adapter interface they share.

**Alternatives considered:**

- **Pure in-memory (no persistence)** — Simpler, but all meeting state is lost on redeployment. For a meeting tool where a deploy during an active meeting would force everyone to start over, this is a poor experience.
- **PostgreSQL** — Requires running a database server, which adds docker-compose complexity or a managed database dependency. Overkill for storing a handful of JSON documents.
- **Redis** — Requires an external process. GCP Memorystore (managed Redis) does not have a free tier.
- **SQLite** — Works well locally but the production runtime is a container whose filesystem is rebuilt on every deploy, so SQLite data would be lost on container replacement — defeating the purpose of persistence. (A persistent volume on the VM would solve that, but Firestore gives us the same persistence with less to manage.)
- **GCP Cloud Storage** — Could store meeting state as JSON blobs. Simpler than Firestore but has higher latency for frequent small writes and no document-level operations. Firestore is a better fit for structured data that changes frequently.

### Meeting Log: Decoupled from Realtime State

The per-meeting **log** (the minutes shown on the Log tab — `meeting-started`, `agenda-item-started`, `agenda-item-finished`, `topic-discussed`, `poll-ran` entries) is intentionally **not** part of `MeetingState`. Every socket receives the whole `MeetingState` when it joins or resyncs, and the log grows throughout a multi-day meeting; if it rode along, those snapshots would balloon as the meeting progressed.

**Decoupling.** Logs are stored separately from the main meeting document:

- In memory, `MeetingManager` holds a parallel `Map<meetingId, LogEntry[]>`.
- In Firestore, each meeting has a `log` subcollection (`meetings/{id}/log/{entryId}`), one document per entry. Each persisted doc carries an internal `_seq` field so `loadLog`/`loadAllLogs` can return entries in append order — the `LogEntry.timestamp` field is the _event time_ (e.g. a `topic-discussed` carries the speaker's start time), which can predate the append, so it is not a valid sort key. After a restart, numbering carries on from the last entry's `_seq` rather than from the number of entries, which a removal leaves lower.
- The server records an entry in memory at once, and saves it in the background. Handlers don't wait for the write, so a change that logs something, such as advancing the agenda, is made in a single step. Anything else that arrives, such as another chair's click or a new queue entry, is handled entirely before it or entirely after it. Undoing Next Speaker removes an entry in the same way, deleting it from the store only after the entry's own save has finished.
- In the file store (local dev), each meeting's log is a sibling JSON file (`{id}.log.json`) — the simplest read-modify-write loop is fine at dev volumes.

**Wire protocol.**

- The dedicated REST endpoint `GET /api/meetings/:id/log` serves entries. It supports `?since=<entryId>` to return only entries after a cursor and uses the number of entries and the latest entry's id as an `ETag`, so that removing an entry from behind the latest changes it; clients send `If-None-Match` and the server returns `304 Not Modified` when nothing has changed.
- The server emits a `log:dirty` Socket.IO event (carrying just the latest entry id) to the meeting room whenever an entry is appended. Clients use this signal to fetch via REST. There is no polling — the freshness signal is push-driven, the data path is HTTP.
- It emits `log:reset` instead when an entry is removed, which happens only when Next Speaker is undone (see **Undoing Next Speaker**). No cursor can express a removal, so clients fetch the whole log again, and it replaces what they hold.
- On the client, `MeetingBody` calls the `useMeetingLog` hook once, for the 3 tabs that use the log: the Log tab shows it, the Agenda tab links each finished item to its section there, and the Queue tab's now card offers to export it once the meeting has concluded. The hook owns the cursor + ETag and re-fetches on `log:dirty`, in full on `log:reset` and on socket reconnect (in case either was missed during the disconnect window), and on `visibilitychange` becoming visible (in case background-tab throttling delayed an event handler).

**Why this split?** The log is all but append-only and low-frequency, and the rest of the page works without it — exactly the kind of data HTTP conditional GET was designed for. Keeping it off the realtime channel keeps state snapshots small (and stops them from growing as the meeting goes on), while still giving the Log tab effectively-live updates.

### Undoing Next Speaker

`queue:next` overwrites the turn it ends, so for a chair to undo it (`queue:undoNext`), the server has to remember what was there. `MeetingManager` keeps one record per meeting, in memory only: a copy of `current`'s speaker, topic, and topic group from before the advancement; the queue entry that was called, as it was; and the id of the `topic-discussed` log entry it wrote, if any. The entry goes back as that same object, under its own id, rather than through `addQueueEntry`, so it keeps its +1s and whatever fields entries gain later.

- **The record always describes the current turn.** The next `queue:next`, an agenda advancement, or the undo itself drops or replaces it, so its existence is what makes an undo possible, and there is one level of undo. Anything new that changes the speaker must call `forgetSpeakerAdvance` too.
- **Any chair can undo, from any window.** The request carries the turn the chair sees, the same precondition as `queue:next`, so it can't undo a turn begun since they looked.
- **It is not persisted.** Saving it would add a second copy of the topic group to every meeting document, and so to the state every client is sent, for something wanted only within a turn. A restart loses it, and the chair is told there is nothing to undo.
- **The broadcast is an ordinary `speaker:advanced` delta**, which already replaces `current` and the queue together, so clients have no undo to apply.

On the client, `hooks/useNextSpeaker` owns both actions for the meeting page, which shares them between the shortcuts and the chair dock. `queue:next`'s ack carries the id of the turn it began, and the hook raises its toast once the state shows that turn, so only the window that advanced offers the undo.

### Application Settings: Runtime-Mutable Singleton

A small `AppSettings` document holds global, admin-managed settings that change at runtime — currently just the **premium-tier user list** (see the PRD's **Admin Tools → Premium Users**). A single `AppSettingsManager` mediates reads and writes:

- Reads are synchronous — every state broadcast goes through `isPremium(user)`, which is a `Set` membership check against the canonical (trimmed, lowercased) form.
- Writes are eager — each add/remove awaits the underlying store before returning, so a 200 from the admin endpoint implies the change is durable.
- Settings that can't be loaded at startup don't stop the server: it tries again every 30 seconds, and nobody has a premium badge meanwhile. Every write replaces the whole document, so one made while the list only looks empty would erase it. The manager therefore loads the settings before any change, and refuses the change if it still can't.
- Persistence mirrors the meeting-store split: `FileAppSettingsStore` writes a single JSON file at `.data/app-settings.json` (atomic via tmp + rename) for local dev; `FirestoreAppSettingsStore` writes a single document at `app-settings/singleton` for production. The default-on-missing semantics keep first boot crash-free.

When an admin adds or removes a premium entry, the server scans the in-memory meetings map and re-emits a full `state` snapshot to every meeting room containing a user that matches the changed reference. Matching is by canonical user reference (`buildUserRefIndex` / `userMatchesIndex` in `@tcq/shared`): a `provider:accountId` key for any provider, or — for the backward-compatible bare-handle form — a GitHub handle. So a `google:…` or `orcid:…` premium entry re-emits to those users' rooms too, not just GitHub ones. Other rooms see no traffic. This rides on the existing `emitFullState` path — `decorateMeetingForClient` already re-runs `stampPremium` from the manager on every emit, so the badge / glow flips on or off for connected participants without a refresh.

### Sessions: Firestore

User sessions are also stored in Firestore, using a Firestore-backed session store for `express-session`. This keeps the persistence layer unified (one backing store rather than two) and means sessions survive container restarts, so users do not need to re-authenticate after a redeployment.

The session cookie has a 7-day lifetime, which starts when the user signs in and isn't extended by later visits. A request that leaves the session as it was therefore has nothing to write, so the store is given no `touch` method, which express-session would otherwise call for each one, rewriting the whole document (`firestoreSessionStore.ts`).

To prevent the `sessions` collection from growing unboundedly, a custom doc parser writes a top-level `expireAt` `Timestamp` on every session write, and a Firestore TTL policy on `sessions.expireAt` deletes expired documents automatically. `expireAt` is set to **cookie expiry + 24 hours** (so 8 days from session creation): the buffer prevents the race where express-session would still accept a cookie but Firestore has already deleted the backing document. Firestore TTL deletion is best-effort and may run up to ~24h after the timestamp passes, so the explicit buffer is layered on top of that.

For local development, sessions use the default in-memory session store (express-session's `MemoryStore`). This means sessions are lost on server restart, which is acceptable for development.

### Socket.IO Session Sharing

The client's files and the endpoints that anyone may use (`/api/health`, `/api/version`, `/api/auth/providers`, and `/api/meetings/:id/preview`) are served by `publicRoutes.ts`, mounted before the session middleware, so that opening a page doesn't read a session from Firestore for each file.

The Express session middleware is shared with Socket.IO, so WebSocket connections are authenticated using the same session cookie. On connection, the server reads the session to identify the user and determine their role (chair or participant) in the meeting they are joining.

## Authentication: pluggable OAuth providers

Authentication is structured around an `AuthenticationProvider` interface (`packages/server/src/auth/provider.ts`) so that multiple OAuth providers can coexist. Five are implemented — GitHub (`auth/github.ts`), ORCID (`auth/orcid.ts`), Discord (`auth/discord.ts`), Google (`auth/google.ts`), and Microsoft (`auth/microsoft.ts`) — and the abstraction generalises to further OAuth 2.0 / OIDC providers. The set of enabled providers is the registry in `auth/registry.ts` (order = login-button order: GitHub, then ORCID, then Discord, then Google, then Microsoft); a provider is "enabled" simply when its credentials are present in the environment. When none are enabled **and** the process is not running in production, the server runs in mock-auth mode (`isMockAuthEnabled()` in `mockAuth.ts`). The production guard is deliberate: a production deploy that is missing its OAuth credentials must fail closed (return 401s, offer no login) rather than silently auto-logging every visitor in as the admin mock user. The startup `auth_mode` log line reports `oauth`, `mock`, or `none` accordingly.

A user is identified provider-neutrally. The `User` type (`@tcq/shared`) carries `provider` (e.g. `github`), `accountId` (the provider's stable id — for GitHub the **numeric user id**, which survives a login rename), an optional human-readable `handle` (the GitHub login, used for display and chair/presenter entry), `name`, `organisation`, and a provider-supplied `avatarUrl`. The canonical `UserKey` is `${provider}:${accountId}` (e.g. `github:12345`), which lets accounts from different providers coexist in one meeting without colliding. `userKey()` in `@tcq/shared` is the single source of truth for deriving it. A user selector (chair/presenter inputs) commits a provider-neutral `UserSelection` — either `{ provider, accountId }` for an account picked from the directory, or `{ handle }` for free text typed without a match. The server resolves selections in `resolveUser.ts` (`resolveSelections`): a picked account is re-resolved to an authoritative profile (the acting user, an existing participant, or the provider's `resolveByAccountId`) so client-supplied display fields and avatar URLs are never trusted; a typed handle resolves via the provider's `resolveByHandle`, falling back to a `placeholder:<name>` user (a distinct provider so it can't collide with a real account id). Username autocomplete searches handle/name/organisation and never the opaque account id.

**ORCID** (`auth/orcid.ts`, `auth/orcidUser.ts`, `orcidApi.ts`) differs from GitHub in instructive ways the interface absorbs cleanly: the **ORCID iD** is the `accountId` (and there is no handle, so the disambiguation tooltip shows the iD); login uses the `/authenticate` scope, whose token response already carries the iD and public display name, so basic sign-in needs no further call. ORCID provides **no avatar**, so one is synthesised via **Gravatar** — the SHA-256 of the researcher's public email (`d=identicon` returns the real photo when that email has a Gravatar, else a deterministic identicon); with no public email the iD is hashed instead. Reading the public email/employer and searching the registry use ORCID's **public API** (`pub.orcid.org`), which needs a client-credentials `/read-public` token that `orcidApi.ts` fetches and caches (refreshing on a 401). All public-API use is best-effort: login still succeeds (iD + name + identicon) if it fails. `ORCID_BASE_URL` points the whole flow at the ORCID sandbox for testing.

**Google** (`auth/google.ts`, `auth/googleUser.ts`) is an **OpenID Connect** login. The authorization-code exchange returns an `id_token` (a JWT) directly from Google's token endpoint; the provider base64url-decodes the JWT payload but deliberately **does not verify its signature** — per Google's docs, verification is unnecessary for the auth-code flow when the id_token is received directly from the token endpoint over TLS (TLS authenticates Google). The OIDC `sub` claim is the `accountId` (Google has no handle); the `name`/`email`/`picture`/`hd` claims fill the rest, so basic sign-in needs no userinfo round-trip. The `email` is stored on the `User` so the badge tooltip can show `<email> · google` (the opaque numeric `sub` is meaningless to a human), falling back to the `sub` when no email is known. The avatar is the `picture` URL captured at login — there is no way to derive one from the `sub`, and crucially **Google has no public lookup-by-id**, so the provider omits `resolveByAccountId` entirely. Re-resolving a stored `google:<sub>` reference (a presenter listed before they join, a chair added by reference, a premium-list entry) therefore relies on the known-users cache below; an account never seen on this server degrades to the badge silhouette. Google's directory is meeting-tier only (no admin/Workspace scopes are requested), mirroring ORCID's local-match design.

**Microsoft** (`auth/microsoft.ts`, `auth/microsoftUser.ts`) is the same **OpenID Connect** shape as Google on the Microsoft identity platform (Entra ID) v2.0 endpoints: the auth-code exchange returns an `id_token` we decode without verifying the signature (received directly from the token endpoint over TLS — the shared decoder lives in `auth/idToken.ts`). The `sub` claim is the `accountId` (no handle); `name`/`preferred_username`/`email` fill the profile. As with Google, the email — here `email || preferred_username` (the UPN), since Microsoft often omits the explicit `email` claim — is stored on the `User` so the badge tooltip shows `<email> · microsoft` rather than the opaque `sub`. Microsoft's id_token carries **no avatar** (a real photo needs a Microsoft Graph binary call), so — like ORCID — the avatar is a **Gravatar** off the account email (real photo if registered, else an identicon); the `gravatarUrl` helper is shared via `auth/gravatar.ts`. Like Google, Microsoft has **no public lookup-by-id**, so it omits `resolveByAccountId` (referenced accounts resolve from the known-users cache, else fall back to a `sub`-seeded identicon), and its directory is meeting-tier only. The tenant defaults to `common` (work/school + personal accounts); `MICROSOFT_TENANT` restricts it to a single tenant.

**Discord** (`auth/discord.ts`, `auth/discordUser.ts`) is a plain **OAuth 2.0** login (not OIDC), so it borrows GitHub's two-step shape rather than Google's id_token: the auth-code exchange returns an opaque access token, then a `GET /users/@me` bearer call fetches the profile. The Discord user **id** (a snowflake) is the `accountId`; the **username** — globally unique since Discord's 2023 discriminator removal — is the `handle`, so the badge tooltip shows `@username · discord` like a GitHub login (it is mutable, which is fine: a GitHub login is too, and the snowflake id stays the stable key). The display name is the `global_name` (falling back to the username). Only the `identify` scope is requested — the **email is never requested or stored**, so it can't leak via the tooltip. Unlike ORCID/Microsoft, Discord **supplies an avatar**: it is the CDN URL built from the id + avatar hash captured at login (`cdn.discordapp.com/avatars/<id>/<hash>.png`), with the silhouette as the no-avatar fallback — no Gravatar. Like Google, Discord has **no public lookup-by-id** with a user's own credentials, so it omits `resolveByAccountId` (referenced accounts resolve from the known-users cache, else fall back to the silhouette), and its directory is meeting-tier only.

**Known-users cache** (`packages/server/src/knownUsers.ts`). Because Google, Microsoft, and Discord can't look an account up by its id, a provider-agnostic process-wide `Map<UserKey, User>` records every real (non-placeholder) user the server has seen. It is populated at three points: the login callback (`recordUser` in `auth.ts`, covering users who log in but haven't joined a meeting), every meeting-user write (`ensureUser` in `meetings.ts`, the single central participant write — plus the chair-init path in `create()`), and boot (`MeetingManager.restore` iterates each restored meeting's participants, rebuilding the cache from the implicit persistence in meetings). It is consulted as a synchronous fallback by `resolveSelections` (`resolveUser.ts`, before the async provider round-trip) and by the premium-user resolver (`premiumDirectory.ts`, before the provider call, promoting any hit into that module's TTL cache). GitHub and ORCID benefit from the same fallback for free; the only post-restart gap is a user who logged in but never joined a meeting, who re-populates on their next request.

The routes are generic (`packages/server/src/auth.ts`):

1. `GET /auth/:providerId` — Look up the provider and redirect to its authorization URL. The GitHub provider requests the `read:user` scope only; the consent screen therefore mentions only profile data, no org-membership permission. In mock-auth mode (non-production, no provider configured) any `:providerId` just clears the logged-out flag and the mock middleware repopulates a fake user; outside mock-auth mode an unknown/unconfigured `:providerId` 404s.
2. `GET /auth/:providerId/callback` — Exchange the authorisation code for a profile via the provider, store the user **and any provider access token** in the session, fire a background directory warm, and redirect to the application.
3. `GET /auth/logout` — Destroy the session.
4. `GET /api/auth/providers` — Public list of `{ id, label }` for the login page (one button per enabled provider).
5. `GET /api/meetings/:id/preview` (`meetingPreview.ts`) — Public `MeetingPreview` of the meeting whose link a signed-out visitor followed, for the login page to name it. It is one of the routes in `publicRoutes.ts`, which come before the `requireAuth` that guards every other meeting route, and builds its response field by field rather than from `MeetingState`, so that a field added to the state stays private unless someone adds it here too.
6. `GET /api/me` — Return the current user from the session. Provider access tokens are server-only. `toClientUser()` in `session.ts` strips them before any response is shaped, and `toPlainUser()` reduces the session user to their profile wherever they are recorded in a meeting, cached, or broadcast, because meeting state is sent to every participant. `MeetingManager.restore` applies the same reduction to saved meetings, so a record saved with a token is overwritten at the next sync.

**Backward compatibility / migration.** Accounts predating the provider abstraction were stored GitHub-only: a `User` was `{ ghid, ghUsername, … }` and the `UserKey` was the bare lowercased login. Persisted data is upgraded lazily on read by `@tcq/shared`'s `migrate.ts` — a meeting/log document or a session is detected as legacy by shape (no `provider` field; an unprefixed key) and rewritten to the new form the first time it's loaded. The legacy data already carries the numeric `ghid`, so the upgrade is lossless: a user becomes `github:<ghid>`. Because that key isn't derivable from the old login key alone, a meeting's cross-references are re-keyed through a login→new-key map built from its own user records (`buildKeyRemap`), reused for the separately-stored log. Meetings are written back on the next sync; sessions are upgraded in place by a middleware on both the HTTP and Socket.IO paths so a returning user isn't forced to re-log-in; logs are upgraded in memory only. The premium list is not migrated — it stays a list of bare GitHub handles (matched against `user.handle` at runtime). The colon-based legacy detection is sound because legacy keys are bare GitHub logins, which never contain a colon.

**Alternatives considered:**

- **Passport.js** — Adds `passport`, `passport-github2`, and a serialise/deserialise abstraction. TCQ's own `AuthenticationProvider` interface is lighter than Passport's strategy/serialise machinery for the handful of OAuth providers in scope, and keeps the provider-neutral `User`/`UserKey` model under our control; Passport would be reconsidered if the provider count grew substantially.
- **Auth.js (NextAuth)** — Tightly coupled to Next.js. The standalone `@auth/core` exists but is less mature and less well-documented.

### Username Autocomplete Directory

The `/api/users/autocomplete` endpoint backs the user selector. It dispatches to the **searcher's provider** directory capability (`providerById(user.provider)?.directory`, an enabled-agnostic lookup so the GitHub seed directory still answers in mock-auth mode) and returns provider-neutral `DirectorySuggestion`s (`{ user, badge? }`). A provider with no directory returns nothing. GitHub's directory (`packages/server/src/githubDirectory.ts`) is a server-wide in-memory cache with two parts: per-user `userOrgs` (the orgs each searcher _publicly_ belongs to) and per-org `orgMembers` (the _public_ members of each org, each enriched with display name and company), filled on the user's behalf using their persisted OAuth access token. Internally it works in GitHub-shaped records and maps them to neutral suggestions at the boundary.

- **Per-org enumeration is a two-step pipeline** — REST `GET /orgs/{org}/public_members` returns the public membership (login + id + avatar_url) in pages of 100, then a batched GraphQL query against `user(login: ...)` aliases — also up to 100 logins per round-trip — fills in display name and company for each. Both calls work under the `read:user` scope alone; we deliberately don't request `read:org`. The cost of the split is one extra HTTP round-trip per page of members; the earlier `organization.membersWithRole` GraphQL path packed the same data into one query per page but required `read:org`, and the consent-screen friction wasn't worth it.
- **ACL** — when answering an autocomplete request, only `orgMembers` for orgs in the searcher's `userOrgs` are consulted. Because both lists are public-only, the ACL is "members of orgs the searcher has chosen to publicly belong to" — concealed memberships are invisible on both sides of the relation.
- **Three-tier search** — meeting users → caller's public-org members → global GitHub user search (`/search/users`, called on the user's behalf, only when tiers 1+2 don't fill the dropdown).
- **Reused for agenda import** — the import handler resolves each parsed presenter name against the same directory via `searchUsersLocal` / `resolvePresenterFromDirectory` (tiers 1+2 only; tier 3 is intentionally skipped) and binds the item to the real user only when there's exactly one match. This is why `searchUsersLocal` is split out from `searchUsers` — autocomplete and import share ranking semantics but not autocomplete's background cache-warm side-effect. Import does, however, **await** `warmDirectoryForUser` before resolving so a chair landing on a freshly restarted instance (the cache is in-process memory) still gets tier-2 hits — a multi-second wait is acceptable for a one-shot import but would ruin the keystroke-driven autocomplete UX, hence the asymmetry.
- **Token revocation** — every server-side call that uses the persisted token routes through a single helper. A 401 / "Bad credentials" response clears the token from the session in place, so subsequent requests degrade silently rather than retrying with a known-bad credential.
- **Mock-auth fallback** — in mock-auth mode, the directory returns matches from a hardcoded TC39 public-member seed list (`packages/shared/src/devUsers.ts`).

ORCID's directory (in `auth/orcid.ts`) instead searches the **global ORCID registry**: a query is matched first against ORCID participants already in the meeting, then — if it is a bare ORCID iD — resolved directly, otherwise passed to ORCID's `expanded-search` public-API endpoint (name/affiliation). Results dedupe by iD; the client shows an ORCID suggestion's iD only to disambiguate a duplicate (name, organisation) pair (since the iD is opaque). Registry results carry an identicon avatar; the real-email Gravatar is fetched when the pick is re-resolved via `resolveByAccountId`.

The directory is each provider's optional `directory` capability (`DirectoryCapability` in `auth/provider.ts`), so a provider could omit it entirely. Google, Microsoft, and Discord expose no directory TCQ can search with the scopes it requests, so theirs match only that provider's users already in the meeting.

### Markdown Subsystem

User-authored fields that render formatted (agenda item names, queue topics, session names, item conclusions, poll topics) accept a small inline subset of markdown. The subset is defined once in `packages/shared/src/markdown.ts` and consumed everywhere — by the Zod validators on the server, by the agenda import parser on the server, and by the `<InlineMarkdown>` renderer on the client — so the supported features can never drift between layers.

- **Parser stack** — `unified` + `remark-parse` + `remark-gfm` for parsing; `remark-rehype` + `rehype-raw` to produce a hast tree with inline HTML resolved into proper element nodes for rendering; `parse5` + `hast-util-from-parse5` to check raw HTML against the allowlist; `remark-stringify` (with GFM on) and `mdast-util-to-string` for the lenient "strip-and-reserialise" path.
- **Allowlist** — inline markdown only (text, soft/hard breaks, `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[text](url)`, autolinks) plus a small set of inline HTML tags (`ALLOWED_HTML_TAGS`), each with its own attribute allowlist (`ALLOWED_HTML_ATTRS_BY_TAG`: only `href` and `title` on `<a>` and `title` on `<abbr>`). URLs (markdown links and `<a href>`) must use `http:`, `https:`, or `mailto:`. The agenda prologue and epilogue use a wider block subset (`ALLOWED_BLOCK_HTML_TAGS` and its attributes), checked the same way.
- **Sanitise-then-validate at the write boundary, lenient on render** — every Zod helper in `packages/shared/src/messages.ts` chains `.transform(sanitiseInlineMarkdown)` (or the block variant) before the `superRefine(validate…)` check. Sanitisation rewrites disallowed HTML, markdown images, and links with disallowed URL schemes (`javascript:`, `data:`, …) into text nodes containing the original source — so the offending markup _appears as written_ rather than the save failing or the tag silently vanishing. The validator then surfaces a specific reason only for residual markdown-level problems that have no HTML form (a heading or list typed into an inline-only field, multiple paragraphs, …). The renderer (`<InlineMarkdown>` / `<BlockMarkdown>`) and the agenda import parser run inputs through `stripUnsupportedMarkdown` / `stripUnsupportedBlockMarkdown` first, which does the same escaping _plus_ flattens unsupported block constructs so legacy stored content keeps rendering.
- **No `dangerouslySetInnerHTML`** — the renderer walks the parsed hast tree and emits React elements directly. After the sanitise/strip pre-pass, no disallowed tag should reach the renderer; the inner-text fallback there is purely defensive.
- **Local date-times** — the renderers pass each text node outside code and links through `<LocalisedText>`, which shows zoned date-times in the viewer's time zone (see **Date-times** under Client Mechanisms). Detection runs on the parsed tree rather than the stored string, so the escapes added at the write boundary (`\[America/New\_York]`) are already gone. Plain-text copies of these fields (accessible labels, tooltips, notification bodies) go through `extractPlainText` with a `mapText` callback, which rewrites only prose text, so they skip code and links in the same way.

### Cross-Tab Auth Sync

The session cookie is shared across tabs in the same browser, so the server-side identity is always coherent — but each tab maintains its own React `AuthContext` user state. To keep all open tabs in sync after a login, logout, or dev-mode user switch, the client uses a `BroadcastChannel('tcq:auth')`. After every `/api/me` fetch, `AuthContext` compares the observed identity to a marker in `localStorage` (`tcq:auth:id`, holding the user key); on a mismatch, it updates the marker and posts an `auth-changed` message. Receiving tabs re-fetch `/api/me` rather than reloading, so ephemeral state (form drafts, scroll position, the open meeting view) is preserved. The new identity propagates from `AuthContext` into `MeetingContext`, and `useSocketConnection` re-handshakes the WebSocket because the user key is in its effect dependencies — necessary because socket auth is captured once at handshake from the session cookie.

## Logging and Observability

All logging goes through a small zero-dependency module (`packages/server/src/logger.ts`) that writes one JSON object per line to stdout. On the Container-Optimized OS host, the built-in fluent-bit agent (activated by the `google-logging-enabled=true` instance metadata flag) ingests container stdout/stderr and treats entries with a recognised `severity` field as structured `LogEntry` records, so no additional log-forwarding infrastructure is required.

Every entry carries `severity`, `message`, `time`, `service`, and — when `GIT_SHA` is set at deploy time — the deployment commit SHA. Callers add domain-specific fields alongside those defaults.

**Attribution.** Every log entry that names an acting user groups `provider`, `accountId`, `handle`, and `isAdmin` under a nested `user` field, so attribution stays together and does not collide with other top-level fields.

**HTTP access log.** A middleware (`httpLogger.ts`) emits one entry per response via `res.on('finish')`. The HTTP details go inside a top-level `httpRequest` object matching the [`LogEntry.HttpRequest`](https://cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry#HttpRequest) schema (`requestMethod`, `requestUrl`, `status`, `latency`, `protocol`, `responseSize`, `userAgent`, `referer`, `remoteIp`), which Cloud Logging renders inline in the Logs Explorer and exposes as queryable attributes. 2xx/3xx responses log at `INFO`, 4xx at `WARNING`, 5xx at `ERROR`. The uptime-probe path `/api/health` is skipped to avoid log spam.

**Socket.IO event log.** A per-socket middleware logs one entry per inbound event (`socket_event`), plus `socket_connected` / `socket_disconnected` at the connection lifecycle. Each entry carries the full payload under `args`, with entity IDs denormalised against the current meeting state — an `agenda:reorder` entry records the full agenda item being moved rather than an opaque UUID, a `queue:remove` records the full queue entry, `poll:react` records the selected option, `meeting:addChair` records the full user record of an account picked for it, and so on. A typed username is recorded as typed. Denormalisation is best-effort: unknown or stale ids are preserved verbatim so the entry still shows something useful.

**Periodic task log.** `MeetingManager` emits structured entries for its background work: `meetings_restored` at startup, `periodic_sync_completed` when the 30-second dirty-meeting sweep wrote at least one meeting, `expiry_sweep_completed` for the hourly 90-day cleanup, and a `NOTICE`-level `meeting_expired` per removed meeting. Failures in either sweep log at `ERROR` and the timer keeps running.

**Process-level error handlers.** `uncaughtException` and `unhandledRejection` handlers log at `CRITICAL` and exit with code 1 so the systemd-managed container restarts rather than letting the process continue in an undefined state. An Express error-handling middleware (`errorHandler.ts`) catches thrown errors from routes (including rejected async handlers in Express 5), logs the stack at `ERROR` alongside the `httpRequest` shape, and responds with a 500 JSON body.

**In-memory error ring (`errorBuffer.ts`).** Every `ERROR` or `CRITICAL` log line is mirrored into a 50-entry FIFO ring kept in process memory, alongside a monotonic counter of total errors recorded since startup. The ring is exposed through `GET /api/admin/diagnostics` so the diagnostics panel on the home page's Admin tab can surface recent failures without requiring access to Cloud Logging. State is process-local — when systemd restarts the container the ring resets, which is acceptable because the canonical record of errors lives in Cloud Logging. The buffer is bounded so a flood of errors can't grow memory unbounded; older entries are evicted FIFO and the counter still increments so admins can see that errors are happening even if the entries themselves have rolled off.

## Meeting ID Generation

Meeting IDs are generated using the `human-id` library, which produces 4 lowercase words — an adjective, noun, verb, and adverb — joined by hyphens (e.g. `brave-otters-swim-quickly`, `calm-foxes-hide-quietly`). With 300 million combinations, collisions are vanishingly unlikely. If a collision does occur with an active meeting, a new ID is generated.

## Deployment

### Target: Google Compute Engine VM (Container-Optimized OS)

TCQ runs on a single `e2-micro` VM in Google Compute Engine, with [Container-Optimized OS (COS)](https://cloud.google.com/container-optimized-os/docs) as the host. `e2-micro` is in GCP's Always-Free tier (744 hours/month per region in `us-east1`, `us-central1`, or `us-west1`), which covers a single VM running 24/7. COS auto-updates the OS and Docker on a managed schedule, has no package manager surface area, and ships with the Cloud Logging integration enabled by default — closest thing GCP has to a maintenance-free Linux VM.

The runtime layout on the VM is two Docker containers managed by systemd:

- **`tcq.service`** — the application itself. The systemd unit runs the image the last deploy pulled from Artifact Registry, with `--network=host`, `--env-file=/var/lib/tcq/env`, and `Restart=always` so a crash is recovered automatically.
- **`caddy.service`** — [Caddy 2](https://caddyserver.com/) as a reverse proxy in front of TCQ. Caddy obtains a Let's Encrypt certificate for the configured domain on first start and renews it on its own. Same `Restart=always` policy. Listens on `:80` and `:443`; `:80` is used for HTTP-01 validation and to redirect everything to HTTPS.

A static external IP is reserved for the VM so its address stays stable across stop/start cycles (DNS A record points at it). Firewall rules open only `tcp:80` and `tcp:443`; the application's port (`3000`) is bound to `127.0.0.1` inside the VM and never reachable externally.

**WebSocket handling:** Compute Engine doesn't impose a request-timeout cap (unlike Cloud Run's 60-minute limit). WebSockets stay open indefinitely until the network or one of the endpoints decides to drop them. Socket.IO's automatic reconnection still handles the cases where they do drop (network blips, laptop sleep) — the same way it would on any host.

**Logging:** with `google-logging-enabled=true` in the instance metadata, COS forwards container output to Cloud Logging with no agent install (see **Logging and Observability**), and `google-monitoring-enabled=true` does the same for Cloud Monitoring's metrics.

**Deployment:** `scripts/setup.sh` provisions the project and the VM, whose cloud-init writes the systemd units and the Caddyfile, and stores the server's environment in Secret Manager. A GitHub Actions workflow, started by hand, deploys any commit on `main`, so rolling back is deploying an older one: it builds the image from exactly that commit (or reuses the one already built for it), and has the VM fetch its environment from Secret Manager, pull the image by digest, and restart `tcq.service`. The workflow holds no secrets or stored credentials; it authenticates to GCP through Workload Identity Federation as a deployer whose rights are scoped to the image repository and this one VM. [DEPLOYMENT.md](DEPLOYMENT.md) describes both scripts, and its [Security Model](DEPLOYMENT.md#security-model) the layers that protect the deploy path.

**Why this shape over Cloud Run:**

Cloud Run was the original deployment target. It bills request-based vCPU-seconds, and a WebSocket counts as one long request — so the bill scales with `attendees × hours × 1 vCPU` regardless of CPU activity. For TCQ's 24-active-hour, 50–60-attendee meetings, two meetings/month consume the full 180,000 vCPU-seconds Always-Free budget. Compute Engine's `e2-micro` has fixed monthly free hours and no per-WebSocket-second billing, so meeting count is no longer a budget you watch — only RAM headroom on the single small VM.

**Alternatives considered:**

- **Cloud Run** — Hands-off serverless model and scales to zero, but per-WebSocket-second billing tightly couples per-meeting cost to vCPU. Two 24-hour meetings/month consume the entire vCPU free tier.
- **Fly.io** — Hobby-tier credit covers an always-on small VM (~$3/month). Globally distributed and WebSocket-friendly. Smaller resources than e2-micro and less integrated with the existing Firestore/Artifact Registry setup.
- **Oracle Cloud Free Tier** — 4 ARM Ampere cores + 24 GB RAM and 10 TB outbound, all always-free. Vastly more headroom than anything else, but requires running outside GCP (different account, different IAM model, less convenient Firestore access). Worth revisiting if TCQ ever outgrows e2-micro.
- **Cloudflare Durable Objects with WebSocket Hibernation** — DOs can hibernate connections; billing pauses while no messages flow. Architecturally interesting fit for the bursty mutation pattern, but a non-trivial rewrite (different runtime, different state model). Not justified at this scale.
- **Render free tier** — Spins down instances after 15 minutes of inactivity, with a ~30 second cold start. Bad UX for the first joiner of a meeting.
- **Railway** — $5/month credit, then paid. Not a real free tier for a 24/7 service.
- **Vercel** — Serverless functions with no persistent WebSocket support. Fundamentally the wrong deployment model for this application.
- **Cloudflare Workers** — Durable Objects could theoretically model each meeting, but the programming model is very different from standard Node.js and would add significant complexity.
- **GCP App Engine** — The standard environment supports WebSockets in the Node.js runtime, but its programming model expects per-request cleanup that doesn't fit a long-lived in-memory `MeetingState` map.

### Deployment Configuration

A single Dockerfile that:

1. Builds the shared types package.
2. Builds the frontend (Vite production build).
3. Builds the server (TypeScript compilation).
4. Runs the Express server, which serves the frontend as static files and handles WebSocket connections.

One process in one application container, beside Caddy's. The Express server serves the Vite-built static assets in production, so there is no need for a separate web server or CDN.

### Local Development

Local development requires only Node.js and npm: no Docker, no cloud services, no external databases, and no OAuth app, since the server runs in mock auth mode when no provider is configured. [CONTRIBUTING.md](CONTRIBUTING.md) walks through the setup.

**How local differs from production:**

| Concern               | Local Development                                                                                  | Production (Compute Engine VM)                                                |
| --------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Frontend**          | Vite dev server with HMR on a separate port; proxies API/WebSocket requests to the Express server  | Pre-built static files served directly by Express                             |
| **Server**            | Runs via `tsx watch` for automatic restart on file changes                                         | Compiled JavaScript in a Docker container, managed by systemd                 |
| **Persistence**       | Meetings and their logs written to JSON files (the `file` adapter); sessions held in memory        | Firestore (the `firestore` persistence adapter)                               |
| **OAuth**             | Mock auth, unless a provider's OAuth app is configured with a `http://localhost:3000` callback URL | A GitHub OAuth App configured with the production URL                         |
| **HTTPS**             | Not used; plain HTTP on localhost                                                                  | Terminated by Caddy in front of TCQ; Let's Encrypt cert auto-renewed          |
| **WebSocket timeout** | None; connections persist indefinitely                                                             | None at the host; Socket.IO reconnects transparently if the network drops one |

**Persistence adapter:** The persistence layer is behind a simple interface:

```typescript
interface MeetingStore {
  save(meeting: MeetingState): Promise<void>;
  load(meetingId: string): Promise<MeetingState | null>;
  loadAll(): Promise<MeetingState[]>;
  remove(meetingId: string): Promise<void>;
  appendLog(meetingId: string, entry: LogEntry): Promise<void>;
  removeLogEntry(meetingId: string, entryId: string): Promise<void>;
  loadLog(meetingId: string): Promise<LogEntry[]>;
  loadAllLogs(): Promise<Map<string, LogEntry[]>>;
}
```

Two implementations are provided:

- **`FileMeetingStore`** — Writes each meeting, and beside it its log, as JSON files in a local directory (`.data/meetings/` unless `DATA_DIR` names another). Used in development. Simple, inspectable, no dependencies.
- **`FirestoreMeetingStore`** — Reads and writes meeting documents, and their log subcollections, in Firestore (see **Meeting Log**). Used in production.

The active implementation is selected by the `STORE` environment variable (`file` or `firestore`), defaulting to `file` when not set.
