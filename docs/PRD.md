# TCQ — Product Requirements Document

TCQ is a real-time web application for managing a structured discussion queue during agenda-driven committee meetings. It enables chairs to control the flow of discussion and participants to queue themselves to speak on topics.

## User Roles

### Participants

All authenticated users are participants. They can:

- Join an existing meeting by its meeting ID
- View the agenda and current meeting state (current agenda item, current speaker, queue)
- Add themselves to the speaker queue with a topic description and entry type
- Edit their own queue entries
- Remove their own entries from the queue
- React during a poll

### Chairs

The meeting creator is the initial chair. In addition to all participant capabilities, chairs can:

- Create meetings
- Rename the meeting (see **Meetings → Meeting Title**)
- Edit the list of chairs (add or remove others, but cannot remove themselves)
- Add, edit, delete, and reorder agenda items
- Start the meeting / advance to the next agenda item
- Advance to the next speaker
- Edit, reorder, and remove any entry in the speaker queue
- Close and reopen the queue to prevent or allow new entries from participants
- Initiate, configure, and stop polls
- Copy poll results to the clipboard

### Admins

Admins are designated via server configuration, by either a GitHub username or a provider-qualified identifier (e.g. `github:12345`, `google:1057…`, `orcid:0000-0002-1825-0097`). In addition to all participant capabilities, admins can:

- Access an admin-only **Admin** tab on the home page — the active-meetings list, the diagnostics panel, and the Premium Users section (see **Admin Tools**).
- Soft-delete and restore any meeting (see **Admin Tools**).
- Edit the chair list for any meeting, even if they are not a chair themselves.
- Remove themselves from the chair list, including when they are the last chair (allowing an empty chair list).

Admins are also exempt from the per-user rate limits (see **Limits**), though not from the per-meeting ones.

Admin status is independent of the premium tier: a user can be either, both, or neither.

### Premium-tier users

The premium tier is a user-visible status that may gate additional features over time. It is managed by admins at runtime (see **Admin Tools → Premium Users**) and confers **no additional permissions or capabilities beyond a regular participant**. Premium status is independent of the admin role: a user can be either, both, or neither.

Two initial visual treatments mark a premium user, both visible to every participant in the meeting (not only to the premium user themselves):

- A verification-style badge is shown after the user's display name **everywhere their name appears** (see the canonical list under **Authentication → Display Names & Avatars**). The badge gently pulses in a heartbeat rhythm (disabled when the viewer prefers reduced motion) and surfaces a `TCQ Premium™` tooltip on hover.
- Queue entries belonging to a premium user have a soft animated colour glow behind the row.

## Authentication

### Providers & Login

Users authenticate via OAuth. The application supports multiple authentication providers and the login page shows one login button per configured provider, each in the provider's brand colour with its logo — currently **GitHub**, **ORCID**, **Discord**, **Google**, and **Microsoft** (in that order, each below the previous; every button reads "Sign in with …", and the Google and Microsoft buttons additionally use their mandated white variants).

When an unauthenticated user follows a deep link to a specific page (e.g. a meeting URL), completing login returns them to that page rather than the home page.

### Identity & Namespacing

A user's display name, account identifier, and organisation (as supplied by their provider) are used as their identity within the application. Their identity is namespaced by provider, so accounts from different providers never collide.

Each provider contributes an account identifier: GitHub users are identified by their login (handle), and Discord users by their globally-unique username (handle); **ORCID**, **Google**, and **Microsoft** users have no handle, so their provider account identifier (ORCID iD / Google account id / Microsoft account id) is the identifier.

### Display Names & Avatars

Wherever a user is shown — the "user badge", which is an avatar plus name (and organisation) — the badge appears in the queue entries, the current speaker, the current topic, agenda item presenters, the chair list, the navigation bar and user menu, the meeting log, and poll tooltips.

The **visible label is the person's display name**, never the raw account identifier: a GitHub user shows their display name (falling back to their login only when they have no display name set), a Discord user likewise falls back to their username, and an ORCID, Google, or Microsoft user shows their display name (falling back to their bare identifier only when the provider exposes no name for them).

Avatars are provider-specific: a Google user's avatar is the profile picture supplied by Google at sign-in, and a Discord user's is the avatar supplied by Discord; ORCID and Microsoft supply no avatar, so theirs comes from Gravatar (their photo when their email is registered with Gravatar, otherwise a generated identicon). Avatars are hidden gracefully if the image fails to load.

### Disambiguation Tooltip

Anywhere a user's name is shown, hovering it reveals a tooltip with the most recognisable identifier the provider offers, suffixed with the provider, so two people with the same display name can be told apart:

- a GitHub user's `@handle` or a Discord user's `@username` (e.g. `@nelly · discord`);
- a Google or Microsoft user's email (the UPN for Microsoft) (e.g. `someone@gmail.com · google`, `ada@contoso.com · microsoft`), since their account ids are opaque identifiers that mean nothing to a human — falling back to that id only when no email is known;
- and otherwise the bare account identifier (e.g. `0000-0002-1825-0097 · orcid`).

Where an avatar is shown without a name beside it, as among an EOM entry's +1s, hovering it shows the person's display name followed by this tooltip in parentheses (e.g. `Ada Lovelace (@ada · github)`).

Note a Google or Microsoft user's email is therefore visible to other participants who hover their badge.

### Known-Users Cache

Because Google, Microsoft, and Discord (unlike GitHub and ORCID) offer no public way to look up an account by its identifier, the names and avatars of users who are _referenced_ in a meeting before they themselves sign in (a presenter listed on the agenda, a chair added by reference, a premium-list entry) are filled in from a **known-users cache**: any account that has been seen on the server before (it logged in, or joined any meeting) shows its real name and avatar wherever it's referenced. An account never seen on this server shows the generic placeholder (a silhouette, or for Microsoft an identicon) until it next appears. This applies to all providers but matters most for Google, Microsoft, and Discord.

### Mock Auth (Development)

In a non-production environment with no authentication provider configured, the server runs in mock auth mode with a fake user, allowing development without creating an OAuth App. In mock auth mode, a dev user-switcher in the navigation bar allows switching between different mock identities, and the login page shows a single, visually distinct "Enter dev mode" button rather than a provider button. Mock auth never activates in production: a production deployment that is missing its OAuth credentials fails closed (no login is possible) rather than silently granting everyone the admin mock identity.

### Cross-Tab Session Sync

Logging in, logging out, or switching mock users in one browser tab is reflected in all other open tabs of the same browser without losing in-progress edits (form drafts, scroll position, open meeting view).

## Home Page

The home page is organised into tabs: **Home**, an admin-only **Admin** tab (between **Home** and **Help**; see **Admin Tools**), and **Help**. The active tab is reflected in the URL fragment.

The **Home** tab leads with a single row for joining or starting a meeting:

- **Join** — a field that takes a pasted meeting link or a meeting ID, and a "Join" button. A link is any address with a `/meeting/{id}` path, from any host and with or without its scheme, query, or fragment; the ID is read from that path. Anything else is taken as an ID. Validates that the meeting exists before navigating to it.
- **New meeting** — after the word "or", a "New meeting" button that opens a small popover beneath it. The popover holds an optional "Title" input, which takes focus as it opens; a note that the user will be the meeting's first chair and can rename it later; a "Cancel" button; and a "Start meeting" button that creates a meeting with the current user as the sole chair and redirects to it (see **Creating a Meeting**). Pressing Enter in the title input also creates the meeting. Pressing Esc or "Cancel", clicking outside the popover, or pressing "New meeting" again closes it; Esc and "Cancel" return focus to the "New meeting" button. Each time it opens, the title input starts empty. If the meeting can't be created, the popover stays open and an error toast says why.

On narrow screens the row wraps: "New meeting" takes its own line, at full width, beneath the field and "Join".

Below the row, the home page lists every meeting the current user is associated with — as a chair, an agenda-item presenter, a queue speaker, or anyone who has joined via socket — in 2 lists, each ordered most-recently-active first. Each meeting is shown by its title, and clicking anywhere on its entry opens it.

- **Live now** — meetings at least one client is connected to, unless the meeting has concluded (see **Meetings → Meeting Flow**). Each row leads its title with a green dot, and shows "Live · N", where N is the current count of connected sockets; what is being discussed, as "Now:" and the current agenda item's name, while an item is current; and a "Rejoin" button.
- **Recent** — every other meeting. Each row shows the meeting's ID beneath its title, unless the title is the ID; its last activity: a relative duration since anyone last interacted with the meeting (e.g. "5 min ago"; see **Persistence** for what counts as an interaction); and a "Rejoin" button, drawn less prominently than a live meeting's.

A list with no meetings is hidden, so a user with no associated meetings sees neither. The lists refresh every 10 seconds while the home page is open, moving meetings between them as clients connect and disconnect and as meetings conclude or resume.

The **Help** tab is available on the home page as well as inside a meeting (see **Navigation**).

## Meetings

### Creating a Meeting

An authenticated user clicks "New meeting" on the home page, optionally gives the meeting a title (see **Meeting Title**), and clicks "Start meeting" to create a meeting with themselves as the sole initial chair; without a title, the meeting is titled with its ID. The system generates a meeting ID consisting of a short sequence of memorable, easily distinguished words. After creation, the user is taken directly to the new meeting's Agenda tab so they can immediately add agenda items and additional chairs.

### Meeting Title

Every meeting has a plain-text title that names it for everyone in it. A meeting created without a title is titled with its ID until a chair renames it, for example to "TC39 112th plenary". The title is shown in the navigation bar beside the logo, and is truncated with an ellipsis when the bar runs short of room (the full title appears on hover). It is hidden on narrow screens, where the bar has no room for it. Leading and trailing whitespace is trimmed.

Participants see the title as plain text. Chairs see it as a button, which takes no more room than a participant's title and is highlighted on hover or keyboard focus. It opens a **Rename meeting** dialog with a "Meeting title" input prefilled with the current title; the empty input shows the meeting ID as its placeholder. **Save** applies the new title for every participant in real time; saving an empty title titles the meeting with its ID again. **Cancel** closes the dialog without changes, and each time the dialog opens it starts from the meeting's current title. A chair who loses chair status while the dialog is open sees it close.

### Sharing a Meeting

**Share** in the hamburger menu (see **Navigation**) opens an **Invite people** dialog, available to everyone in the meeting. Its heading reads "Invite people to {title}". It contains:

- the meeting's link, in a read-only field that selects its whole contents when focused, beside a **Copy link** button that copies the link to the clipboard and confirms with a brief "Copied" message (or reports a failure);
- a QR code encoding the link, drawn dark on a white ground in both themes so that phone cameras can read it;
- the meeting ID in large type, wrapping between its words, with the line "Join at {host} with this ID, or scan the code."

### Joining a Meeting

Any authenticated user can join a meeting by entering its meeting ID or by navigating to the meeting's permalink (which includes the meeting ID in the URL). Upon joining, the user receives the full current meeting state and all subsequent real-time updates.

If a user navigates to a non-existent meeting, a clear error page is shown with a link back to the home page (see **Error Handling**).

### Meeting Flow

1. A chair creates a meeting and shares it with participants (see **Sharing a Meeting**).
2. Participants join.
3. The chair clicks **Start Meeting** in the chair dock (see **Queue → Chair Dock**) to advance to the first agenda item; its first presenter, if any, becomes the current speaker (see **Agenda → Presenters**).
4. Participants enter the queue to discuss the item.
5. The chair advances through the queue.
6. When discussion on an agenda item is complete, the chair clicks **Next Agenda Item**. A confirmation dialogue always opens (regardless of queue state) so the chair can record a free-form conclusion for the outgoing item; if entries remain in the queue, the dialogue also warns that they will be cleared and shows the entry count. The conclusion textarea is focused automatically when the dialogue opens, and Ctrl/Cmd+Enter inside it submits the dialogue (equivalent to clicking **Advance**) so chairs can advance without leaving the keyboard. On confirming, the next item's first presenter (if any) becomes the current speaker (see **Agenda → Presenters**), the queue and current topic are cleared, the conclusion is saved on the outgoing item, and a snapshot of the conclusion appears in the meeting log for that "Finished" entry. On the final agenda item the advance button instead concludes the meeting: confirming advances past the final item so a conclusion can still be recorded for it, and the meeting enters a "concluded" state — no current agenda item, but distinct from the pre-start state. The queue view shows "Meeting concluded — add a new agenda item to continue." Adding a new agenda item after every existing agenda item while in the concluded state auto-activates it (no separate Start Meeting click needed). An item added before an existing agenda item is not activated, since the items after it are already complete, and adding a session header never is — sessions are never the current item.
7. This repeats until the agenda is exhausted.

