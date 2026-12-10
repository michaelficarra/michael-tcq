# TCQ — A Structured Meeting Queue

TCQ is a real-time web application for managing structured discussions during agenda-driven meetings. Among other things, TCQ solves the common problems caused by first-come-first-served participations systems (such as hand raising) wherein some participants have something to add to the current topic of discussion and some participants want to begin a new topic. It does this by providing a shared queue where participants can indicate how they plan to participate, while chairs control the flow of the meeting.

## Improvements Over the Original TCQ

This project is a clean-room reimplementation inspired by [the original TCQ](https://github.com/bterlson/tcq). Notable improvements include:

### Queue interaction

- **Inline editing** — agenda items and queue entries can be edited in place without needing to delete and re-create.
- **Grouped queue** — entries sit under a coloured header for each type, in priority order, with how many entries it holds, so each type is named once rather than on every entry. Each entry's edit, delete, and type actions sit behind a ⋯ menu, from which chairs can change an entry to any type, which moves it as little as it must to keep the queue in priority order.
- **Instant queue entry** ([bterlson/tcq#65](https://github.com/bterlson/tcq/issues/65)) — clicking a queue type button immediately adds you to the queue with a placeholder topic, then opens inline editing. No modal form to fill out before joining.
- **Saved topics** — a **Saved** button beside the entry-type buttons opens a dropdown of your saved queue topics. Click one and it's posted to the queue immediately — ideal for short acknowledgements like "👍 I support this. (EOM)". Each saved topic has a configurable priority (New Topic, Reply, Clarifying Question, or Point of Order), and entries whose priority isn't currently valid (such as a Reply when no topic is active) are disabled in the dropdown. Up to five topics can be saved per user (stored locally per GitHub account).
- **EOM entries** — participants who want something on the record without speaking end their topic with "EOM" (end of message), as in "+1 for Stage 1 (EOM)". TCQ recognises the many ways people write it (`(EOM)`, `<EOM>`, `/eom`, `<end>…</end>`, `(end of message)`, and more), strips the marker, and shows an **EOM** label before the topic, so chairs can see at a glance which entries to read out and move past. Instead of queuing the same thing again, others can +1 an EOM entry with its 👍 button; their avatars appear beside the author's name, follow the entry into the Speaking section and the Log, and are cleared if its text is edited.
- **Participant queue self-management** ([bterlson/tcq#69](https://github.com/bterlson/tcq/issues/69)) — participants can drag their own entries downward to defer and edit their own topics inline.
- **Header-relative type changes** — a dragged entry takes the type of the group it's dropped into, so which side of a group header it lands on decides its type, even where both sides give the same order. While an entry is dragged, the group headers move to preview the drop, and the entry shows the type it would take.
- **Visual queue indicators** — point-of-order entries are highlighted with a red border and background. A user's own queue entries are shown with a teal left border.
- **Now card** — the top of the Queue tab is a card answering what everyone glances up to check: the current agenda item and how it is doing against its estimate; who is speaking, in what role (Presenter, Reply, Clarifying Question, and so on), and for how long; the topic they are responding to; and who is up next. The speaker and their timer are set larger than anything else on the tab, so they can be read from across a room.
- **Live timers** — the Queue tab shows count-up timers on the current agenda item, current topic, and current speaker. With an estimate, the agenda item's timer reads as time used of it (e.g. "12:41 of 30m") beside a bar that fills towards it, and is annotated with the projected end time (e.g. "expected to end by 14:30"). Once the estimate is exceeded, the bar and timer turn red. Active polls also display a count-up timer showing elapsed time since the poll was started.
- **Chair dock** — every chair action on the Queue tab sits in one bar along the bottom of the screen, ranked by how often it is used: a prominent **Next Speaker** that names who it will call and shows its `s` shortcut, then the agenda step, **Create Poll**, and a **Queue** menu for closing, copying, and restoring the queue.
- **Queue copy and restore** — chairs can copy the entire queue as text and paste it back later, preserving the original authors. Useful for saving and restoring queue state across breaks.
- **Confirmation on agenda advancement** — advancing to the next agenda item prompts for confirmation when the queue is non-empty, preventing accidental queue loss.
- **Queue close/open** — chairs can close the queue to prevent participants from adding new entries, then reopen it when ready. Participants can still raise a Point of Order when the queue is closed, as procedural interruptions are always permitted. The queue is closed by default before the meeting starts and automatically reopens when advancing to a new agenda item.

### Agenda and meeting structure

- **Agenda import / export** — chairs can import an agenda from a URL to a markdown document (e.g. a TC39 meeting agenda on GitHub) or from a local `.json` file, and export the current agenda back out to a `.json` file. Imports append to the existing agenda. URL import can optionally slot items into sessions that still have capacity; file import always appends in source order. The markdown parser extracts items from both numbered lists and markdown tables, preserving markdown formatting in item names. Export produces the same flat JSON format the file import accepts, so an exported agenda re-imports cleanly.
- **Sessions** — chairs can interleave named session headers (with a capacity in minutes) among agenda items. Each session visually groups the contiguous run of items that follow it, says tersely how much of its capacity remains ("40m remaining of 1h 30m", or "1h 15m over 2h" in red) or, once it's past, how long it took, and draws the items that fit as a bar with a piece per item, ending in striped red where the first item that doesn't fit begins.
- **Adding in place** — chairs add items and sessions below any row from its ⋯ menu, and at the end from the **Add item** button below the agenda; either way, the new entry's form opens right where it will go. The same menus edit, move, and delete rows, so everyday agenda work needs neither scrolling nor dragging.
- **Editable chair list** — chairs can edit the list of chairs from the Agenda tab during a meeting, adding or removing others (but not themselves), in a dialog opened beside the chairs' avatars.
- **Agenda item conclusions** — when advancing past an agenda item, chairs are prompted to record a free-form conclusion describing what was decided. Conclusions are saved on the item, snapshotted into the meeting log, and shown under past items in the agenda list. Revisiting a previously-concluded item pre-populates the dialogue with the saved conclusion so it can be edited or replaced.
- **Agenda prologue and epilogue** — chairs can attach free-form, sanitised-markdown sections above and below the agenda list for welcome notes, links, action items, or post-meeting reminders.
- **Agenda file format (JSON)** — used by both **Import from file…** and **Export** on the Agenda tab. The document is a flat, top-level JSON array of entries that mirrors the flat agenda data model. Each entry is a `session` (with a `capacity` in minutes) or a `topic` (with optional `presenters` names and a `duration` in minutes, fractional for completed items so an export re-imports exactly); every entry needs a `name`. There are no field aliases and no nesting — unknown fields are rejected.

  ```json
  [
    { "type": "session", "name": "Tuesday morning", "capacity": 90 },
    { "type": "topic", "name": "Welcome", "presenters": ["Chair"], "duration": 5 },
    { "type": "topic", "name": "Secretary's report", "presenters": ["Samina Husain"], "duration": 15 },
    { "type": "topic", "name": "Temporal update", "presenters": ["Philip Chimento"], "duration": 30 },
    { "type": "session", "name": "Afternoon", "capacity": 120 }
  ]
  ```

### Polls and meeting log

- **Customisable polls** ([bterlson/tcq#67](https://github.com/bterlson/tcq/pull/67)) — poll options (also known as temperature checks) are fully configurable per poll. Chairs can add, remove, and customise the emoji and label for each option, rather than being limited to a fixed set. Results can be copied to the clipboard.
- **Polls that step aside** — a running poll opens for everyone, but anyone can **Hide** it to follow the speaker and the queue, and bring it back with **Vote** from a pill on the card at the top of the Queue tab. On phones it rises as a sheet below the speaker, and hides to a bar along the bottom; swipe down on the sheet or up on the bar to move between the two.
- **Poll requests** — any participant can propose a fully-configured poll (topic, options, selection mode) with **Request Poll**. Chairs see pending requests under the current agenda item; clicking one opens it in the poll setup form to review, optionally edit, and **Approve & Start Poll**, or **Dismiss** it. Requesters can revise or withdraw their own.
  Requests are cleared when the agenda advances, and the meeting log records who requested an approved poll.

- **Meeting log** — the Log tab reads as the meeting's minutes: a section per agenda item, newest first, headed by the item's number, name, and the clock times it ran between, with its conclusion called out at the top, the topics discussed with their replies and clarifying questions nested beneath, and each poll's results as bars. Sections are grouped by day, and every time is shown in the viewer's own time zone, with the full date and time on hover.
- **Log export** — download the meeting log as a Markdown file with an automatically generated participant summary sorted by total speaking time.

### Content and display

- **Inline markdown** — agenda item names and queue entry topics support a limited subset of inline markdown: bold, italic, strikethrough, code, and links. Rendered in the UI wherever items are displayed.
- **Local date-times** — a date and time written with its time zone anywhere in user-authored text (e.g. a session named `Day 1 2026-12-08T10:00[America/New_York]`) is shown in each viewer's own time zone and regional format, with the original on hover.
- **Avatars** — user avatars are shown alongside names throughout the application.
- **Username autocomplete** — every user input (agenda presenters, chair list, dev user-switcher) shows a fuzzy-match dropdown backed by the searcher's own provider directory. For GitHub it prioritises users already in the meeting, then public members of the searcher's own GitHub organisations, then a fallback global GitHub user search using the searcher's OAuth credentials. For ORCID it searches meeting users plus the global ORCID registry by name and affiliation, and resolves a pasted ORCID iD directly. For Google and Microsoft it matches against that provider's users already in the meeting (neither exposes a public directory).

### General UX

- **Memorable meeting IDs** — meetings use human-readable word-based IDs (e.g. `brave-otters-swim-quickly`) instead of opaque random strings.
- **Meeting titles** — every meeting has a title, shown beside the logo in the navigation bar. It is the meeting's ID unless the meeting is given another when it is created, and chairs can rename it at any time by clicking it.
- **Sharing** — **Share** in the hamburger menu opens an **Invite people** dialog with the meeting's link and a **Copy link** button, a QR code that people in the room can scan with their phones, and the meeting ID in large type.
- **Joining and rejoining** — the home page's join field takes a pasted meeting link as well as an ID. Below it, every meeting the current user is associated with (chair, presenter, queue speaker, or anyone who's joined) is listed by title: under **Live now**, with its connection count and the agenda item under discussion, while anyone has it open and it hasn't concluded, and otherwise under **Recent**, with when it was last active (e.g. "5 min ago"). A returning user can re-enter a meeting without re-typing its ID and see at a glance which are in progress. Being added to the agenda by a chair is enough — the meeting shows up on the presenter's home page even before they've joined for the first time.
- **Presentation mode** ([bterlson/tcq#22](https://github.com/bterlson/tcq/issues/22)) — press `f` to enter fullscreen with all controls hidden, for projecting the meeting. The Queue tab is laid out for the room like a slide, scaled to fill the screen: the card showing what is happening now, with the head of the queue below it and how many more are waiting, all drawn as on the Queue tab but larger. A running poll is drawn as large too.
- **Keyboard shortcuts** — press `?` to see the full list. Quick keys cover entering the queue (`n`, `r`, `c`, `p`), advancing the speaker (`s`), switching tabs (`1`–`4`), toggling presentation mode (`f`), and opening Preferences (`,`). The queue's buttons show their keys. Can be disabled in the Preferences modal for users who find the key bindings intrusive.
- **In-app help page** — a Help tab explains how the tool works for both chairs and participants, with guidance on when to use each queue entry type.
- **Preferences** — a Preferences modal (in the hamburger menu or via `,`) lets users enable/disable keyboard shortcuts, opt into browser notifications, and choose a theme. Settings persist to `localStorage`.
- **Browser notifications** — opt in from Preferences to get alerts for major meeting events: your queue entry is next, your agenda item is coming up, the meeting has started, the agenda has advanced, a poll has opened, a clarifying question has been raised on your topic, a point of order has been raised, a poll has been requested (chairs), or the current agenda item has exceeded its time estimate.
  Each event has its own toggle, and clicking a notification brings up the meeting's tab. Permission is requested only when enabling, not on app load; if permission is revoked later, the preference self-heals back to off.
- **Dark mode** — a full dark colour palette across every view. Follows the operating system's `prefers-color-scheme` by default (switching live when the OS setting changes), and can be forced to Light or Dark via the Preferences modal — or set to Inverse System, which tracks the OS setting live but renders the opposite palette. Random picks a palette by coin flip on each page load, and Inverse Random renders the opposite of whatever Random drew.
- **Sticky navigation** ([bterlson/tcq#23](https://github.com/bterlson/tcq/issues/23)) — the navigation bar stays fixed at the top of the page when scrolling long agendas or queues.
- **Connection status** — the navigation bar says in words whether the meeting is **Live**, **Disconnected**, or **Connecting…**. While connected, hovering it shows the current number of active connections to the meeting. In presentation mode, which hides the navigation bar, the status moves to the bottom-right corner.
- **Error display** — server errors are shown as a dismissible banner or a full-page error (e.g. "Meeting not found") rather than silently failing.

### Technical and developer experience

- **Race condition prevention** — advancement events use precondition checks (current speaker/agenda item ID) to prevent double-advancement when two chairs click simultaneously. On the client side, the "Next Speaker" action is debounced and enters a brief cooldown after every speaker change, so chairs cannot accidentally skip a speaker via double-clicks, double-keypresses, or clicking just as a prior advancement arrives. Reordering uses UUID-based positioning instead of array indices.
- **Admin dashboard** — admins (configured via `ADMIN_USERNAMES` env var) get a dedicated **Admin** tab on the home page (hidden from non-admin users) showing a list of all active meetings with connection statistics. Deletions are soft: a deleted meeting becomes un-joinable and disappears from users' home-page meeting lists, but stays on the admin list rendered with a strikethrough and a **Restore** action until the normal 90-day retention sweep eventually purges it. A diagnostics panel alongside the meetings list shows server uptime, memory use, deployed git SHA, aggregate participant/connection counts, and the most recent ERROR/CRITICAL log entries — both panels refresh every 10 seconds so operators can triage problems without leaving the page.
- **Structured production logging** — every HTTP request, Socket.IO event, and periodic task emits a JSON line to stdout with a GCP `severity` value. HTTP entries use the `LogEntry.HttpRequest` shape so Cloud Logging renders method, URL, status, and latency as first-class fields. Authenticated entries include the acting user's provider, account id, and handle. Uncaught exceptions and unhandled promise rejections are logged at `CRITICAL` before the process exits so the instance can be recycled cleanly.
- **Mock auth mode** — in non-production environments with no OAuth provider configured, a built-in dev user-switcher allows testing with multiple identities without configuring GitHub OAuth. It's disabled in production, so a misconfigured deploy fails closed rather than auto-logging everyone in.
- **Modern, familiar tech stack** — built with React, Vite, Tailwind CSS, Express, and Socket.IO — widely known technologies that lower the contribution barrier. TypeScript throughout with strict mode.
- **Easy local development** — `npm install && npm run dev` is all that's needed to start developing. No Docker, no external databases, no OAuth setup required. Mock auth is automatic. A seed script populates a meeting with sample data for quick testing. An extensive test suite covers server logic, socket events, permissions, and UI components — see [`docs/TESTING.md`](docs/TESTING.md) for a breakdown of each suite.
- **Easy production deployment** — `scripts/setup.sh` is an interactive, idempotent bootstrap. It prompts for project details and provisions everything needed on Google Cloud (project, billing, APIs, Firestore, service accounts, Artifact Registry, the VM, a budget alert) — no hand-running `gcloud` commands, and partial progress survives Ctrl-C. After that, deploys happen from a button in GitHub Actions, which can ship any commit on `main`, so rolling back is just deploying an older commit.
- **Well documented** — comprehensive docs covering [local development](docs/CONTRIBUTING.md), [production deployment](docs/DEPLOYMENT.md), [architecture decisions](docs/ARCHITECTURE.md), and a complete [product requirements document](docs/PRD.md).

## Screenshots

<figure>
<figcaption>Join a meeting from a link or ID, create one, or rejoin a live or recent meeting from the home page.</figcaption>
<img src="docs/screenshots/home-page.png" alt="Home page">
</figure>

<figure>
<figcaption>The speaker queue with priority-ordered entries from a participant's perspective, as someone replies to the topic being discussed.</figcaption>
<img src="docs/screenshots/queue-participant.png" alt="Queue tab">
</figure>

<figure>
<figcaption>The speaker queue with chair controls, and a participant's poll request waiting for a chair to approve it.</figcaption>
<img src="docs/screenshots/queue-chair.png" alt="Queue tab with chair controls">
</figure>

<figure>
<figcaption>Presentation mode lays the Queue tab out for a projector, with the speaker and the head of the queue in type a room can read.</figcaption>
<img src="docs/screenshots/presentation-mode.png" alt="Queue tab in presentation mode">
</figure>

<figure>
<figcaption>Dark mode follows the system colour scheme by default, and can be overridden in the Preferences modal.</figcaption>
<img src="docs/screenshots/dark-mode.png" alt="Dark mode">
</figure>

<figure>
<figcaption>Preferences set the theme, keyboard shortcuts, which events send a notification, and saved topics.</figcaption>
<img src="docs/screenshots/preferences.png" alt="Preferences dialog">
</figure>

<figure>
<figcaption>The agenda tab as a chair sees it, with a drag handle and a ⋯ menu on each row. Add item below in a row's menu opens the new item's form in place, beneath that row.</figcaption>
<img src="docs/screenshots/agenda.png" alt="Agenda tab">
</figure>

<figure>
<figcaption>Sessions group a contiguous run of agenda items by capacity. Each session header says how much of its capacity remains, or how far over it the run goes, above a bar with a piece per item. Items already covered are dimmed, with their conclusions, and the current item is highlighted.</figcaption>
<img src="docs/screenshots/sessions.png" alt="Agenda with sessions">
</figure>

<figure>
<figcaption>Share in the menu invites people with a link, a QR code, and the meeting ID.</figcaption>
<img src="docs/screenshots/share-dialog.png" alt="Invite people dialog">
</figure>

<figure>
<figcaption>Press <code>?</code> to view all keyboard shortcuts.</figcaption>
<img src="docs/screenshots/keyboard-shortcuts.png" alt="Keyboard shortcuts">
</figure>

<figure>
<figcaption>Configuring a poll with customisable emoji and label options.</figcaption>
<img src="docs/screenshots/create-poll.png" alt="Create poll">
</figure>

<figure>
<figcaption>An active poll listing each option with its count and a bar scaled to the most popular option.</figcaption>
<img src="docs/screenshots/active-poll.png" alt="Active poll">
</figure>

<figure>
<figcaption>On a phone, a running poll rises from the bottom of the screen as a sheet, leaving the speaker in view above it.</figcaption>
<img src="docs/screenshots/mobile-poll.png" alt="Active poll on a phone">
</figure>

<figure>
<figcaption>The log tab showing a timeline of meeting events with speaker topics and durations.</figcaption>
<img src="docs/screenshots/meeting-log.png" alt="Meeting log">
</figure>

<figure>
<figcaption>Built-in help page explaining the tool for participants and chairs.</figcaption>
<img src="docs/screenshots/help.png" alt="Help tab">
</figure>

## Tech Stack

TCQ is written in strict mode TypeScript 6 throughout, organised as three npm workspaces. The client is a React 19 single-page app built with Vite 8, styled with Tailwind CSS 4, and uses React Router 7 for navigation. The server runs on Node.js 26 with Express 5 and pushes real-time updates over Socket.IO 4 (using MessagePack encoding), backed by express-session for login state. A shared workspace holds the Zod 4 schemas and the unified/remark/rehype markdown pipeline that both ends rely on. Authentication is via OAuth through a pluggable provider interface (GitHub, ORCID, Discord, Google, and Microsoft today). Persistent state lives in Google Cloud Firestore. Tests run under Vitest 5 (unit and integration) and Playwright (end-to-end), with ESLint 10 and Prettier 3 enforcing style and SVGO and oxipng optimising image assets.

In production, TCQ runs as Docker containers on a Google Compute Engine VM (Container-Optimized OS), with Caddy 2 in front of it for automatic Let's Encrypt HTTPS and systemd keeping the processes alive. Container images are served from Artifact Registry, and the server's secrets live in Secret Manager. Deploys run from GitHub Actions, which authenticates to Google Cloud through Workload Identity Federation rather than a stored key.

## Quick Start

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for local development setup.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for production deployment instructions.
