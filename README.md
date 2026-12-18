# TCQ — A Structured Meeting Queue

TCQ is a real-time web application for managing structured discussions during agenda-driven meetings. Among other things, TCQ solves the common problems caused by first-come-first-served participation systems (such as hand raising) wherein some participants have something to add to the current topic of discussion and some participants want to begin a new topic. It does this by providing a shared queue where participants can indicate how they plan to participate, while chairs control the flow of the meeting.

## Improvements Over the Original TCQ

This project is a clean-room reimplementation inspired by [the original TCQ](https://github.com/bterlson/tcq). Notable improvements are listed below; the [product requirements document](docs/PRD.md) describes each one in full.

### Queue interaction

- **Instant queue entry** ([bterlson/tcq#65](https://github.com/bterlson/tcq/issues/65)) — clicking an entry type, in a bar along the bottom of every tab, adds you to the queue at once and opens your topic for editing, with no form to fill in first. If you're called while still typing, you can finish your sentence on the floor.
- **Grouped queue** — entries sit under a header for each type, in priority order, with your own entries highlighted.
- **Inline editing** — agenda items and queue entries are edited in place.
- **Participant queue self-management** ([bterlson/tcq#69](https://github.com/bterlson/tcq/issues/69)) — participants can edit their own topics and move their own entries down to defer.
- **Changing types** — chairs can change an entry's type from its ⋯ menu, and an entry moved into another group takes that group's type.
- **Saved topics** — a **Saved** dropdown posts a stock topic, such as "👍 I support this. (EOM)", in one click.
- **EOM entries** — topics marked "end of message" are recognised however they're written and labelled for chairs to read out, and others can +1 them instead of queuing the same thing.
- **Now card** — the top of the Queue tab shows the current agenda item, speaker, and topic, and who is up next, large enough to read across a room. It also tells you when it's your turn, and the other tabs keep the speaker in view.
- **Agenda beside the queue** — in a wide window, the current session and everything after it are listed beside the queue, and a click or `a` hides them.
- **Live timers** — the current agenda item, topic, speaker, and poll count up, and the item's timer shows how it is doing against its estimate.
- **Chair dock** — every chair action sits in one bar along the bottom of every tab, led by a **Next speaker** that names who it will call.
- **Undo next speaker** — a toast after each advance, or `u` at any time before the next one, gives the floor back to a speaker cut short by mistake.
- **Queue copy and restore** — chairs can copy the queue as text and paste it back later, keeping each entry's author, or bring back what an earlier item left behind from the log.
- **Queue close/open** — chairs can close the queue to new entries.
- **Points of order** — anyone can say, at any time, that something is wrong with the meeting itself. It goes up at once at the top of everyone's screen, on every tab, and stays until a chair has dealt with it, without touching the queue or the speaker's time. Others with the same problem can +1 it. The chairs can't miss one: to them it is solid red, the edges of the window turn red, and their browser tab says that one is up.

### Agenda and meeting structure

- **Agenda import / export** — chairs can import an agenda from a TC39 agenda on GitHub or from a JSON file, and export it back to JSON. They choose what to add from it, with only what is new ticked, so an agenda can be imported again as late items come in.
- **Sessions** — session headers group agenda items into time blocks, showing how much time each has free or how far over it runs. In a wide window, a list of the sessions beside the agenda links to each. The meeting pauses at the end of each session until a chair resumes it, so that breaks don't count towards anyone's time.
- **Taking items out of order** — the dialog that advances the agenda can list everything still to come, so chairs can start a later item, or prolong a session with one, without leaving it.
- **Adding in place** — each row's ⋯ menu adds, edits, moves, and deletes agenda entries right where they belong.
- **Editable chair list** — chairs can add and remove other chairs during the meeting.
- **Carrying items over** — when an item runs out of time, or people are still waiting to speak, the dialog that ends it can add a continuation of it to a later session, showing how much time each has free. Its queue is saved with it, and returns when the meeting gets there. Chairs can also write the queue that any item will start with.
- **Agenda item conclusions** — advancing past an agenda item asks the chair to record what was concluded, and warns before clearing a non-empty queue. Chairs and the item's presenters can correct a conclusion later, in the log, which keeps the earlier versions.
- **Agenda prologue and epilogue** — free-form markdown sections above and below the agenda, for welcome notes, links, or reminders.

### Polls and meeting log

- **Customisable polls** ([bterlson/tcq#67](https://github.com/bterlson/tcq/pull/67)) — chairs choose each poll's options, emoji and label alike, and can copy the results.
- **Polls beside the meeting** — a running poll is a card in the corner of every tab, so people can vote and carry on with the meeting; anyone can hide it into a bar, and on phones it is a swipeable sheet. It closes with its agenda item, and shows everyone how it ended.
- **Poll requests** — participants can propose a poll for a chair to review and start.
- **Meeting log** — the Log tab reads as the meeting's minutes: each agenda item with its conclusion, the topics discussed, and poll results, grouped by session, with a contents list and links from the agenda's finished items. Once the meeting has concluded, its link opens the log, from the beginning.
- **Log export and printing** — download the log as Markdown, with a summary of who spoke for how long, or print the Log tab, or save it as a PDF, to get the whole of the minutes under the meeting's name and dates.

### Content and display

- **Inline markdown** — agenda items, topics, and other text support a safe subset of markdown.
- **Local date-times** — a date and time written with its time zone is shown in each viewer's own time zone.
- **Avatars** — people are shown with their avatars throughout.
- **Username autocomplete** — every input that takes a person suggests matches from the meeting and from the signed-in user's provider, such as their GitHub organisations or the ORCID registry.

### General UX

- **Multiple sign-in providers** — sign in with GitHub, ORCID, Discord, Google, or Microsoft.
- **Memorable meeting IDs** — meetings use human-readable word-based IDs (e.g. `calm-foxes-hide` or `brave-otters-swim-quickly`).
- **Meeting titles** — chairs can give a meeting a title, shown in the navigation bar.
- **Sharing** — **Share** gives a meeting's link, a QR code, and its ID in large type.
- **Joining and rejoining** — a link names its meeting before you sign in, and a mistyped one can be corrected on the spot. The home page takes a pasted link or an ID, and lists the meetings you've been part of, by whether they're in progress, coming up, or concluded.
- **Presentation mode** ([bterlson/tcq#22](https://github.com/bterlson/tcq/issues/22)) — choose **Present** from the menu, or press `f`, to project the meeting, with the Queue and Agenda tabs laid out as full-screen slides. The agenda follows the meeting as it moves on.
- **Keyboard shortcuts** — press `?` for the list, covering entering the queue, advancing the speaker and undoing it, and switching tabs.
- **In-app user guide** — a Help tab guides participants and chairs through the tool, in numbered sections with a contents list that follows the reader and links to every section.
- **Preferences** — keyboard shortcuts, notifications, theme, and saved topics, in one modal.
- **Browser notifications** — opt in to alerts for events such as your turn coming up or a poll starting.
- **Dark mode and high contrast** — light and dark themes, each with a high contrast version, following the system's dark mode and contrast settings unless you choose otherwise.
- **Phone layout** — on a phone, the tabs move to the bottom of the screen and slide out of the way while you scroll down, the queue's entry buttons and chair controls stay in reach, and whatever you write, from queue topics to conclusions, is written in a sheet above the keyboard.
- **Sticky navigation** ([bterlson/tcq#23](https://github.com/bterlson/tcq/issues/23)) — the navigation bar stays at the top of the page while you scroll.
- **Connection status** — the navigation bar says whether you're live, connecting, or disconnected, and how many connections the meeting has. While you're disconnected, buttons say why they can't be used, and nothing you press is sent later.
- **Error display** — errors appear as dismissible toasts, or as a full page when a meeting can't load, rather than failing silently.

### Technical and developer experience

- **Race condition prevention** — advancing the speaker or agenda is checked against what the chair saw, and debounced, so simultaneous or repeated clicks can't skip anyone.
- **Admin dashboard** — admins get an **Admin** tab listing active meetings, with server diagnostics, soft-delete and restore, and premium-user management.
- **Abuse limits** — rate limits and size caps bound what any one user or meeting can make the server do or store.
- **Structured production logging** — requests, Socket.IO events and what became of them, background tasks, and errors in people's browsers are logged as structured JSON for Cloud Logging.
- **Email alerts** — Google Cloud can email you when the site is down or the server logs an error.
- **Error tracking** — errors in people's browsers can be sent to Sentry, with what led up to each but not who it happened to or in which meeting.
- **Mock auth mode** — with no OAuth provider configured, development runs with a built-in user switcher; production fails closed instead.
- **Easy local development** — `npm install && npm run dev` is all it takes: no Docker, databases, or OAuth setup. A seed script fills a meeting with sample data, and an extensive test suite covers the server, the client, and the app end to end (see [`docs/TESTING.md`](docs/TESTING.md)).
- **Easy production deployment** — an interactive, idempotent setup script provisions everything on Google Cloud, and deploys, rollbacks included, are a button in GitHub Actions.
- **Well documented** — docs covering [local development](docs/CONTRIBUTING.md), [testing](docs/TESTING.md), [production deployment](docs/DEPLOYMENT.md), [architecture decisions](docs/ARCHITECTURE.md), [design choices](docs/DESIGN.md), and a complete [product requirements document](docs/PRD.md).

## Screenshots

<figure>
<figcaption>On the home page, join a meeting from a link or ID, create one, or rejoin one of yours, whether it's in progress, coming up, or concluded.</figcaption>
<img src="docs/screenshots/home-page.png" alt="Home page">
</figure>

<figure>
<figcaption>The speaker queue with priority-ordered entries from a participant's perspective, as someone replies to the topic being discussed.</figcaption>
<img src="docs/screenshots/queue-participant.png" alt="Queue tab">
</figure>

<figure>
<figcaption>The speaker queue with chair controls, below a point of order, in solid red with a red glow around the window until a chair deals with it, and a participant's poll request waiting for a chair to approve it.</figcaption>
<img src="docs/screenshots/queue-chair.png" alt="Queue tab with chair controls">
</figure>

<figure>
<figcaption>In a wide window, the agenda sits beside the queue, from the current session on. Here a participant has hidden a running poll, which stays a click away in the bar above the entry buttons.</figcaption>
<img src="docs/screenshots/agenda-beside-queue.png" alt="Queue tab with the agenda beside it">
</figure>

<figure>
<figcaption>On a phone, the tabs move to a bar along the bottom, and a chair's entry buttons and dock each take a single row above it.</figcaption>
<img src="docs/screenshots/queue-phone.png" alt="Queue tab on a phone">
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
<figcaption>The light and dark themes each have a high contrast version, used by default when the system asks for more contrast. Nothing in them is faded: finished items stay at full strength, and buttons that can't be used have dashed edges.</figcaption>
<img src="docs/screenshots/high-contrast.png" alt="Agenda tab in the high contrast light theme">
</figure>

<figure>
<figcaption>Preferences set the theme, keyboard shortcuts, which events send a notification, and saved topics.</figcaption>
<img src="docs/screenshots/preferences.png" alt="Preferences dialog">
</figure>

<figure>
<figcaption>The Agenda tab as a chair sees it, with a drag handle and a ⋯ menu on each row. Add item below in a row's menu opens the new item's form in place, beneath that row. Along the bottom, as on every tab, sit the chair dock and, above it, the bar for entering the queue, which says that only a Point of Order can be raised until the meeting starts.</figcaption>
<img src="docs/screenshots/agenda.png" alt="Agenda tab">
</figure>

<figure>
<figcaption>Sessions group a contiguous run of agenda items by capacity. Each session header says how much of its capacity is free, or how far over it the run goes, above a bar with a piece per item. Items already covered are dimmed, with their conclusions and links to their minutes in the Log, and the current item is highlighted, with its time measured against its estimate. The list beside the agenda links to each session, marks the one being read, and says where the meeting is.</figcaption>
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
<figcaption>An active poll in the corner of the page, where everything else stays in use. Each option has its count and a bar scaled to the most popular option.</figcaption>
<img src="docs/screenshots/active-poll.png" alt="Active poll">
</figure>

<figure>
<figcaption>On a phone, a running poll rises from the bottom of the screen as a sheet, leaving the speaker in view above it.</figcaption>
<img src="docs/screenshots/mobile-poll.png" alt="Active poll on a phone">
</figure>

<figure>
<figcaption>The Log tab reads as the meeting's minutes: a section per agenda item with its conclusion, the topics discussed, and the polls run, under the agenda's sessions. A contents list beside them marks the item being read.</figcaption>
<img src="docs/screenshots/meeting-log.png" alt="Meeting log">
</figure>

<figure>
<figcaption>The built-in user guide for participants and chairs, with a contents list that marks the section being read.</figcaption>
<img src="docs/screenshots/help.png" alt="Help tab">
</figure>

## Tech Stack

TCQ is written in strict mode TypeScript 6 throughout, organised as three npm workspaces. The client is a React 19 single-page app built with Vite 8, styled with Tailwind CSS 4, and uses React Router 7 for navigation. The server runs on Node.js 26 with Express 5 and pushes real-time updates over Socket.IO 4 (using MessagePack encoding), backed by express-session for login state. A shared workspace holds the Zod 4 schemas and the unified/remark/rehype markdown pipeline that both ends rely on. Authentication is via OAuth through a pluggable provider interface (GitHub, ORCID, Discord, Google, and Microsoft today). Persistent state lives in Google Cloud Firestore. Tests run under Vitest 5 (unit and integration) and Playwright (end-to-end), with ESLint 10 and Prettier 3 enforcing style and SVGO and oxipng optimising image assets. Lighthouse 13 measures how fast the app is in a real browser, and CI holds every change to its limits.

In production, TCQ runs as Docker containers on a Google Compute Engine VM (Container-Optimized OS), with Caddy 2 in front of it for automatic Let's Encrypt HTTPS and systemd keeping the processes alive. Container images are served from Artifact Registry, and the server's secrets live in Secret Manager. Errors in people's browsers can be tracked in Sentry, using version 11 of its React SDK. Deploys run from GitHub Actions, which authenticates to Google Cloud through Workload Identity Federation rather than a stored key.

## Quick Start

See [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for local development setup.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for production deployment instructions.