Before the meeting is started, the queue view displays "Waiting for the meeting to start...", chairs see a **Start Meeting** button in the chair dock, and only Points of Order can be added to the queue (see **Queue → Point of Order Only When No Agenda Item Is Current**). On every agenda item the chair dock holds an advance button instead; it reads **Next Agenda Item** when more items remain and **Conclude meeting** when on the final item.

## Navigation

The meeting view has four tabs:

- **Agenda** — displays the chairs, the agenda's prologue and epilogue, and the ordered list of agenda items and sessions, with controls for managing them for chairs.
- **Queue** — displays a card showing what is happening now (the current agenda item, with a **Request Poll** button for participants, or, while a poll runs, a pill that brings it back once hidden; the current speaker; the current topic; and who is up next), the speaker entry controls, and the speaker queue, and for chairs, the chair dock with every chair action (see **Queue → Chair Dock**).
- **Log** — the meeting's minutes: a section per agenda item, newest first, recording its conclusion, the topics discussed, and the polls run.
- **Help** — explains how to use TCQ, with separate participant and chair sections. The participant section covers joining a meeting, inviting people, reading the agenda, the speaker queue and its entry types, polls, the meeting log and export, presentation mode, and keyboard shortcuts. The chair section adds: creating and renaming a meeting, managing chairs and agenda items (including agenda import and grouping items into sessions), running the meeting (Start Meeting, Next Speaker, Next Agenda Item), copying and restoring the queue, closing and reopening the queue, and running polls. The chair section is shown to chairs in a meeting and to everyone on the home page.

The active tab is indicated with a teal underline. A top navigation bar shows the TCQ logo, the meeting's title (see **Meetings → Meeting Title**), the tab toggles, the connection status (see **Real-Time Updates**), and the user menu (user badge and a hamburger menu button in OAuth mode, or a clickable user badge with user-switcher form alongside the hamburger menu in mock auth mode). The hamburger menu opens a dropdown with Share (inside a meeting, once it has loaded; see **Meetings → Sharing a Meeting**), Preferences, Report an issue, and Log out entries; the Report an issue entry opens the project's GitHub repository in a new tab. Clicking anywhere outside the dropdown dismisses it. The Help tab is also available on the home page.

The active tab is reflected in the URL as a hash fragment (`#queue`, `#agenda`, `#log`, `#help`). Switching tabs pushes a new browser-history entry, so the back button returns to the previously viewed tab rather than leaving the meeting. The browser back/forward buttons update the active tab in place without pushing further entries. An empty or unrecognised hash resolves to the Queue tab.

## Dialogs

The application's dialogs (preferences, the keyboard-shortcuts reference, rename meeting, invite people, the agenda-advance confirmation, poll setup, the running poll, moving an agenda entry, managing chairs, and admin delete-confirmation) are modal: while one is open keyboard focus is trapped inside it, and it can be dismissed by pressing Esc, clicking outside it, the platform back gesture, or its own close/cancel control, with focus returning to whatever opened it, or, if a menu item opened it, to the button that opened the menu.

Dialogs built around a field (rename meeting, invite people, the agenda-advance confirmation, and moving an agenda entry) open with focus in that field. Dialogs whose first control would otherwise be a choice or an action (preferences, the keyboard-shortcuts reference, the running poll, managing chairs, admin delete-confirmation, and the prologue and epilogue confirmations described under **Agenda Prologue and Epilogue**) open with focus on their title instead, so that a screen reader announces the dialog, no control appears selected before the user has chosen it, and a stray Space or Enter changes nothing; the first Tab reaches the dialog's first control.

## Dates and Times

Every date and time TCQ shows is in the viewer's own time zone. Day and month names are in English, like the rest of the interface, but the order of day and month and the choice of a 12- or 24-hour clock follow the viewer's own locale. A viewer whose browser prefers French sees "Wed, 9 Dec, 00:00" rather than "mer. 9 déc., 00:00", and a viewer in the United States sees "Wed, Dec 9, 12:00 AM". Where English has no regional variant for the viewer's region, international English conventions (day before month) are used, still with the viewer's own clock.

## Markdown & Links

### Inline markdown

Agenda item names, queue entry topics, session names, agenda item conclusions, and poll topics support a limited subset of inline markdown: **bold**, _italic_, ~~strikethrough~~, `code`, [links](<>), bare-URL autolinks, and a small set of inline HTML tags (`<a>`, `<b>`, `<strong>`, `<i>`, `<em>`, `<u>`, `<s>`, `<del>`, `<ins>`, `<sub>`, `<sup>`, `<code>`, `<dfn>`, `<abbr>`, `<br>`). The canonical allowlist (and the URL scheme allowlist for links — `http:`, `https:`, `mailto:`) lives in `packages/shared/src/markdown.ts`.

Disallowed HTML, markdown images, and links with disallowed URL schemes (e.g. `javascript:` or `data:`) are **escaped to their literal source** at the write boundary — the user's text appears as written, with angle brackets and parentheses visible, rather than the save failing or the tag silently vanishing. So `<script>alert(1)</script>` typed into an agenda item name is stored and rendered as the visible text `<script>alert(1)</script>` (no script executes; no element is created). The strict validator still rejects markdown-level constructs that have no HTML equivalent in this context: submitting a heading, list, table, blockquote, code block, or multiple paragraphs in an inline-only field surfaces a specific error like _"Headings are not supported"_. Rendering is **lenient**: legacy stored content that pre-dates the validator is escaped or flattened to its supported subset rather than crashing the page. Agenda import is also lenient — disallowed nodes inside an imported item name are escaped to visible text, not cause to reject the import.

### GitHub issue and PR link prettification

GitHub issue and PR links get a display-time prettification: when the source is a bare URL autolink or a `[url](url)`-style link with no custom text, a URL of the form `https://github.com/<org>/<repo>/(issues|pull)/<number>` renders as `org/repo#number` (e.g. `tc39/ecma262#3776`). Links with author-supplied text (e.g. `[the PR](url)`) are rendered as written. Sub-views such as `/files` or `/commits/...` are not shortened. The link target is unchanged — only the displayed text differs.

### Local date-times

A date and time written with its time zone or UTC offset in any user-authored text is shown in each viewer's own time zone and locale, so remote participants never need to convert meeting times by hand. A chair can name a session `Day 1 2026-12-08T10:00[America/New_York]`, and a viewer in Tokyo sees `Day 1 Wed 9 Dec, 00:00` (see **Dates and Times**). The converted time is underlined with a dotted line, and hovering over it shows the text as it was typed.

The recognised form is an ISO 8601 / RFC 9557 date-time: a date `YYYY-MM-DD`, then `T` (or a space), then a time `HH:MM` with optional seconds and fractional seconds, then a zone. The zone is a UTC offset (`Z`, `-05:00`, `+05:30`), a time zone in square brackets (`[America/New_York]`, `[+05:30]`), or an offset followed by a bracketed time zone (`-05:00[America/New_York]`). Examples: `2026-12-08T15:00Z`, `2026-12-08T10:00-05:00`, `2026-12-08T10:00[America/New_York]`. The converted form includes seconds only when the original did, and the year only when it differs from the current year.

Anything else is shown exactly as typed. This includes a date-time with no zone (which names no particular moment), a date or a time on its own, compact forms such as `20261208T100000Z`, a date-time that does not exist (`2026-02-30T10:00Z`, `2026-12-08T24:00Z`), an unknown time zone, an offset that contradicts its bracketed time zone (`2026-12-08T10:00-08:00[America/New_York]`), and a date-time run together with surrounding letters or digits. Text in inline code, code blocks, and link text is also shown as typed, so code samples and URLs are never altered.

When a daylight-saving change makes a wall-clock time in a named time zone ambiguous, a time that occurs twice resolves to its first occurrence, and a time that is skipped moves forward by the length of the gap (`2026-03-08T02:30[America/New_York]` is 03:30 EDT). An explicit offset selects the second occurrence of a repeated time (`2026-11-01T01:30-05:00[America/New_York]`).

Conversion applies wherever user-authored text is displayed: agenda item names and conclusions, session names, queue topics, the agenda prologue and epilogue, poll topics and option labels, the log, browser notifications, and the accessible labels and tooltips that repeat these fields. Editors, saved topics, Copy Queue and the log's remaining-queue snapshot, Copy Results, the log export, and the agenda export all keep the text as typed.

### Block markdown (prologue & epilogue)

The agenda prologue and epilogue (see **Agenda → Agenda Prologue and Epilogue**) accept a wider subset of markdown than the inline allowlist: paragraphs, headings (h1–h6), ordered and unordered lists (including nesting), thematic breaks (`---`), blockquotes, fenced code blocks, GFM tables, `<details>`/`<summary>` disclosure blocks, plus everything from the inline subset (bold, italic, code, links, autolinks, line breaks, allowed inline HTML). Every supported markdown construct's corresponding raw-HTML tag is also accepted, so authors can write `# heading` or `<h1>heading</h1>` interchangeably. Anything outside the allowlist — images, generic structural tags (`<div>`, `<span>`), XSS-vector tags/attributes (`<script>`, `<iframe>`, `<form>`, `on*` handlers, `style`, `class`, `id`, …), and `javascript:` / `data:` link schemes — is escaped to its literal source so the original markup appears as written; no element is created and nothing executes.

### External links

Any link that points to a destination outside the application — whether it appears in a user-generated markdown field (agenda item names, queue topics, conclusions, session names, poll topics) or in the application chrome itself (e.g. the hamburger menu's Report an issue entry) — opens in a new tab/window with `rel="noopener noreferrer"` and displays a small northeast-facing arrow indicator next to the link text so users can tell, before clicking, that the link leaves TCQ.

## Agenda

The agenda is an ordered list of entries. Most entries are **agenda items**; interleaved among them chairs may also add **session headers** that group a contiguous run of items by capacity (see "Sessions" below). Each agenda item has:

- **Name** — the title of the item.
- **Presenters** — zero or more users who will introduce/present it (each shown with their avatar). When the meeting advances to the item, the first presenter, if any, becomes the current speaker; if the item has no presenters, advancement leaves the floor open and no current speaker is set until someone enters the queue.
- **Duration** (optional) — how long the item takes. Before an item is reached, this is an estimate, entered in whole minutes, of how long it will take; once the chair advances past the item, the estimate is automatically replaced with the exact elapsed time, so the agenda's estimates self-correct as the meeting progresses. Durations are always displayed rounded to the nearest minute, but the exact elapsed time is kept so that totals (such as a session's used time) don't accumulate rounding error. The agenda list labels the value as "Estimate" for current and future items and as "Duration" for past items.
- **Conclusion** (optional) — free-form text recording what was decided or concluded for the item. It is set or edited only via the Next Agenda Item confirmation dialogue (see **Meeting Flow**); it is shown at the top of the item's section in the meeting log and underneath the item in the agenda list once the item has been advanced past. If an item that already has a conclusion becomes the current item again (e.g. via reorder), the dialogue's textarea is pre-populated with the previously stored conclusion so the chair can edit or replace it.

### Chair Management

The Agenda tab shows the chairs next to the "Chairs" heading as a compact, overlapping stack of avatars. Each avatar carries the chair's name, shown on hover and read by screen readers; the stack spreads apart while hovered so each avatar can be seen whole, the viewer's own avatar comes first, and chairs past the eighth are summarised as "+N". Chairs and admins also see a **Manage** button beside the stack, which opens a dialog listing every chair by avatar and name:

- **Add** — an "Add a chair" username input at the bottom of the dialog. The input shows an autocomplete dropdown of fuzzy matches as the user types (see "Username Autocomplete" below). When OAuth is configured, new usernames are validated against the GitHub API. The input clears after each addition, so several chairs can be added in turn.
- **Remove** — a **Remove** button on each chair's row. Pressing it asks "Remove [name] as a chair?" in place on that row, with **Remove** and **Keep** buttons; the chair is only removed once confirmed.

For regular chairs: they cannot remove themselves from the list (no Remove button is shown on their own row), and at least one chair must remain. Admins bypass both restrictions — they can remove any chair, including themselves, even if it leaves the chair list empty. Someone who stops being a chair or admin while the dialog is open loses it.

### Agenda Management (Chair Only)

Chairs' controls for adding sit where what they add appears. Below the agenda, an **Add item** button opens the form for a new item at the end of the agenda, which takes the button's place until it closes; the ▾ menu attached to the button offers **Add session**, **Import from URL…**, and **Import from file…**. A **+ Prologue** button above the agenda and a **+ Epilogue** button beside **Add item** appear while that section is unset (see **Agenda Prologue and Epilogue**). An **Export** button at the end of the chairs' row, styled like the Log tab's, exports the agenda while it is non-empty (see **Agenda Import & Export**).

Each agenda item and session header has a ⋯ menu offering **Edit**, **Add item below**, **Add session below**, **Move to…**, and **Delete**. On a device that can hover, the ⋯ button shows only while its row is hovered or holds keyboard focus; on a touch device it always shows. The menu is keyboard-operable: it opens with focus on its first action, the arrow keys, Home, and End move between actions, and Esc closes it, returning focus to the ⋯ button.

New entries can also go anywhere after the first row: a row menu's **Add item below** and **Add session below** open the form for that kind of entry just below the row. An entry meant to go first is added and then moved there. The form opens in the agenda list where the entry will go, with its name field focused; Enter saves it and Esc, or its Cancel button, closes it. If another chair deletes the entry the form was opened after, the form keeps its draft and stays where it was, after the nearest entry before it that remains, or at the start of the agenda if none does. Once the agenda reaches its limit of entries (see **Limits**), every control for adding an entry is disabled, saying why on hover.

- **Add** — Create a new agenda item by specifying a name, presenters (zero or more usernames as a chip input — type a name and press Enter or comma to add it as a token; tokens can be removed individually, and each token shows the user's avatar alongside their login), and an optional time estimate. The presenters input shows an autocomplete dropdown of fuzzy matches as the user types (see "Username Autocomplete" below); selecting a suggestion adds it as a token, but typing a non-matching name and pressing Enter still adds it (so presenters without a GitHub account can be recorded). The form fields are: Agenda Item Name (flexible width), Presenters (starts empty — the chair adds presenters explicitly, and the form is happy to submit with none), and Estimate in minutes.
- **Import / Export** — Chairs can import an agenda from a TC39 agenda URL or a local JSON file, and export the current agenda to a JSON file (see "Agenda Import & Export" below).
- **Edit** — Inline edit of an existing agenda item's name, presenters, and estimate/duration. The presenters field is the same chip combobox used by the form for a new item, pre-populated with the item's existing presenter list (each as a chip that can be removed individually).
- **Delete** — Remove an agenda item. The current agenda item (the one actively being discussed) cannot be deleted — its menu has no Delete, and the server rejects the request if it arrives anyway. The chair must advance to the next agenda item first.
- **Reorder** — Drag-and-drop to rearrange agenda items. Each item exposes a drag handle (the same ⠿ glyph used by queue entries) at the left of the row; the rest of the row is not draggable. The handle remains active while an item is being edited inline, so the chair can reorder a row mid-edit without losing in-progress changes.
- **Move to…** — A dialog for moving an item or session without dragging. Its **Position** list offers every place the entry could go — "At the start", "After session [name]" for each session, and "After [number]. [name]" for each item — with the entry's current position preselected, and **Move** moves it there. The dialog closes if another chair deletes the entry.

### Agenda Import & Export

Chairs can import an agenda from a **TC39 agenda URL** (a markdown document on the tc39/agendas GitHub repository) or from a **local JSON file**, using the **Import from URL…** and **Import from file…** actions of the menu beside **Add item**, and can **export** the current agenda to a JSON file. Imports append to the existing agenda. **Import from URL…** opens a form for the URL just below **Add item**, and any import error is shown there too.

#### URL import (TC39 agendas)

URL import optionally offers a **Slot into sessions with available capacity** checkbox; when enabled, each imported item (in source order) is inserted into the first existing session whose run still has enough remaining capacity, without reordering any existing agenda entries — items that fit no session are appended at the end. (Session slotting is URL import only; file import always appends in source order.)

The server fetches URL documents, parses numbered list items and markdown tables to extract item names, presenters, and estimated durations (TC39 agendas still label this column "timebox"; the parser maps it to the `duration` field).

The server only fetches public HTTP or HTTPS addresses on the standard ports. An address that is, or resolves to, a loopback, private-network, link-local, or other non-public address is refused, as is a redirect to one. Documents larger than 1 MB, or that take longer than 10 seconds to fetch, are refused too.

#### Markdown parsing rules

- A presenter column or parenthetical may list multiple names separated by `,`, `&`, or whitespace-bounded `and` (or any mix), each becoming a distinct presenter; bare markdown links inside the parenthetical (slides/notes metadata) are ignored.
- If a row has no presenter information, the imported item is created with no presenters (the chair can edit one in afterwards).
- A numbered list item is imported only when its trailing parenthetical contains a duration (e.g. `(15m, Samina Husain)`, `(Chair, 10m)`, `(5m)`); a trailing parenthetical with no time (e.g. `(Jordan Harband)`, `(in insertion order)`) is treated as decorative metadata and the item is skipped, as are items with no trailing parenthetical at all.
- The parser still descends into any nested ordered list — children with their own timed parentheticals are imported as separate agenda items, and each child's name is prefixed with the chain of ancestor item names joined by `: ` (so "Project Editors' Reports → ECMA262 Status Updates (10m)" imports as `Project Editors' Reports: ECMA262 Status Updates`).
- Markdown formatting in item names is preserved.

#### File import (JSON schema)

File import accepts a JSON document that is a **top-level array** of entries — flat, mirroring the flat agenda data model (no object wrapper, no nesting). Each entry is discriminated by `type`: a session (`type: "session"`) or a topic (`type: "topic"`), and every entry requires a `name`. A session requires a `capacity` (positive integer minutes). A topic may optionally include `presenters` (an array of names) and a `duration` (a positive number of minutes; fractions are accepted so that a completed item's exact duration from an export re-imports unchanged). There are no field aliases — unknown fields (including `timebox`, singular `presenter`, or a nested `topics` array) are rejected. A file larger than 64 KB is refused before it is uploaded.

#### Presenter resolution

Each parsed presenter name (from both URL and file import) is run through the same directory the username autocomplete uses, restricted to the meeting-users and org-members tiers (the global GitHub search tier is intentionally skipped); when a name yields exactly one match, the imported item is bound to that real user, otherwise the name is recorded as-is without a GitHub association.

#### Export

Chairs can export the current agenda to a `.json` file with the **Export** button, which is shown whenever the agenda is non-empty. The exported document uses exactly the same flat format the file import accepts, so an exported file can be re-imported. Sessions serialise as `{ "type": "session", "name", "capacity" }` and topics as `{ "type": "topic", "name", "presenters"?, "duration"? }`, with the optional topic fields omitted when empty. A completed item's `duration` is its exact elapsed time, written as unrounded fractional minutes (e.g. `10.666666666666666`), so re-importing the file reproduces the same session totals. Presenter names are the presenters' display names (free-text presenters round-trip verbatim; directory-resolved presenters export the display name the directory matched on).

### Username Autocomplete

Every place the app accepts a user — the agenda form's presenters input, the inline agenda-item edit form, the chair-add input, and the dev user-switcher — is backed by a fuzzy-match autocomplete dropdown that searches the **directory of the signed-in user's own provider**. For a **GitHub**-authenticated searcher the dropdown surfaces three deduped tiers in priority order:

1. Users already known to the current meeting. This is anyone the meeting state has ever recorded a user record for, and once recorded a user is never removed. Specifically it covers:
   - **Anyone who has connected to the meeting via a socket** (from the moment they join, even if they only sit and watch and never grab the floor or are referenced anywhere else).
   - **Every chair ever set on the meeting** — current chairs and chairs who have since been removed.
   - **Every presenter ever named on an agenda item** — current items, items whose presenter list has since been edited, and deleted items.
   - **Every queue entrant ever** — current waiting speakers and speakers whose entries have already been popped or removed.
2. Public members of any GitHub organisation the searcher publicly belongs to. The app uses only the `read:user` OAuth scope, so it sees only the orgs the searcher has chosen to make public on GitHub and only the public members within those orgs — concealed memberships are deliberately invisible to TCQ.
3. Global GitHub user-search results, fetched on the searcher's behalf using their OAuth token. Only consulted when tiers 1 and 2 produce fewer matches than the dropdown holds.

Matching is case-insensitive, whitespace-insensitive, _and_ diacritic-insensitive, and runs against each user's GitHub login, display name, and `company` field. Both the typed query and the candidate fields are lowercased, NFD-normalised with combining diacritics stripped, and have all whitespace removed before comparison — so a typist can enter "Samina Husein" and match the camel-case login "SaminaHusein", or type "Jose Perez" and match the stored name "José Pérez" (in either direction). Within each tier, prefix matches always rank above substring matches, which always rank above subsequence ("fuzzy") matches; within a single match class, login matches outweigh name matches, which outweigh company matches. Each suggestion row shows the avatar, login, optional display name, and optional company plus an "in meeting" / "org" tier badge.

For an **ORCID**-authenticated searcher the same dropdown instead searches the ORCID directory: tier 1 is still the ORCID users already known to the current meeting, and beyond that it queries the global ORCID **registry** by name and affiliation, plus a direct **ORCID-iD** lookup when the typed query is itself a well-formed iD. ORCID users have no handle, so each suggestion row shows the researcher's name and affiliation; the bare ORCID iD is surfaced only to disambiguate a duplicate (name, affiliation) pair (or when no name is available).

**Interaction.** The dropdown is a _suggestion_ layer, not a constraint:

- Typing a name that matches no suggestion and pressing Enter (or comma, in the multi-select presenters chip input) still commits the typed text as a token — so presenters who don't have a GitHub account can still be recorded.
- The dropdown stays hidden until the user has typed at least one character. Focusing an empty input (or one whose value is pre-filled, such as the dev user-switcher pre-populated with the current username) does not open the dropdown or fire any network request — the user must edit the input first.
- Once results arrive, no entry is highlighted by default. Pressing Enter commits the typed text. Pressing ArrowDown moves focus into the dropdown and highlights the first entry; subsequent ArrowDown / ArrowUp move through the list, and Enter commits the highlighted suggestion. ArrowUp past the first entry releases focus back to "nothing highlighted" so a follow-up Enter commits the typed text again.
- Suggestions are only committed on a primary-button click; right-click and middle-click pass through to default browser behaviour without selecting a user.
- Queries are debounced — no fetch fires until ~250 ms of typing inactivity.
- The highlighted suggestion uses the same orange palette as the current-agenda-item highlight on the Agenda tab, so the "selected" affordance is consistent across the app and reads correctly in both light and dark modes.
- The dropdown is positioned to escape any clipping ancestor and stays inside the viewport. It prefers placement directly below the input, flips above when there's not enough room below, shifts horizontally to avoid overflowing the right edge, and caps its own height (with internal scrolling) when even the flipped placement won't fit.

In the multi-select chip variant (agenda presenters), each committed token is rendered as a pill containing the user's avatar and login, with an inline button to remove it; pressing Backspace into an empty input removes the most recently added chip. Once an item has 15 presenters, the input stops accepting text and says so in its placeholder until a chip is removed. Similarly, the chair-add input is disabled once the meeting has 60 chairs, with a note saying why.

In local development with mock auth, the dropdown is backed by a hardcoded seed list of TC39 public members (no network access), so the feature works offline.

### Agenda Display

The Agenda tab shows the list of meeting chairs at the top, followed by a numbered list of agenda items. Each item shows its name (with inline markdown rendered), a badge per presenter (each with avatar, display name, and organisation), and the duration if set, as a pill — labelled as an "Estimate" for current and future items and as a "Duration" for past items (see the **Duration** field above). The current item's pill is orange, and an item past its session's capacity has a red pill (see **Sessions**). Items where the current user is one of the presenters are visually distinguished with a coloured left border.

The current agenda item — the one actively being discussed — is displayed with a background highlight and a high-contrast text colour so it stands out from the rest of the list. Items that have already been covered (those sitting above the current item) are dimmed/greyed. All other items use the default styling. Before the meeting starts, no item is highlighted or dimmed. Dimmed past items remain fully interactable: chairs can still edit them, delete them, or drag them to reorder. Past items that have a saved conclusion render the conclusion text underneath the item name (with inline markdown rendered).

Whenever the Agenda tab becomes visible — switching to it from another tab, or landing on it via the URL fragment — the current agenda item is automatically scrolled into the centre of the viewport, so a participant returning to the agenda doesn't have to hunt for the actively-discussed row. The scroll is a no-op when there is no current item (e.g. before the meeting starts or after it has concluded).

### Sessions

A **session** is a named time block that visually groups a contiguous run of agenda items by capacity. Sessions are not themselves agenda items — advancement (next agenda item) skips over them, and the items a session "contains" are derived from its position in the list, not from any parent/child linkage.

- **Add** — Chairs add a session at the end of the agenda with **Add session** in the menu beside **Add item**, or below any row from the row's menu (see **Agenda Management**). Creating a session takes a **name** and a **capacity** (positive integer number of minutes).
- **Edit** — Chairs can edit a session's name and capacity inline.
- **Delete** — Removing a session does **not** delete the agenda items that were visually contained within it; only the session header is removed.
- **Reorder** — Sessions can be dragged up and down to rearrange them. Unlike agenda items, a session has no drag handle — its entire header row is the drag target. Moving a session does not move the agenda items that were contained within it; containment is recomputed from the session's new position.
- **Display** — A session renders as a distinct header row in the agenda list (bold, uppercase, with dividers). Durations in it are formatted as a localised, compact duration (e.g. `45m`, `2h`, `5h 15m`), computed from the items' exact durations (including the exact elapsed time of past items; items without a duration count as 0m) and rounded to the nearest minute only for display. Beside the name, the header of a current or upcoming session says how the session's run compares with its capacity:
  - **"[time remaining] remaining of [capacity]"** when the run fits, with the time remaining in teal — for example, "40m remaining of 1h 30m"; OR
  - **"[excess] over [capacity]"**, all in red, when the run exceeds the capacity — for example, "1h 15m over 2h".

  The header of a past session gives only the time its run took, in plain text — for example, "1h 48m used" — as its capacity no longer matters (see **Past sessions**).

- **Capacity bar** — Under the name, a bar whose full width is the capacity draws the items that fit within it: one piece per item with a duration, end to end and in agenda order, with the pieces of past items lighter and the current item's in the orange of its duration pill, so the empty part of the bar is the time remaining. When the run exceeds the capacity, whatever the fitting items leave of the bar is filled with a red piece, striped so it stands out without relying on colour, standing for the start of the first item that doesn't fit, even when that item is the current one; when they fill it exactly, nothing is red. Items after that one aren't drawn. Hovering a piece shows its item's name and duration. Screen readers skip the bar, as the header's text gives what matters of it.
- **Containment** — The run of agenda items under a session starts at the item immediately after the session and ends at the next session header (or end of agenda). Items whose cumulative durations stay within the capacity are rendered with a left/right margin so they sit visually "inside" the session. Items that would push the running sum past capacity are still indented (they belong to the session's run) but are grouped under an auto-inserted **overflow** subheader, described below. A run only counts as exceeding its capacity when the excess rounds to at least 1 minute; a run that ends less than 30 seconds past capacity is treated as fitting, so the agenda never reports a `0m` overflow.
- **Overflow subheader** — When a session's run exceeds its capacity, an indented "overflow" subheader is inserted automatically before the first overflowing item, dividing the run into a contained prefix and an overflow tail. The subheader is rendered in a warning colour and is not draggable; it disappears as soon as the run fits again (e.g. after a reorder or duration edit). All items in the overflow tail stay indented alongside their contained siblings — the subheader, not de-indentation, is what signals that they exceed capacity.
- **Red durations** — Every item in a session's overflow tail has a red duration pill, which screen readers announce as past the session's capacity.
- **Past sessions** — Both in-list overflow indicators (the overflow subheader and the red duration pills) are shown only for **current** and **upcoming** sessions. Once a session is in the past — the meeting has advanced beyond every item in its run, or the meeting has concluded — they are hidden to reduce clutter, since a past session's capacity no longer matters, and its header gives only the time its run took (see **Display**). A session is _current_ when the current agenda item sits within its run and _upcoming_ when the current item precedes its run (or the meeting hasn't started). Every session's header and capacity bar still render.
- **Live elapsed time** — The current agenda row displays an `(elapsed …)` readout next to its estimate that disappears as soon as the chair advances past the item. Its format and per-second cadence are described under **Queue → Timers**.

### Agenda Prologue and Epilogue

Chairs can attach two optional, free-form, sanitised-markdown sections to the agenda:

- **Prologue** — rendered above the agenda list (between the chairs section and the first agenda item).
- **Epilogue** — rendered below the agenda list.

Both fields accept the block-markdown subset described under **Markdown & Links**.

#### Visibility

Only sections that have been populated are rendered; when a section is unset, nothing is rendered in its slot, for chairs and participants alike. Chairs add an unset section with its **+ Prologue** or **+ Epilogue** button, above or below the agenda, which is shown while that section is unset and not being edited.

#### Editing (Chair Only)

The **+ Prologue** / **+ Epilogue** button, or **Edit** in the ⋯ menu of a populated section, opens the editor in the section's slot: an auto-focused multi-line textarea pre-populated with the current value, and Save / Cancel buttons. Pressing Ctrl/Cmd+Enter while the textarea is focused is equivalent to clicking Save.

Two destructive / overwriting actions are gated behind a confirmation dialogue:

- **Deleting a populated section** — choosing **Delete…** in the section's ⋯ menu opens a "Delete prologue/epilogue?" dialogue. The section is only cleared once the chair confirms.
- **Knowingly overwriting another chair's changes** — when the conflict warning (described below) is active, clicking Save opens an "Overwrite prologue/epilogue?" dialogue before the chair's draft is committed. Without an active conflict, Save submits directly.

Saving with an empty textarea still clears the section directly (no confirmation), since the chair is acting on their own draft rather than on another chair's saved content. The two flows differ in scope: **Delete…** acts on the saved content; emptying the editor acts on the chair's own working draft.

#### Concurrent Edits

If another chair updates the same section while the editor is open, a sticky warning toast appears (see **Toasts**) reading "Another chair has updated the [prologue/epilogue] while you were editing. Saving will overwrite their changes." Unlike transient toasts, this one does **not** auto-dismiss — chairs can finish their thought and read the warning afterwards. It clears when the chair dismisses it, cancels the edit, or saves. Clicking Save while the warning is active opens the overwrite confirmation dialogue described above.

#### Rendering

Once populated, the section is rendered for every participant using the block-markdown renderer. Links open in a new tab with `rel="noopener noreferrer"` set, matching how inline-markdown links behave elsewhere in the UI (see **Markdown & Links**). Chairs see a ⋯ menu (**Edit**, **Delete…**) in the top-right of each populated section, which shows like the ⋯ menus of agenda rows.

## Queue

The queue is the core of the application. It determines who speaks next.

### Queue Entry Types

There are four types of queue entry, listed here from highest to lowest priority:

1. **Point of Order** — procedural matters (displayed in red, with a highlighted background across the full row)
2. **Clarifying Question** — questions for clarification (displayed in green)
3. **Reply** — a response to the current topic being discussed (displayed in cyan); only available when there is a current topic
4. **New Topic** — a new line of discussion (displayed in blue)

When a participant enters the queue, their entry is automatically inserted at the correct position based on type priority. Within the same type, entries are ordered FIFO (first in, first out). Duplicate entries by the same user are allowed.

### Point of Order Only When No Agenda Item Is Current

New Topic, Clarifying Question, and Reply all presuppose an agenda item under discussion, so none of them can be added while no agenda item is current — both before the meeting has started and after it has concluded. **Point of Order** is the only entry type available in those states, because a procedural interruption is meaningful whether or not discussion is under way.

Unlike the queue open / close rule below, this restriction has **no chair exemption** — the reason is that there is nothing to discuss, not that permission is being withheld. It applies to chairs and participants alike. Its message takes precedence over the closed-queue message when both would apply.

The chair-only **Restore Queue** feature is likewise unavailable in these states — it is disabled in the chair dock's Queue menu (as is **Close Queue** / **Open Queue**, which is unavailable whenever no item is current) and the server rejects restore adds, including Points of Order. A restored queue only makes sense against the agenda item it was captured from.

In these states the non-Point-of-Order entry type buttons are disabled and a message is shown reading "The meeting has not started. You can still raise a Point of Order." before the meeting starts, or "The meeting has concluded. You can still raise a Point of Order." once it has concluded. The corresponding keyboard shortcuts (`n`, `c`, `r`) are no-ops; `p` remains active. A chair cannot circumvent the rule by changing an existing Point of Order entry's type: its actions menu offers no other type, and a change to another type, whether from the menu or by dragging, is rejected.

### Queue Open / Close

The queue can be open or closed. When the queue is closed, non-chair participants cannot add new New Topic, Reply, or Clarifying Question entries — those entry type buttons are disabled and a "The queue is closed. You can still raise a Point of Order." message is shown. Point of Order entries remain available to all participants even when the queue is closed, because they are procedural interruptions that must never be suppressed. Chairs can still add any entry type when the queue is closed (e.g. via Restore Queue or on behalf of others).

The queue is closed by default when a meeting is created; before the meeting starts this is belt-and-braces, since the stricter rule above already limits everyone to Points of Order. When a chair advances to a new agenda item, the queue is automatically reopened, even if a chair had manually closed it during the previous item. Chairs can manually close and reopen the queue at any time via **Close Queue** / **Open Queue** in the chair dock's Queue menu, whose button says whether the queue is open or closed. Keyboard shortcuts for adding queue entries are also blocked for non-chairs when the queue is closed, with the exception of `p` (Point of Order), which remains active.

### Entering the Queue

Above the Speaker Queue sits a row of entry type buttons: **New Topic**, **Reply**, and **Clarifying Question**, each marked with a small icon in its type's colour, then the **Saved** button (see **Saved Topics**). **Point of Order**, which is rarely needed and jumps ahead of everyone else, is drawn smaller and in red, set apart at the end of the row. Reply is always shown: while there is a current topic, hovering it names the topic being replied to ("Reply to: …"); while there is none, it is disabled and hovering it gives the reason, and the `r` keyboard shortcut is a no-op. While keyboard shortcuts are enabled, each entry type button shows its key (see **Keyboard Shortcuts**).

Clicking one of the entry type buttons immediately adds the participant to the queue in a "composing" state. The entry appears in the queue for all connected users in real time: for the author, an inline editor opens pre-filled with the default topic for that entry type (for example, "New topic" or "Clarifying question"), with the text selected so they can type to replace it or submit it as-is; for everyone else, the entry's topic area displays a bouncing-dots typing indicator signalling that the author is still composing.

Because the button and the server-side add happen over the network, the current topic may change in the gap between a participant clicking Reply and the server processing the add. The reply is rejected in either of two cases. If a chair has advanced to a different topic (one that is still current), the participant sees "Topic has changed — your reply was not added". If there is no current topic at all when the server processes the reply (for example, the agenda item has just been advanced and the topic has been cleared), the participant sees "No topic is currently active - you can not reply". In both cases the inline edit form does not open and no typing-indicator entry is created.

If the participant clicks Save with a non-empty input, that text becomes the entry's topic and the typing indicator is replaced with the topic text on every viewer's screen. If they leave the composing state via Escape, Cancel, or Save with an empty input, the entry is removed from the queue. Cancelling an edit on an already-saved entry (opened via **Edit** in the entry's actions menu) is a separate flow that leaves the entry unchanged. While an entry is in the composing state, chairs can neither edit it nor change its type (its actions menu offers only **Delete**); they retain the ability to delete it.

If the author's connection drops before they save (e.g. they close the tab), the server removes the entry on their behalf, so the typing indicator does not linger on remaining participants' screens.

The bouncing-dots animation respects the viewer's reduced-motion preference: when reduced motion is requested, the dots are shown as static, faintly visible markers instead of animating.

### EOM Entries

Participants often want something on the record without speaking, such as a "+1" or a brief statement of support. By convention they end such a topic with **EOM** ("end of message"), and the chair reads the topic out and moves on. An entry of any type whose topic is marked this way is an **EOM entry**.

A topic is marked by one or more EOM markers at its start or end:

- **At the end:** the word `EOM` in any letter case, on its own (`+1 EOM`, `+1 EOM.`), in brackets (`(EOM)`, `[EOM]`, `〖EOM〗`, `【EOM】`), as a tag (`<EOM>`, `</EOM>`, `<EOM />`), or after a slash or hyphen (`/EOM`, `-EOM`). No space is needed before it (`+1<eom>`).
- **At the start:** `EOM` in brackets or as a tag (`<eom> +1`), so a topic wrapped in `<eom> … </eom>` is marked.
- **The `<end>` tag:** `<end>` or `</end>` at either end, so a topic wrapped in `<end> … </end>` is marked. The word "end" on its own is ordinary text.
- **"End of message" in brackets:** the phrase in any letter case, with spaces or hyphens between its words, in any of the brackets above, at either end (`+1 (end of message)`). Unbracketed, the phrase is ordinary text.

`EOM` must be a whole word, so "geom" is not a marker. A marker in the middle of a topic does not count (for example "…if we run out of time, consider this <EOM>"), and a topic made up only of markers is not an EOM entry.

When an entry is added or its topic is edited, the server strips the markers from the topic and records the entry as EOM. This applies however the entry arrives: typed into the inline editor, posted from a saved topic, or restored by a chair. Every edit to an entry's topic decides afresh whether it is EOM. Changing only an entry's type, from its actions menu or by reordering, leaves it as it was.

Wherever an EOM entry's topic appears — in the queue, as the current speaker or current topic, and in the Log tab — an **EOM** label is shown just before the topic text in place of the stripped marker, with a tooltip spelling it out ("End of message"). When an EOM entry is edited, the inline editor shows its topic followed by " (EOM)" as ordinary text, so deleting that text and saving makes it an ordinary entry again.

Wherever an EOM entry is written out as text — **Copy Queue**, an agenda item's remaining-queue snapshot in the Log, and the Log's Markdown export — its topic ends with " (EOM)". Restore Queue recognises that marker, so a copied EOM entry is restored as an EOM entry.

### +1s on EOM Entries

An EOM entry's topic often says exactly what others would. Rather than queue the same thing again, anyone but the entry's author can **+1** it, putting their agreement on the record alongside the author's. Entries that aren't EOM can't be +1'd, since that would presume what their author is going to say.

On an EOM entry in the queue, the line with the author's name continues with a 👍 button and the avatars of everyone who has +1'd the entry. Pressing the button gives the viewer's +1; pressing it again withdraws it. The button reads "👍 +1", dashed and greyed, while nobody has +1'd the entry, shows a plain 👍 once someone has, and takes the highlight of a selected poll reaction once the viewer has. The author sees the avatars but no button.

The avatars appear in the order the +1s were given, except that the viewer's own comes first, ringed in teal like the border of their own entries. At most four are shown; the rest are summarised as "+N", which names them on hover. The avatars overlap, and hovering the stack spreads them apart so each can be seen whole. An avatar has no name beside it, so hovering one shows the person's name followed by their identifier in parentheses (see **Disambiguation Tooltip**).

Any change to an entry's topic text clears its +1s, since they agreed with the old wording, as does an edit that makes it an ordinary entry. Saving the topic unchanged keeps them, as do changing the entry's type and reordering. Copy Queue doesn't record +1s, so a restored entry starts with none.

When the chair advances to a +1'd entry, its +1s go with it. The current speaker, and the current topic while others respond to it, show them after the author's name, so the chair can read them out; from then on they can no longer be given or withdrawn. The Log tab records them the same way, and the Markdown export lists them after the speaker's name as " (+1: …)", naming each person as it names speakers.

### Saved Topics

Among the entry-type buttons sits the **Saved** button (named "Saved topics" for screen readers) — a star with a downward-pointing chevron indicating it opens a dropdown. The dropdown opens below the button, aligned with its left edge, but is kept inside the window, so on a narrow screen it shifts left rather than running off the edge. It lists the user's saved queue topics (each prefixed with the emoji of its configured priority and truncated with ellipsis to fit, with the full text on hover; a saved topic with an EOM marker shows the **EOM** label in place of the marker, see **EOM Entries**) followed by an **Edit saved topics…** entry. Clicking a saved topic immediately adds an entry to the queue with the chosen text as its topic, at the saved topic's **configured priority** (one of New Topic, Reply, Clarifying Question, or Point of Order), skipping the composing state entirely — the entry appears as a finished entry on every viewer's screen the moment the server processes it, with no typing indicator and no inline editor on the author's side.

Each saved topic only makes sense when its priority is currently addable, so the dropdown disables any entry whose priority is not valid right now: a **Reply** entry is disabled when no topic is active, every entry except **Point of Order** is disabled for everyone while no agenda item is current, and every entry except **Point of Order** is disabled for non-chairs while the queue is closed (Point of Order, a procedural interruption, is always permitted). A disabled entry shows the reason on hover and cannot be selected. The **Saved** button itself is always openable — in any meeting state — so that Point of Order entries and the **Edit saved topics…** link stay reachable. In the rare case a saved topic's priority becomes invalid between opening the dropdown and clicking it (for example, the chair advances past the active topic), the selection is rejected: an error is shown and nothing is added to the queue.

Each user has their own list of saved topics, persisted to the browser's local storage keyed by their account (provider and identifier), so two accounts sharing a browser do not see each other's list. A user with no stored list (the first time they open the dropdown) is automatically seeded with a single default entry: "👍 I support this. (EOM)", which posts as an EOM entry. A user who has explicitly emptied their list is not re-seeded; the dropdown shows only the **Edit saved topics…** entry.

The editing interface is a section of the Preferences modal titled **Saved topics**. It lists each saved entry as a row containing a drag handle, an inline text input, a priority selector, and a delete button (✕). The priority selector is a compact dropdown showing the chosen priority's emoji (the human-readable label is available as its accessible name and on hover); changing it sets which queue-entry type that saved topic posts as. New saved topics default to **New Topic** priority. Edits to the text commit on blur or Enter; pressing Escape inside an input reverts that row without closing the modal. Entries can be reordered by dragging. The **Add saved topic** button below the list inserts a new empty row and focuses its input; if the user blurs the input without typing anything, the empty row is removed. There is a hard cap of five saved topics per user — the **Add** button is disabled once the cap is reached. Empty edits do not persist; a row whose text is cleared and then blurred reverts to its previous value.

### Queue Display

The queue is shown in groups, so each type is named once rather than on every entry. Each run of consecutive entries of one type sits under a header in that type's colour, with its icon, its plural name, and the number of entries in the run (for example, "Replies · 1" or "New Topics · 5"). Since the queue is kept in priority order, there is one group for each type present, in priority order; if the order is ever broken, each run gets its own header, so a second header for a type shows where. Position numbers run on across the groups. The Speaker Queue heading shows how many entries the queue holds ("6 entries"). The headers are hidden from screen readers, which instead hear each entry's type read out before its topic.

Each queue entry shows:

- Position number (centre-aligned)
- An **EOM** label, for EOM entries (see **EOM Entries**)
- Topic description
- Speaker name, organisation, and avatar
- For EOM entries, a 👍 button and the avatars of those who have +1'd the entry (see **+1s on EOM Entries**)
- An actions button (⋯) on the right, when the viewer can act on the entry

The user's own queue entries are visually distinguished with a coloured left border. Chairs see a drag handle (⠿) to the left of each entry for reordering. Participants see a drag handle on their own entries. The actions button opens a menu of **Edit** (see **Queue Editing**), the types the entry can be changed to (chairs only, see **Changing an Entry's Type**), and **Delete**. Chairs can act on all entries, participants on their own entries only. The menu opens below its button, aligned with its right edge, and is kept inside the window.

### Chair Dock

Chairs see every chair action on the Queue tab in a dock along the bottom of the tab. The rest of the tab scrolls above it, so the dock stays in reach however long the queue grows, and it never covers any of the queue. Its controls are ordered by how often a chair uses them:

- **Next Speaker** (see **Queue Advancement**) is the most prominent control on the tab, and shows its keyboard shortcut, `s`, as a keycap (see **Keyboard Shortcuts**). Beside it is a preview of what it will do: the name of the person at the head of the queue, "Ends the current turn" when only the current speaker remains, or "The queue is empty" when nobody is speaking or queued, in which case the button is disabled.
- The agenda step: **Start Meeting** before the meeting starts, once the agenda has an item; **Next Agenda Item** or **Conclude meeting** while an item is current (see **Meetings → Meeting Flow**); nothing once the meeting has concluded.
- **Create Poll**, while an agenda item is current and no poll is running (see **Polls**).
- A **Queue** menu holding **Close Queue** / **Open Queue**, **Copy Queue**, and **Restore Queue** (see **Queue Open / Close** and **Copy and Restore Queue**). Its button reads "Queue: open" or "Queue: closed" while an agenda item is current, and "Queue" otherwise, and is highlighted while the queue is closed. Items that can't be used at the moment are shown disabled, with the reason on hover, such as "The queue is empty" for Copy Queue. The menu opens upwards; clicking outside it or pressing Esc dismisses it.

On narrow screens the dock wraps onto more rows. It is hidden in presentation mode. Toasts sit above the dock while it is shown.

### Queue Advancement

- **Next Speaker** (chair action) — the first person in the queue becomes the current speaker; their entry is removed from the queue.
- If the queue is empty when advancement occurs, the current speaker is cleared.
- If a chair's view of the current speaker or current agenda item is out of date when the **Next Speaker** or **Next Agenda Item** action reaches the server (for example, another chair has just advanced), the action is rejected to prevent conflicts.
- Both the **Next Speaker** and **Next Agenda Item** actions are debounced to ignore rapid repeated activations. After a change triggered by another user is received from the server, the action enters a brief cooldown during which it is disabled (visually greyed out and non-interactive), preventing accidental double-advancement.
- When the pending poll requests shown above the queue change by another user's hand, every interactive element on the Queue tab, the chair dock and its Queue menu included, is disabled for the same brief cooldown (see **Polls → Poll Requests**).
- The **Next Speaker** action additionally enters the same cooldown when the entry that was next-up is deleted out of the queue (for example, its owner removes it just as the chair is about to advance). This prevents the chair from accidentally advancing past the intended speaker to whoever shifts into first place. Reordering the queue or inserting a new entry ahead of the next-up one does not trigger the cooldown — only deletion of the next-up entry does.

### Queue Reordering

Chairs can drag-and-drop any queue entry to reorder it. Participants can drag their own entries downward freely (deferring their position) and upward only across other entries they themselves own — that is, they may reorder among their own contiguous block but never jump ahead of someone else's entry.

The hover cursor on each drag handle reflects the legal directions for that specific entry: a north-south double arrow when both up and down are available, a south arrow when only deferring is possible, and a north arrow when only upward movement within the participant's own block is possible. The handle is omitted entirely when no move is possible (for example, a chair viewing a single-entry queue, or a participant whose only entry sits at the bottom under someone else's).

A dropped entry joins the group it is dropped into and takes that group's type, so the queue stays in priority order. Which side of a group header the entry is dropped on decides which group that is, even where both sides give the same order. For example, in a queue of a Reply followed by two New Topics, the second New Topic dragged up to just above the New Topics header becomes a Reply, queued after the existing Reply; dragged to just below that header, it stays a New Topic, queued before the other New Topic.

A participant's drop may lower their entry's type, but raises it only to the type of one of their own entries that it moves above. For example, a participant whose Reply is directly followed by their own New Topic may drag the New Topic above the Reply, making it a Reply. Dropping an entry on the other side of a header without moving it above any entry never raises its type, since that would let participants promote their own entries past everyone else's.

While an entry is dragged, the queue previews the drop. The other entries and the group headers move to where they will be once it's dropped, and a header whose group the drop would leave empty fades out. The headers' counts change only once the entry is dropped. When the drop would change the dragged entry's type, the entry shows the type it would take (for example, "Becomes New Topic"). When the entry is dropped, it eases into its place from where it was let go, and nothing else moves, since the queue is already shown as it will be. An entry can also be moved with the keyboard: with its drag handle focused, Space picks it up, the arrow keys move it one place at a time, stopping on both sides of each group header, and Space drops it (Escape cancels). Screen readers hear the entry's position and topic as it is picked up, the position it would move to and any type it would take as it moves (including when it would keep its position but join the group across a header), and the outcome when it is dropped or the move is cancelled.

### Changing an Entry's Type

Chairs can change any queue entry to any type from its actions menu, which lists every type under **Change type**, highest priority first, with the current type marked and unavailable. The entry then moves as little as it must to keep the queue in priority order: given a higher-priority type, it moves up to the end of that type's group, and given a lower-priority type, it moves down to the start of that type's group, staying ahead of the entries it was already ahead of. For example, in a queue of a Clarifying Question, a Reply, and two New Topics, making the second New Topic a Clarifying Question moves it up to just after the existing one, ahead of the Reply; making the Clarifying Question a New Topic moves it down past the Reply to just before the New Topics. An entry whose new type already fits where it is stays put and moves under its new type's header. While no agenda item is current, the menu offers no choice of type (see **Point of Order Only When No Agenda Item Is Current**). Participants cannot change entry types from the menu, but a drag can change the type of their own entries (see **Queue Reordering**).

### Queue Editing

Chairs can edit any queue entry's topic inline, by choosing **Edit** from its actions menu. Participants can edit their own entries. The drag handle remains active while an entry is in edit mode (subject to the same per-entry move rules described under "Queue Reordering"), so a reorder mid-edit preserves the in-progress changes.

### Copy and Restore Queue (Chair Only)

Chairs can copy the entire queue to the clipboard in a human-readable text format, one entry per line:

```
New Topic: My discussion point (alice)
Clarifying Question: How does this work? (bob)
```

An EOM entry's topic ends with "(EOM)", as in `New Topic: +1 for Stage 1 (EOM) (carol)` (see **EOM Entries**).

Activating **Copy Queue** shows a brief confirmation (a small "Copied" tooltip) just above the Queue menu's button, which disappears on its own after a moment; if the clipboard write is denied, the confirmation instead reads "Copy failed". The same confirmation behaviour applies to every copy-to-clipboard control, shown above the control itself where it stays on screen (see **Polls → Copy Results**).

Chairs can also restore a queue by pasting entries in this format into the box that **Restore Queue** opens above the queue, focused and ready for the paste, and choosing **Add to Queue** (or **Cancel** to close the box). When a line includes a trailing `(reference)`, the entry is added on behalf of that user, preserving the original author. The reference is whatever Copy emitted: a GitHub handle for GitHub users, or a provider-qualified `provider:accountId` (e.g. `google:1234…`) for users without a handle (Google, Microsoft, ORCID). It is resolved against known meeting participants (chairs, existing queue entries, agenda presenters) and the server's known-users cache; an unresolvable reference creates a placeholder user. A trailing `(EOM)` or `(end of message)` is an EOM marker, not a reference, so `New Topic: +1 (EOM)` restores as the chair's own EOM entry. Non-chairs cannot add entries on behalf of other users.

A restore is sent to the server as one action, which is accepted or refused as a whole, and all participants see the restored entries appear at once. If the pasted queue has more entries than the queue has room for (see **Limits**), only the first entries that fit are restored, and a toast says how many were left out. A paste too large to send at once is refused with a toast asking the chair to restore it in smaller parts. The paste stays open until the server accepts the restore, so a refused restore can be corrected and retried.

Restore is only offered while an agenda item is current: before the meeting starts and after it has concluded **Restore Queue** is disabled and restore adds are rejected (see **Queue → Point of Order Only When No Agenda Item Is Current**). Copy remains available whenever there are entries to copy.

### Current Agenda Item

The top of the Queue tab is a card showing what is happening now. It opens with the current agenda item: its number (as the Agenda tab numbers it), its name, and its presenters, above a bar that measures how long the item has run against its estimate (see **Timers**). Before the meeting starts, and after it concludes, the card says so in place of an item (see **Meetings → Meeting Flow**).

### Current Speaker

The currently speaking person is the most prominent thing on the Queue tab. The card shows their avatar, name, and organisation; a "Presenter" label on every turn taken by one of the current agenda item's presenters; a label naming the turn's queue entry type, except for a new topic, which goes unlabelled, as does the opening turn an item's first presenter is given when it starts; a large count-up timer of how long they have been speaking (see **Timers**); and the topic or question they queued with. While nobody holds the floor, the card reads "Nobody speaking yet… enter the queue to get started". Only one person speaks at a time.

### Current Topic

When a speaker introduces a new topic, that topic becomes the "current topic". While anyone other than its introducer holds the floor, or nobody does, the card shows it on a single line below the current speaker: its author, the topic itself (in full on hover when it is too long for the line), and a count-up timer of how long it has been under discussion (see **Timers**). While the introducer is speaking, their own topic is the one shown as the current speaker's, so the line is left out. The current topic determines whether the "Reply" queue entry type is available, and the reply form references the current topic by name.

### Up Next

The card ends with who is up next: the type and author of the entry at the head of the queue, or "Nobody in the queue". Everyone sees it, chairs included, and it remains visible in presentation mode, where the chair dock's own preview of the next speaker is hidden.

### Timers

The Queue tab displays live count-up timers on three elements:

- **Current agenda item** — time since the agenda item started (this is the same value shown as the `(elapsed …)` readout on the current agenda row; see **Agenda → Sessions**). Without an estimate, it reads as time elapsed (e.g. "12:41 elapsed"). With one, it reads as time used of the estimate (e.g. "12:41 of 30m"), beside a bar that fills towards the estimate, and is annotated with the projected end time: "expected to end by HH:MM" in the viewer's time zone and regional format (see **Dates and Times**). When the projected end time falls on the next local day, "tomorrow" is appended; for two or more days out, an explicit weekday and date are appended (e.g. "expected to end by 09:00 on Wed, 4 May"). Once the estimate is exceeded, the bar is full and red, the timer turns bold red, and the annotation is dropped, as the time used of the estimate already shows the overrun.
- **Current topic** — time since the current topic was introduced.
- **Current speaker** — time since the current speaker began speaking.

Timers update every second and are displayed in M:SS format (or H:MM:SS for durations over an hour). They remain visible in presentation mode. Point of Order speakers, being procedural interruptions, do not display a speaker timer.

## Polls

A poll is a lightweight, real-time sentiment check that allows the chair to gauge participant opinion on the current topic.

### Configuration (Chair Only)

When a chair clicks **Create Poll** in the chair dock, a setup form appears with an optional topic/question field at the top, followed by a list of response options. Each option has an emoji and a label. The default options are a deliberately broad set, meant to be trimmed down to the ones that fit the question: a support/opposition scale centred on "Indifferent", followed by non-committal responses.

| Emoji | Label            |
| ----- | ---------------- |
| ❤️    | Strongly support |
| 👍    | Support          |
| 😐    | Indifferent      |
| 👎    | Oppose           |
| 🚫    | Strongly oppose  |
| 🤔    | Undecided        |
| 😕    | Confused         |

Chairs can add, remove, and edit options before starting the poll. Each option's emoji is selected via a dedicated emoji picker with search, categories, and skin tones, which opens beside the option's emoji button and follows the app's light or dark theme. The picker covers every emoji up to Emoji 18.0, the emoji of Unicode 18.0, but hides any that the browser can't render. Choosing an emoji closes the picker, as does clicking elsewhere in the form or pressing Escape, which leaves the form open. A newly added option starts with a random emoji that no other option in the form uses, so it is ready to submit once given a label. Random picks leave out flags, emoji that take a skin tone, families, and emoji that could offend or read as a statement about a group when attached to an option: religious symbols and places of worship, gender and identity symbols, national emblems, sexual innuendo, insults and crude humour, weapons and death, and alcohol, tobacco, and gambling. The picker still offers all of these. A minimum of 2 options is required, and a maximum of 50: once a poll has 50, **+ Add Option** is disabled. A checkbox controls whether participants can select multiple options (default) or only one. The chair clicks **Start Poll** to begin. The dialog is dismissed without starting anything via the ✕ in its top-right corner or the Escape key.

### Reactions

When a poll starts, it opens for every participant on the Queue tab, in a dialog headed by the poll topic (or "Poll", if it has none) beside a **Hide** button. Below the heading are a count-up timer showing how long the poll has been open and the number of participants who have reacted so far (e.g. "12 voted"); chairs also have **Copy Results** and **Stop Poll** at the end of that line. Below, each option is a row giving its emoji and label, then a bar, then how many participants have selected it. The bars are scaled so that the option with the most reactions fills its bar, and are all empty while nobody has reacted. Clicking a row toggles the user's reaction (adds if not present, removes if already selected). In single-select mode, selecting a new option automatically deselects the previous one. Hovering over a row shows the names of the participants who reacted. Each option the user has chosen is filled teal, with its label in bold and a tick beside its count, so that it can't be mistaken for a row that only has keyboard focus (see **Accessibility**). The dialog opens with focus on its heading rather than on **Hide** or an option (see **Dialogs**).

### Hiding the Poll

Anyone can put the running poll away, to follow the speaker and the queue or, as a chair, to carry on running the meeting, with **Hide** or any other way of dismissing a dialog (see **Dialogs**). Hiding affects only the person who hides it, until they bring the poll back or it ends: the poll stays open for everyone else, and the next poll opens for everyone, including those who hid the last one. While a poll runs, the current agenda item's line at the top of the Queue tab ends in a pill reading "Poll · _N_ voted" with a **Vote** button, which brings the poll back. Hiding a poll brought back this way returns focus to **Vote**.

On phones (screens narrower than 640px), the poll rises from the bottom edge as a sheet no taller than about two thirds of the screen, so the current speaker stays in view above it. In place of the pill, a bar along the bottom of the Queue tab, above the chair dock, gives how long the poll has been open, how many have voted, and **Vote**; tapping anywhere on the bar brings the poll back. The sheet and the bar each have a grab handle: swiping down on the top of the sheet hides the poll, and swiping up on the bar brings it back. A swipe that stops short springs back.

### Results

Chairs see a **Copy Results** button that copies a summary to the clipboard: each option's emoji, label, and count on a separate line, sorted by count descending. As with **Copy Queue**, activating it shows a brief "Copied" confirmation above the button (or "Copy failed" if the clipboard write is denied).

### Termination (Chair Only)

**Stop Poll** ends the poll, clears all reactions and options.

### Poll Requests

Any participant can propose a poll for a chair to approve, rather than asking for one out loud. While an agenda item is current and no poll is running, non-chairs see a **Request Poll** button beside the current agenda item at the top of the Queue tab, where chairs instead have **Create Poll** in the chair dock. It opens the same setup form (topic, options, selection mode, same validation) with the heading "Request Poll" and a submit button labelled **Request Poll**; submitting sends the fully-configured proposal to the server instead of starting a poll.

Pending requests are listed in a **Poll Requests** section below the card at the top of the Queue tab (hidden in presentation mode). Each request is a compact, clickable summary line: the requester's user badge, the proposed topic on a single truncated line (or "No topic"), the proposed options' emoji, and how long ago it was requested. Clicking the summary opens the same poll setup form, pre-filled with the requested poll. Visibility is asymmetric:

- **Chairs** see every pending request. Their review dialog (titled "Review poll request") names the requester, lets the chair edit anything before approving, and has an **Approve & Start Poll** button plus **Dismiss request** on the left. Approving starts a poll with the reviewed configuration (edits included) — the approving chair is recorded as the chair who started it, the original requester is still recorded as the requester, and the request is removed. Approval is disabled (with an explanation) while another poll is running, so a chair who hides the running poll can review a request but must stop the poll before approving it. Each summary line also has an inline **Dismiss** button for dropping a request without opening it. There is deliberately no inline Approve — a chair approves only after seeing the full proposal.
- **Participants** see only their own request. Clicking it opens the form titled "Edit poll request", where they can revise it with **Update Request** (replacing their pending request) or remove it with **Withdraw request**. The summary line also has an inline **Withdraw** button.

If the requester revises a request while a chair has it open, the form keeps what the chair was looking at, including any edits, and shows a notice that the requester has revised the request with a **Load revision** button that replaces the form contents with the revision. Approving runs the poll exactly as shown in the form, whether or not the revision was loaded. If the request is removed while open, the form closes.

As with **Queue Advancement**, **Approve & Start Poll**, **Dismiss**, and **Withdraw** are debounced to ignore rapid repeated activations. Because the **Poll Requests** section sits above the queue entry controls and the queue, any change to it moves everything below it on the page. Whenever the visible requests change by someone else's hand (a request added, revised, or removed by another user, or cleared by an agenda advance another chair triggered), the whole Queue tab enters a single brief cooldown during which every interactive element on it is disabled (visually greyed out and non-interactive), including drag-and-drop. Text already being typed is unaffected. Open dialogs are not affected by the cooldown, except that **Approve & Start Poll**, **Dismiss request**, and **Withdraw request** in the request dialogs are also disabled for its duration. Changes the user caused themselves do not trigger the cooldown.

Each user may be associated with at most one pending request per meeting at any time: submitting a new request replaces that user's earlier one for that meeting.

All pending requests are cleared automatically when the chair advances to the next agenda item (or concludes the meeting), since a request is only applicable to the item that was current when it was made. Pending requests are part of the persisted meeting state and are sent in real time only to chairs and to the requester. Other participants never receive them, so pending requests cannot be used as a communication channel between participants.

A poll started from an approved request records the requester on the resulting **Poll ran** log entry, shown as "requested by _name_" on the poll's card in the log and included in the Markdown export. Chairs can opt in to a browser notification when a request arrives (see **Notifications**).

## Log

The Log tab records what has happened during the meeting, giving participants its minutes as it goes. It is part of the persisted meeting state and updated for all clients in real time (see **Persistence**).

### Log Entries

Each log entry records:

- **Event type** — determines how the entry is shown.
- **Timestamp** — ISO 8601, set by the server when the event occurs.
- **Event-specific data** — varies by event type (see below).

### Event Types

The following events are logged:

| Event                    | Logged when                                                                                                            | Shown as                                                          | Additional data                                                                                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Meeting started**      | Chair advances to the first agenda item                                                                                | "Meeting started at _time_"                                       | —                                                                                                                                                                                                                                                                                    |
| **Agenda item started**  | Chair advances to a new agenda item                                                                                    | Opens the item's section, headed by its number and name           | The item's identity, so the section shows the item's current number on the agenda; item presenters (the first presenter is the initial speaker; may be empty for items with no presenters, in which case no initial speaker is set)                                                  |
| **Agenda item finished** | Chair advances past an agenda item (i.e. the next item starts, completing the previous one)                            | Closes the item's section, giving its end time and duration       | Duration, conclusion, participant summary (all distinct users who spoke during the item, excluding any Point of Order speakers), remaining queue (text serialisation of any entries left in the queue when the item was advanced, shown in a collapsible disclosure)                 |
| **Topic discussed**      | Chair advances the speaker, and the new speaker's entry type is "New Topic" or the first presenter's introductory turn | The topic's turn, with any responses nested below it              | Total topic duration, list of reply/clarification speakers with their durations (see Speaker Grouping below)                                                                                                                                                                         |
| **Poll ran**             | Chair stops a poll                                                                                                     | A card headed "Poll" (or "Poll: _topic_" if a topic was provided) | Chair who ran it (or both chairs if different people started and stopped), the requester ("requested by _name_") if the poll came from an approved poll request, poll topic (if provided), duration, total number of voters, results summary (each option's emoji, label, and count) |

### Speaker Grouping

Speaker changes are not logged as individual top-level events. Instead, they are grouped under the topic they relate to. Each **Topic discussed** log entry shows the turn that raised the topic, with the replies and clarifying questions it drew nested below it in the order they were given. Every turn shows the speaker's user badge, the turn's type ("Topic", "Reply", or "Clarifying Question"), what they queued to say, and how long they spoke.

The opening turn an item's first presenter is given when the item starts is shown as the item's **Introduction**, with no type, since its topic only restates the item's name.

Point of Order entries are excluded from the log entirely — they are procedural interruptions and not part of the discussion record.

The current (ongoing) topic group appears in the current item's section as soon as its first speaker takes the floor; its last speaker has no duration yet, and shows a live timer instead.

### Durations

An item's duration covers the full time from when it started to when it was advanced; the current item's counts up from its start. Each turn shows its speaker's own duration. Each poll's duration, the chairs who ran it, and each item's participant summary appear only in the Markdown export.

### Log Display

The Log tab reads as the meeting's minutes. Each agenda item has a section, and the sections are listed in reverse chronological order (most recent first). Within a section, everything is listed in the order it happened.

- **Heading** — the item's number as the agenda currently numbers it (omitted when the item has since been deleted, and for items started before the log recorded which item was started), its name, and the clock times it ran between, with its duration: e.g. "10:05–10:20 · 15m". The current item runs "until now", in a highlight colour, with its time so far. Clock times are in the viewer's time zone and format (see **Dates and Times**), and hovering over one shows the full date and time.
- **Conclusion** — the item's conclusion, if the chair recorded one, as a highlighted callout directly below the heading.
- **Topics and polls** — the topics discussed (see **Speaker Grouping**) and the polls run, in the order they started. A poll is shown as a card with its topic, the number of voters, and a row per option giving its emoji, label, count, and a bar for its count, scaled so that the option with the most votes fills its bar.
- **Remaining queue** — the queue left when the item was advanced, in a collapsible disclosure at the end of the section.

Topics and polls from before the first agenda item started, or from between one item finishing and the next starting (as when a chair runs a poll after the meeting has concluded), are grouped under a heading of their own.

The sections are grouped under a heading naming the day they started on (e.g. "Tuesday 8 December"), with the year when it isn't the current one, so the clock times of a meeting that runs over several days are unambiguous. The log ends with a line saying when the meeting started. Item names, topics, and conclusions render inline markdown.

### Export

The **Export** button downloads a Markdown file (named `{meeting-id}-{epoch-seconds}.md`) containing the full meeting log in chronological order (oldest events first). Agenda items are rendered as headings, speaker topics as nested lists with entry types in bold (an EOM speaker's topic ending with "(EOM)", and any +1s listed after the speaker's name), and poll results as lists. All timestamps are UTC. The file ends with a **Participants** summary table listing every user who has joined the meeting via a socket connection, sorted by total speaking time (descending); attendees who joined but never spoke are included with a duration of `0s`. The button is hidden when the log is empty and in presentation mode.

## Admin Tools

Admins access an admin-only **Admin** tab on the home page (between the **Home** and **Help** tabs), hidden from non-admin users. It contains the active-meetings list, the diagnostics panel, and the Premium Users section described below. The panels on this tab refresh every 10 seconds.

### Active Meetings List

The Admin tab shows a list of all active meetings, showing each meeting's ID (linked to that meeting), creation time, last connection time, last activity time, and distinct participant count. The last activity time is when anyone last interacted with the meeting, which is what the 90-day retention runs from (see **Persistence**). The times render as relative durations (e.g. "3 hr ago") that update live, with the full ISO timestamp shown on hover. While at least one client is currently connected, the last-connection cell instead reads `now (N)`, where N is the current active-connection count (inclusive of every connected socket, admin or otherwise).

The distinct participant count reflects how many unique users have joined the meeting via a socket connection — it is incremented on first join and is not affected by reconnections, additional tabs, or being added to an agenda item without connecting. Admins who join a meeting also count as participants.

### Diagnostics

A diagnostics panel (alongside the meetings list) summarises server health: wall-clock uptime, active CPU time (which lags uptime when the container is throttled or paused, e.g. on Cloud Run), Node version, deployed git SHA, memory usage, aggregate active meetings / participants / live connections, the total connected Socket.IO clients, cumulative HTTP traffic since process start (total responses, 4xx, 5xx, and overall error rate), persistence health (current dirty-meeting backlog plus the timestamps of the last sync that actually wrote a meeting and of the last failed sync — idle sweeps that find nothing to write don't refresh the success timestamp — with the failure message when present), and the most recent ERROR or CRITICAL log entries (with a count of how many have been recorded since the server started). All counters and recent-error history are process-local and reset on restart.

### Soft-Delete and Restore

Admins can **soft-delete** any meeting (with a confirmation dialogue). A soft-deleted meeting is no longer joinable — attempting to join (by URL or otherwise) responds as if the meeting did not exist, any clients currently connected to the meeting are disconnected, and the meeting is hidden from every user's home-page meeting lists. Soft-deleted meetings remain visible on the admin active-meetings list, rendered with a strikethrough and with the meeting ID no longer linked. A soft-deleted meeting is still subject to the normal 90-day inactivity retention (see **Persistence**), so it is eventually purged outright.

Admins can **restore** a soft-deleted meeting. The Delete button on each admin row is replaced by a **Restore** button on rows in the soft-deleted state; clicking it returns the meeting to the live set immediately, with no confirmation prompt. Restored meetings become joinable again and reappear in associated users' home-page meeting lists.

### Premium Users

Premium-tier users are designated via the **Premium Users** section of the Admin tab, by either a GitHub username or a provider-qualified identifier (the same two forms admins are configured with). Admins add or remove premium users at runtime; changes take effect immediately for every connected participant of any meeting where the affected user is present — the premium badge appears or disappears next to their name and their queue-entry glow turns on or off without a refresh. The premium list is persisted server-side and survives restarts. (The premium visual treatments themselves are described under **User Roles → Premium-tier users**.)

## Keyboard Shortcuts

Pressing `?` opens a dialog listing the keyboard shortcuts in groups, each under a heading (on the meeting page: Queue, Display, Navigation, and General), with each shortcut's key beside a short label. The queue-entry and **Next Speaker** shortcuts are labelled as their buttons are. Below the list, a **Keyboard shortcuts** switch enables or disables shortcuts; it states in words whether they are on, and notes that they are ignored while typing in a text field. The list is dimmed while shortcuts are off. This preference is persisted to `localStorage` and defaults to enabled. (The same switch also lives in the Preferences modal; both locations read and write the same value.) Shortcuts are always disabled when the user is typing in a text field. The `Escape` key works even when shortcuts are globally disabled, so that any open dialog can always be dismissed. Available shortcuts:

| Key     | Action                      | Where              |
| ------- | --------------------------- | ------------------ |
| `n`     | New Topic                   | Meeting page       |
| `r`     | Reply to current topic      | Meeting page       |
| `c`     | Clarifying Question         | Meeting page       |
| `p`     | Point of Order              | Meeting page       |
| `s`     | Next Speaker (chair only)   | Meeting page       |
| `f`     | Toggle presentation mode    | Meeting page       |
| `1`–`4` | Switch to the _n_th tab     | Any tabbed page    |
| `?`     | Toggle shortcuts dialogue   | Anywhere signed in |
| `,`     | Toggle preferences dialogue | Anywhere signed in |

A numeric key selects the _n_th tab of whichever page the user is on, counting the tab bar from left to right; a key with no corresponding tab does nothing. The meeting page has four tabs (Agenda, Queue, Log, Help). The home page has Home and Help, plus — for admins only — Admin in second place, so an admin's `2` and `3` select Admin and Help while everyone else's `2` selects Help and `3` is unbound. The `?` dialog lists only the numeric keys the current page and user actually have, each described by the tab it selects.

The two General shortcuts — `?` and `,` — work on every signed-in surface, so they are available on the home page as well as inside a meeting. Neither works on the login page, which has no preferences modal or shortcuts dialogue to open. The meeting-page shortcuts are registered as soon as the page is opened, including while the meeting data is still loading.

While shortcuts are enabled, the entry type buttons and the **Next Speaker** button each show their key as a small keycap beside the label, and tell assistive technology about it. The keycaps are not shown on devices whose primary pointer is coarse, such as phones and tablets, which seldom have a keyboard, nor while shortcuts are disabled.

The queue-entry shortcuts are subject to the same gates as the buttons they mirror: `n`, `r`, and `c` are no-ops whenever the corresponding entry type is not currently addable (while no agenda item is current, while the queue is closed to a non-chair, or — for `r` — when there is no active topic). `p` always works.

Context-specific editing shortcuts are documented with their features: Ctrl/Cmd+Enter submits a dialog or editor (the agenda-advance confirmation, the prologue/epilogue editor), Backspace removes the most recent chip in a presenters input, and Esc dismisses an open dialog.

## Preferences

The hamburger menu in the top-right navigation contains a **Preferences** entry that opens a modal for user-facing settings. The modal can also be toggled with the `,` keyboard shortcut, on the home page as well as inside a meeting. It is a modal dialog (see **Dialogs** for its dismissal behaviour). Changes are saved immediately to `localStorage` and applied right away — there is no explicit Save button. Each on/off setting is a switch, shown with the setting's name, its current state in words ("On" or "Off"), and a line describing what it does. Current preferences:

- **Keyboard shortcuts** — a switch that enables or disables global keyboard shortcuts. Mirrors the switch inside the `?` dialog; both locations read and write the same value.
- **Notifications** — a top-level switch plus a checkbox per event (see the **Notifications** section below).
- **Theme** — choose Light, Dark, System, Inverse System, Random, or Inverse Random (see **Dark Mode**).
- **Saved topics** — manage the personal saved-topics list (see **Queue → Saved Topics**).

## Notifications

Browser-native notifications can be enabled from the Preferences modal. The top-level **Notifications** switch is off by default; the first time the user switches it on, the browser prompts for permission. If permission is granted, the switch stays on. In a browser without notification support, the switch is disabled and its description says so. The per-event checkboxes can be changed only while the switch is on, and default to on, except for the two chair-oriented ones (point of order and agenda-item overrun) which default to off:

- **When your queue entry is next** — a queue entry you authored has reached the head of the queue.
- **When your agenda item is next** — the agenda item immediately after the current one lists you as one of its presenters. Each presenter who has opted in is notified independently. (Items with no presenters trigger no notifications.)
- **When the meeting has started** — fires once when the first agenda item becomes active. Mutually exclusive with "agenda advances" — only the meeting-started notification fires on the initial transition.
- **When the agenda advances** — the current agenda item has changed after the meeting is already underway.
- **When a poll has started** — a chair has opened a new poll. The chair who started the poll is not notified about their own action.
- **When a clarifying question is raised on your topic** — you are the current topic author, and someone else has queued a clarifying question. You are not notified about your own questions.
- **When a point of order is raised** — another participant has added a point-of-order entry. The author of a point of order is not notified about their own. Off by default.
- **When a poll is requested** — a participant has submitted a poll request (see **Polls → Poll Requests**). Only fires for chairs of the meeting; the requester is not notified about their own request. Off by default.

- **When the current agenda item exceeds its time estimate** — a time-based notification that fires once, the moment the current agenda item crosses its estimate. Skipped if the item was already overrun when the page loaded. Off by default.

If the user denies permission at the browser prompt (or permission was already denied for the site), the top-level switch silently stays off. If permission is later revoked through browser settings, the next in-page transition detects the change, self-heals the preference back to off, and no notification is fired.

Notifications are generated by the open meeting page, so they fire whether or not its tab is in the foreground, but not once the tab has been closed, or suspended by the browser, as mobile browsers do to background tabs. Clicking a notification brings the meeting's tab to the front, or reopens the meeting if its tab has since been closed. When the meeting is open in several tabs of the same browser, each event still produces a single notification.

Notification bodies that draw on user-authored markdown fields (topics, agenda item names, conclusions) are shown as plain text — link syntax collapses to the link label and any other inline markdown is stripped — because the browser's Notifications API displays the body verbatim with no formatting support. Date-times in them are converted to the viewer's time zone as they are on the page (see **Markdown & Links**).

All settings persist to `localStorage`.

## Toasts

Transient, in-app messages — server-reported errors, failed actions, and edit conflicts — surface as **toasts**: small dismissible cards stacked in the bottom-right corner (above the chair dock while it is shown), above all page content. Each toast has an explicit close (×) button. Most toasts are **transient** and auto-dismiss after a few seconds (e.g. "The queue is closed", "Failed to create meeting", a rejected action from the server); the edit-conflict warning is the exception — it is **persistent** and stays until the chair dismisses it, cancels, or saves. Toasts entering and leaving animate (a slide-and-fade), respecting `prefers-reduced-motion`.

This is distinct from the browser-native **Notifications** described above (which fire at the OS level, even when the tab is in the background) and from the connection status in the navigation bar (see **Real-Time Updates**).

## Presentation Mode

Pressing `f` toggles presentation mode, for showing the meeting on a projector. In presentation mode:

- The browser enters fullscreen.
- The navigation bar is hidden, and the connection status it carries (see **Real-Time Updates**) moves to the bottom-right corner, below the tab's content rather than over it.
- All interactive controls are hidden: forms, entry type buttons, drag handles, the queue entries' actions buttons and 👍 buttons, the chair dock, Request Poll, the agenda's controls for adding and exporting, the agenda rows' ⋯ menus, and the **Manage** chairs button.
- The agenda items, the chairs' avatars, the running poll and its pill, and +1s on EOM entries remain visible, and the Queue tab shows what is happening now and the head of the queue, as below.

Pressing `f` again (or exiting fullscreen via the browser) returns to normal mode.

### The Queue Tab in Presentation Mode

The Queue tab is laid out for a room to read from a distance. It is sized to the screen, as a slide is, so that it fills a projector at any resolution, with what is happening now, the queue's entries, and any running poll in type large enough to read from the back of the room.

- **What is happening now** is the card at the top of the Queue tab (see **Queue → Current Agenda Item**), as it is there but larger, and without **Request Poll**.
- **The head of the queue** is shown below: up to its first 5 entries, each drawn as on the Queue tab (its position number, then its topic over its author and any +1s), but with nothing to act on: no drag handle, actions button, or 👍 button. They sit under the same group headers as on the Queue tab, each counting all the entries of its group, including any not shown.
- An entry is shown whole or not at all: those that would be cut off at the bottom of the screen are left out. How many fit depends on how much room what is happening now takes, and on the shape of the screen: the layout is scaled to fill its width, so a 4:3 screen leaves more room below than a 16:9 one.
- A line along the bottom says how many entries aren't shown ("+ 2 more"), with the connection status at its other end. While the queue is empty, it says so in place of the entries.
- **The running poll** opens over the tab as it does elsewhere (see **Polls**), but drawn as large as the rest of the tab, so the room can read its question, options, and counts. It keeps its controls, so a chair presenting from their own device can still stop it, and anyone can hide it and bring it back from the pill.

## Dark Mode

The application supports light and dark palettes, controlled by the **Theme** setting in the Preferences modal. The default is `System`, which follows the operating system's `prefers-color-scheme` and switches live when the OS setting changes. The available choices are:

- **Light** — always the light palette.
- **Dark** — always the dark palette.
- **System** — matches the OS setting.
- **Inverse System** — the opposite of the OS setting: dark while the OS is light, light while the OS is dark. Like `System`, it tracks the OS setting live, so flipping the OS scheme flips the application the other way immediately.
- **Random** — light or dark, chosen by an even coin flip on page load. The choice holds for the lifetime of that page; only a reload re-rolls it.
- **Inverse Random** — the opposite of whatever `Random` resolved to. Both themes read the same per-page-load coin flip, so at any moment they are exact opposites of each other: switching between the two in the Preferences modal flips the palette back and forth deterministically, without re-rolling.

Neither random theme responds to the OS setting.

The choice is persisted to `localStorage` and re-applied before the first paint on subsequent loads. For the random themes it is the _preference_ that persists, not the palette it produced — a reload keeps the setting and draws a fresh flip.

## Accessibility

UI elements should meet the WCAG 2 AA minimum contrast ratio thresholds (4.5:1 for normal text, 3:1 for large text) in both the light and dark palettes so that users with low vision can read the interface without strain.

Every focusable control shows keyboard focus the same way, in place of the browser's own indicator: a teal outline set slightly apart from the control, with at least 3:1 contrast against the page in both palettes. It appears when focus arrives from the keyboard, and on a text field whenever it has focus, but not when a button is clicked. A selected state, such as a chosen poll option, is never shown by an outline alone, so focus can't be mistaken for a choice. The outline stays visible in the operating system's forced-colours (high-contrast) modes.

Any animations should be disabled when the user agent indicates that the user prefers reduced motion (i.e. the CSS `prefers-reduced-motion: reduce` media query matches).

Form fields with constraints (required text fields, the numeric estimate/capacity inputs with their min/max bounds, and the agenda-import URL) give **inline validation feedback**, but only _after_ the user has finished interacting with a field — never prematurely while typing or on first load. A field left invalid once the user moves on (e.g. a required name left empty, or a number outside its allowed range) shows a red border and a subtle red tint; required fields show a subtle green border once satisfied. The feedback clears the instant the value becomes valid. This visual state is mirrored to assistive technology (the field is marked invalid for screen readers at the same moment the styling appears), and submitting a form with an invalid field focuses the first offending field and shows the browser's native validation message.

## Real-Time Updates

All meeting state changes are broadcast to all connected participants in real time. This includes:

- Meeting title changes
- Agenda item additions, edits, deletions, and reordering
- Queue additions, edits, deletions, reordering, and +1s
- Current speaker and current topic changes
- Agenda item advancement
- Poll state, options, and reactions
- Pending poll requests (to chairs and the requester only; see **Polls → Poll Requests**)
- Log entries for significant meeting events

The navigation bar shows the connection status in words, after a coloured dot: **Live** (green) while connected to the server, **Disconnected** (red) once the connection is lost, and **Connecting…** (grey) before the first connection is made. This helps participants know whether they are seeing live state; the word, not the colour, carries the meaning. While connected, hovering the status reveals the current number of active connections to the meeting, which screen readers also announce with it. Changes of status are announced to screen readers; changes in the connection count are not. In presentation mode the status sits in the bottom-right corner instead (see **Presentation Mode**).

If the deployed server version changes while a participant is in a meeting — for example after a redeploy — a banner appears at the top of the meeting page reading "A new version of TCQ is available. Reloading in N seconds…" with a countdown and an immediate "Reload now" button. The page reloads automatically after the countdown. The short grace period lets participants copy anything they were typing before the reload discards in-progress input. The check is scoped to the meeting page (the only surface that pins the participant to a specific server via a long-lived WebSocket); other pages reload naturally on next interaction.

## Error Handling

- Fatal errors (e.g. "Meeting not found" when a meeting fails to load) are shown as a full-page error with a link back to the home page.
- Non-fatal errors (e.g. "Only chairs can...", "The queue is closed") are shown as transient, dismissible toasts (see **Toasts**).

## Persistence

Meeting state is persisted and survives server restarts. Meetings are automatically deleted 90 days after anyone last interacted with them. Creating a meeting counts as an interaction, as does every change to it: adding, editing, removing, or reordering agenda items, sessions, and queue entries; giving or withdrawing a +1 on an EOM entry; renaming the meeting; editing the chairs or the agenda prologue and epilogue; opening or closing the queue; advancing the speaker or the agenda; starting, stopping, or reacting to a poll; requesting a poll or withdrawing or dismissing a request; and importing an agenda. Opening, viewing, or leaving a meeting does not count, so a meeting that people only look at is still deleted 90 days after its last change.

The meeting log is permanent and cannot be edited or deleted during the meeting's lifetime. It is available to all connected participants and updated in real time.

## Limits

TCQ is a free service on a single small server, so it bounds what any one person or meeting can consume. Every limit sits well above what a real meeting needs.

### Rate Limits

Each signed-in user may perform these actions at most so often, counted over a rolling window. Admins are exempt from all of them.

| Action                                                         | Limit              | When exceeded                                                    |
| -------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------- |
| Creating a meeting                                             | 5 per 24 hours     | A toast saying how long until another can be created             |
| Importing an agenda (URL and file imports share one allowance) | 15 per 24 hours    | The import's inline error, saying how long until the next import |
| Username autocomplete searches                                 | 50 per minute      | No suggestions appear until the minute has passed                |
| Actions in a meeting (adding, editing, reacting, and so on)    | 40 per 10 seconds  | The action is dropped; one toast per burst says how long to wait |
| Looking people up by username or account                       | 250 per hour       | The name is recorded as typed, as for someone without an account |
| Starting a sign-in, per network address                        | 100 per 15 minutes | A plain-text page saying how long to wait                        |

A user may also have at most 20 connections to the server open at once, across all their tabs, windows, and devices; a further connection shows an error asking them to close some. Admins are exempt.

### Sizes

Text fields stop accepting input at these lengths, in characters, and the server refuses anything longer:

| Field                               | Limit  |
| ----------------------------------- | ------ |
| Meeting title                       | 200    |
| Agenda item name                    | 2,500  |
| Session name                        | 300    |
| Queue topic, including saved topics | 1,500  |
| Poll topic                          | 750    |
| Poll option label                   | 200    |
| Agenda item conclusion              | 7,500  |
| Prologue and epilogue (each)        | 10,000 |
| Username or free-text name          | 200    |
| Agenda import URL                   | 500    |

An agenda item may have at most 15 presenters, and a poll at most 50 options. An agenda file may be at most 64 KB; a larger one is refused before it is uploaded. An agenda import that breaks any of these limits is refused whole, naming the first entry at fault.

### Per-Meeting Limits

These apply to everyone, admins included:

- **Chairs:** at most 60. Once a meeting has 60, the add-chair input is disabled.
- **Agenda:** at most 600 entries, items and sessions together. Once the agenda has 600, the controls for adding an item or session are disabled. An import that would take the agenda past this is refused whole.
- **Queue:** at most 400 entries. A participant who isn't a chair may have at most 30 entries in the queue at once, Points of Order included.
- **People:** at most 2,000 people recorded in a meeting by naming them as chairs or presenters, or by restoring queue entries on their behalf. Joining a meeting is never refused.
- **Log:** at most 15,000 entries. Later events are not logged.
- **Remaining queue:** the queue recorded in the log when the agenda advances lists at most 100 entries, followed by a line saying how many more there were.
- **+1s:** at most 1,000 at a time, counted across the queue and the speakers of the topic under discussion. Once a meeting holds that many, the 👍 buttons for giving one are disabled; withdrawing one still works.
- **Size:** once a meeting holds about 800 KB of content, actions that add content — renaming the meeting, adding or editing agenda items, sessions, queue entries, polls, the prologue or epilogue, giving a +1, and recording a conclusion — are refused with a toast asking the chair to delete content to make room. Deleting, reordering, advancing (without a conclusion), withdrawing a +1, and reacting to polls keep working, so the meeting can always continue and be cleaned up.

A refused action shows its reason as a toast, or, for agenda imports, as the import's inline error.
