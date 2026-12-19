# TCQ — Product Requirements Document

TCQ is a real-time web application for managing a structured discussion queue during agenda-driven committee meetings. It enables chairs to control the flow of discussion and participants to queue themselves to speak on topics.

## User Roles

### Participants

All authenticated users are participants. They can:

- Create meetings, each of which they then chair
- Join an existing meeting by its meeting ID
- View the agenda and current meeting state (current agenda item, current speaker, queue)
- Add themselves to the speaker queue with a topic description and entry type
- Edit their own queue entries
- Remove their own entries from the queue
- Raise a point of order, and +1 other people's
- React during a poll
- Correct, add, or remove the conclusion of a finished agenda item that they presented (see **Log → Editing Conclusions**)

### Chairs

The meeting creator is the initial chair. In addition to all participant capabilities, chairs can:

- Rename the meeting (see **Meetings → Meeting Title**)
- Edit the list of chairs (add or remove others, but cannot remove themselves)
- Add, edit, delete, and reorder agenda items
- Start the meeting / advance to the next agenda item
- Put an unfinished agenda item off until later, along with its queue (see **Meetings → Coming Back to an Item Later**)
- Correct, add, or remove the conclusion of any finished agenda item (see **Log → Editing Conclusions**)
- Advance to the next speaker
- Edit, reorder, and remove any entry in the speaker queue
- Close and reopen the queue to prevent or allow new entries from participants
- Take down any point of order once it has been dealt with
- Initiate, configure, and stop polls
- Copy poll results to the clipboard

### Admins

Admins are designated via server configuration, by either a GitHub username or a provider-qualified identifier (e.g. `github:12345`, `google:1057…`, `orcid:0000-0002-1825-0097`). Restarting the server with a changed list of admins takes effect at once, even for users who are already signed in. In addition to all participant capabilities, admins can:

- Use the **Admin** tab on the home page, with its active-meetings list, diagnostics, and premium-user management (see **Admin Tools**).
- Soft-delete and restore any meeting (see **Admin Tools**).
- Edit the chair list for any meeting, even if they are not a chair themselves.
- Remove themselves from the chair list, including when they are the last chair (allowing an empty chair list).

Admins are also exempt from the per-user rate limits (see **Limits**), though not from the per-meeting ones.

Admin status is independent of the premium tier: a user can be either, both, or neither.

### Premium-tier users

The premium tier is a user-visible status that may gate additional features over time. It is managed by admins at runtime (see **Admin Tools → Premium Users**) and confers **no additional permissions or capabilities beyond a regular participant**. Premium status is independent of the admin role: a user can be either, both, or neither.

A premium user is marked in 2 ways, both visible to every participant in the meeting (not only to the premium user themselves):

- A verification-style badge, which pulses gently and reads `TCQ Premium™` on hover, follows the user's display name **wherever their user badge appears** (see the list under **Authentication → Display Names & Avatars**), where the current topic names its author, and where a poll option names those who chose it.
- Their queue entries glow softly.

## Authentication

### Providers & Login

Users authenticate via OAuth. The application supports multiple authentication providers, and the login page shows a "Sign in with …" button for each configured provider, following that provider's branding guidelines — currently **GitHub**, **ORCID**, **Discord**, **Google**, and **Microsoft**, in that order.

When an unauthenticated user follows a deep link to a specific page (e.g. a meeting URL), completing login returns them to that page rather than the home page.

Above the buttons, the login page says where signing in leads. At a meeting's link, it names the meeting, so that people can tell the link has brought them to the right place: "Sign in to join", then the meeting's title, and, while the meeting is live (as on the home page: at least 1 client is connected and it hasn't concluded), "Live" and the number of active connections, looking just as the connection status does inside the meeting (see **Real-Time Updates**). These are as of when the page loaded. Anyone who has a meeting's link can therefore see its title and how many are connected to it without signing in, but nothing else about it.

At a link to no meeting, the login page says so, rather than leaving it until after sign-in: "There’s no meeting called “{ID}”", with the suggestion to check the link for a typing mistake or sign in to find your meetings. Signing in then leads to the page described under **Meetings → Joining a Meeting**. Anywhere else, or if the meeting can't be looked up, the page reads "Welcome to TCQ", and signing in still works. Until the meeting has been looked up, the page reads "Sign in to join", then "Loading the meeting’s name…". Signing in doesn't wait for it: the buttons are there meanwhile, and they keep their place as the text above them changes, unless the title is so long that the window has no room for it above them.

### Identity & Namespacing

A user's display name, account identifier, and organisation (as supplied by their provider) are used as their identity within the application. Their identity is namespaced by provider, so accounts from different providers never collide.

Each provider contributes an account identifier: the numeric user ID for GitHub and Discord, the ORCID iD, or the Google or Microsoft account ID. GitHub and Discord users also have a handle (their login or username), by which people recognise and enter them; **ORCID**, **Google**, and **Microsoft** users have none.

### Display Names & Avatars

The "user badge" is a user's avatar and name, with their organisation where there is room for it. It appears in the queue entries, the current speaker and the line that names them on the other tabs, who is up next, agenda item presenters, points of order, poll requests, the Chairs dialog, the navigation bar and user menu, the meeting log, and the admins' list of premium users. The current topic shows its author's avatar and name without their organisation, and the Agenda tab shows the chairs as avatars alone, which list them in full when pressed, as a poll option's tooltip lists those who chose it (see **Lists of Participants**).

The **visible label is the person's display name**, and the account identifier only if there is nothing better. A GitHub user with no display name is shown by their login, a Discord user by their username, an ORCID user by their ORCID iD, and a Google or Microsoft user by their email, or by their bare account identifier if that isn't known either.

Avatars are provider-specific: a Google user's avatar is the profile picture supplied by Google at sign-in, and a Discord user's is the avatar supplied by Discord; ORCID and Microsoft supply no avatar, so theirs comes from Gravatar (their photo when their email is registered with Gravatar, otherwise a generated identicon). A generic silhouette stands in for an avatar that is missing, or whose image fails to load.

### Disambiguation Tooltip

Hovering the name in a user badge, or that of the current topic's author, reveals a tooltip with the most recognisable identifier the provider offers, suffixed with the provider, so people who share a display name can be told apart:

- a GitHub user's `@handle` or a Discord user's `@username` (e.g. `@nelly · discord`);
- a Google or Microsoft user's email (the UPN for Microsoft) (e.g. `someone@gmail.com · google`, `ada@contoso.com · microsoft`), since their account ids are opaque identifiers that mean nothing to a human — falling back to that id only when no email is known;
- and otherwise the bare account identifier (e.g. `0000-0002-1825-0097 · orcid`).

Where an avatar is shown without a name beside it, as among an EOM entry's +1s, hovering it shows the person's display name followed by this tooltip in parentheses (e.g. `Ada Lovelace (@ada · github)`).

Note a Google or Microsoft user's email is therefore visible to other participants who hover their badge.

### Lists of Participants

Where avatars are shown overlapping, without names beside them, as among the +1s on an EOM entry or a point of order and the chairs on the Agenda tab, pressing any of them, or the "and N more" beside them, lists everyone they stand for. The list gives each person's avatar, display name, premium badge, and organisation, 1 per line, with the viewer first, marked as their own avatar is beside the others. It shows about 8 people at a time, and scrolls to show the rest. Nothing in it can be pressed, so pressing it closes it, as do pressing anywhere else and Esc. It also closes once the mouse has moved away from both it and the avatars, as a poll option's tooltip does, so the 2 are never open at once; it stays for a finger, and for whoever has moved keyboard focus into it to scroll it. In presentation mode, which has nothing to act on, pressing the avatars does nothing.

The tooltip of a poll's option lists those who chose it in the same way (see **Polls**).

### Known-Users Cache

Because Google, Microsoft, and Discord (unlike GitHub and ORCID) offer no public way to look up an account by its identifier, the names and avatars of users who are _referenced_ in a meeting before they themselves sign in (a presenter listed on the agenda, a chair added by reference, a premium-list entry) are filled in from a **known-users cache**: any account that has been seen on the server before (it logged in, or joined any meeting) shows its real name and avatar wherever it's referenced. An account never seen on this server shows the generic placeholder (a silhouette, or for Microsoft an identicon) until it next appears. This applies to all providers but matters most for Google, Microsoft, and Discord.

### Mock Auth (Development)

In a non-production environment with no authentication provider configured, the server runs in mock auth mode with a fake user, allowing development without creating an OAuth App. In mock auth mode, a dev user-switcher in the navigation bar allows switching between different mock identities, and the login page shows a single, visually distinct "Enter dev mode" button rather than a provider button. Mock auth never activates in production: a production deployment that is missing its OAuth credentials fails closed (no login is possible) rather than silently granting everyone the admin mock identity.

### Cross-Tab Session Sync

Logging in, logging out, or switching mock users in a browser tab is reflected in all of that browser's other open tabs without losing in-progress edits (form drafts, scroll position, open meeting view).

## Home Page

The home page is organised into tabs: **Home**, an admin-only **Admin** tab (between **Home** and **Help**; see **Admin Tools**), and **Help**. The active tab is reflected in the URL fragment, which can also name a section of the Help tab's guide, as on the meeting page (see **Navigation**).

The top bar holds the TCQ logo, the tabs, and the user menu. In a window too narrow for all of it, such as a phone's, it shortens only as far as it must for its contents to fit: first the user badge shows only the avatar, as on the meeting page (see **Navigation**); then the logo loses the word "TCQ" beside its icon. Both are still there for screen readers. The logo is the page's main heading.

The **Home** tab leads with a single row for joining or starting a meeting:

- **Join** — a field that takes a pasted meeting link or a meeting ID, and a "Join" button. A link is any address with a `/meeting/{id}` path, from any host and with or without its scheme, query, or fragment; the ID is read from that path. Anything else is taken as an ID. Joining checks that the meeting exists before opening it, and shows a toast saying that there is no such meeting when it doesn't.
- **Create meeting** — a "Create meeting" button that opens a popover holding an optional "Title" input, which takes focus as it opens; a note that the user will be the meeting's first chair and can rename it later; a "Cancel" button; and a "Create meeting" button that creates a meeting with the current user as the sole chair and redirects to it (see **Creating a Meeting**). Pressing Enter in the title input also creates the meeting. Pressing Esc or "Cancel", clicking outside the popover, or pressing the first "Create meeting" again closes it; Esc and "Cancel" return focus to that button. Each time it opens, the title input starts empty. If the meeting can't be created, the popover stays open and an error toast says why.

Below the row, the home page lists every meeting the current user is associated with — as a chair, an agenda-item presenter, a queue speaker, or anyone who has joined via socket — in 3 lists, by how far along the meeting is (see **Meetings → Meeting Flow**). They are shown in this order:

- **In progress** — meetings that have started and haven't concluded, including those that are paused.
- **Coming up** — meetings that haven't started, whether or not they have an agenda yet.
- **Concluded** — meetings that have concluded.

Each meeting is shown by its title, and clicking anywhere on its entry opens it. A meeting the user chairs is tagged "Chair" after its title, and one in which they present an agenda item, but don't chair, is tagged "Presenter"; other meetings carry no tag. Every entry has a "Rejoin" button. The rest of it depends on whether the meeting is live, which means that at least 1 client is connected to it and that it hasn't concluded:

- A live meeting's entry shows "Live · N connected", where N is the current count of connected sockets, and, while an agenda item is current, what is being discussed, as "Now:" and the item's name.
- Any other meeting's entry shows the meeting's ID beneath its title, unless the title is the ID, and its last activity: a relative duration since anyone last interacted with the meeting (e.g. "5m ago"; see **Persistence** for what counts as an interaction).

Within each list, live meetings come first, and meetings are otherwise ordered most-recently-active first. A list with no meetings is hidden, so a user with no associated meetings sees none of them. The lists refresh every 10 seconds while the home page is open, so that they follow clients connecting and disconnecting, and meetings starting, concluding, and being continued.

## Meetings

### Creating a Meeting

An authenticated user clicks "Create meeting" on the home page, optionally gives the meeting a title (see **Meeting Title**), and clicks "Create meeting" there to create a meeting with themselves as the sole initial chair; without a title, the meeting is titled with its ID. The system generates a meeting ID consisting of 3 or 4 memorable, easily distinguished words, with either number as likely as the other. After creation, the user is taken directly to the new meeting's Agenda tab so they can immediately add agenda items and additional chairs.

### Meeting Title

Every meeting has a plain-text title that names it for everyone in it. A meeting created without a title is titled with its ID until a chair renames it, for example to "TC39 112th plenary". The title is shown in the navigation bar beside the logo, and shortened when the bar runs short of room (the full title appears on hover). It is the meeting page's main heading. Leading and trailing whitespace is trimmed.

Participants see the title as plain text. For chairs it is a button that opens a **Rename meeting** dialog with a "Meeting title" input prefilled with the current title; the empty input shows the meeting ID as its placeholder. **Save** applies the new title for every participant in real time; saving an empty title titles the meeting with its ID again. **Cancel** closes the dialog without changes, and each time the dialog opens it starts from the meeting's current title. A chair who loses chair status while the dialog is open sees it close.

### Sharing a Meeting

**Share** in the hamburger menu (see **Navigation**) opens an **Invite participants** dialog, available to everyone in the meeting. Its heading reads "Invite participants to {title}". It contains:

- the meeting's link, in a read-only field that selects its whole contents when focused, beside a **Copy link** button (see **Copying to the Clipboard**);
- a QR code encoding the link, which phone cameras can read in every theme;
- the meeting ID in large type, with the line "Join at {host} with this ID, or scan the code."

### Joining a Meeting

Any authenticated user can join a meeting by entering its meeting ID or by navigating to the meeting's permalink (which includes the meeting ID in the URL). The letter case of the ID makes no difference in either; a permalink with capitals in its ID is replaced in the address bar by the one in lower case, with the rest of the address kept. Upon joining, the user receives the full current meeting state and all subsequent real-time updates.

If a user navigates to a non-existent meeting, whether through a mistake in the link or because the meeting has been deleted, they see a page that offers a way on:

- the heading "There’s no meeting called “{ID}”", and a line suggesting that they check the link for a typing mistake, and saying that meetings are deleted some time after their last use (see **Persistence**);
- the home page's join field and "Join" button, with the ID already in the field, ready to correct. It works as on the home page, so an ID that is still wrong shows a toast saying that there is no such meeting;
- the user's meetings, exactly as the home page lists them (see **Home Page**).

The page has none of the meeting view's tabs, connection status, or keyboard shortcuts, as there is no meeting for them to act on. Its top bar holds only the TCQ logo, which leads to the home page, and the user menu, whose badge shows only the avatar when the bar is short of room, as on the home page (see **Home Page**).

A meeting's link with its ID left off leads to the home page. Any other address that is neither the home page's nor a meeting's is answered with "Not found", whether or not the user is signed in.

### Meeting Flow

1. A chair creates a meeting and shares it with participants (see **Sharing a Meeting**).
2. Participants join.
3. The chair starts the meeting (see **Starting the Meeting**), which makes the first agenda item current; its first presenter, if any, becomes the current speaker (see **Agenda**).
4. Participants enter the queue to discuss the item.
5. The chair advances through the queue.
6. When discussion on the item is complete, the chair advances to the next agenda item, recording a conclusion for the one that finished (see **Advancing the Agenda**).
7. At the end of a session (see **Agenda → Sessions**), such as before lunch, the meeting pauses until a chair resumes it.
8. This repeats until the agenda is exhausted, and the chair concludes the meeting.

A meeting therefore passes through 4 states, which the queue view and the chair dock (see **Queue → Chair Dock**) reflect:

- **Not started** — until the agenda has an item to start on, the queue view says "No agenda yet" and what has to happen first: chairs read "Add agenda items, then start the meeting." beside a **Go to the Agenda** link to the Agenda tab, and everyone else reads "The chairs are preparing the agenda." Once it has an item, the queue view says "This meeting hasn't started", with who will start it ("A chair will start it." or, to chairs, "Start it when you're ready.") and, under "First up", the item it will start on: its number, name, presenters, and estimate. The chair dock then holds a **Start meeting** button, which names that item too (see **Starting the Meeting**).
- **In progress** — an agenda item is current, and chairs see an advance button instead, reading **Next agenda item** while more items remain, **Conclude session** on the last item of a session that has more items after it, and **Conclude meeting** on the final item.
- **Paused** — a session has ended, or a concluded meeting has been given another item, and no agenda item is current until a chair resumes the meeting, so that no item's time runs through a break. The queue view says "This meeting is paused", with which session ended and when, and who will resume it ("“Morning” ended at 12:00 PM. A chair will resume the meeting." or, to chairs, "Resume when you're ready."), and, under "Next up", the session and the item it will resume with, described as the first item is before the meeting starts. A pause that began on an earlier day says which, as in "ended at 05:02 PM yesterday". The chair dock holds a **Resume meeting** button, which any chair can use (see **Pausing Between Sessions**).
- **Concluded** — no agenda item is current, as before the meeting started, and the queue view says "This meeting has concluded", beside an **Export** button, which downloads the log as the Log tab's does (see **Log → Export**), and a **Read the Log** link to the Log tab. Chairs, who alone can add agenda items, also read "Add an item to continue.", which links to the Agenda tab (see **Continuing a Concluded Meeting**). The chair dock, with nothing left to do, is gone. From then on, the meeting's link opens the Log (see **Navigation**), which runs from the beginning of the meeting (see **Log → Log Display**).

While no agenda item is current, nobody can join the queue (see **Queue → When No Agenda Item Is Current**). Nothing on the queue view invites anyone into it, and it says nothing of who is speaking, who is up next, or the queue itself. Points of order can still be raised (see **Points of Order**).

### Starting the Meeting

A meeting starts for everyone at once, and that can't be undone, yet **Start meeting** is in the chair dock, on every tab, for as long as the agenda is being prepared, which can be days. So that nobody starts the meeting by mistake, the button opens a confirmation dialog, also titled **Start meeting**. The dialog names the item starting and its presenters, and says that this starts the meeting for everyone, and that the Log records the time. Its **Start meeting** button starts the meeting. Closing the dialog in any other way leaves the meeting unstarted.

While the dialog is open, the item it names follows changes to the agenda. If another chair starts the meeting first, or the agenda is left without an item to start on, the dialog closes.

### Advancing the Agenda

**Next agenda item** always opens a confirmation dialog, whatever the state of the queue, so that the chair can see what the step does and record a free-form conclusion for the outgoing item. The button is held for a moment whenever a different entry comes to the head of the queue (see **Queue → Queue Advancement**). The dialog names the item ending and the item starting, each with its presenters, and the chair can start a different one (see **Choosing What Comes Next**). If the item looks unfinished, the dialog also has **Add continuation…**, for coming back to it later (see **Coming Back to an Item Later**). If entries remain in the queue, a warning says how many this clears, beside a **Copy queue** button that copies them in the same format as the chair dock's **Copy queue** (see **Queue → Copy and Restore Queue**) and leaves the dialog open. If a poll is running, a notice says that this closes it and that the Log keeps its results, and gives the count of each option that has votes, highest first, as they come in, beside a **Copy results** button (see **Polls → Results**). Ctrl/Cmd+Enter in the conclusion field confirms, as **Advance** does, so chairs can advance without leaving the keyboard. A note with the conclusion field says that the conclusion can be added or changed later, in the Log (see **Log → Editing Conclusions**), so that nobody has to wait for its wording to be right. On confirming, any running poll closes, as with **Close poll** (see **Polls → Termination**), and is recorded in the log under the outgoing item, the conclusion is saved on that item and recorded in its "Finished" log entry, the queue and current topic are cleared, the next item's saved queue, if it has one, becomes the queue (see **Agenda → Saved Queues**), and its first presenter, if any, becomes the current speaker.

On phones, the dialog opens without the field, as the on-screen keyboard that comes with one would cover the button that confirms, and much of what the dialog says. In its place is **Add a conclusion**, with a note that one can also be added later, in the Log. It opens a dialog to write the conclusion in, above the keyboard (see **Dialogs → Writing on Phones**). **Save**, or Ctrl/Cmd+Enter, returns to the first dialog, which shows the conclusion, cut short if it is long, and **Edit conclusion** to change it. The conclusion is recorded only once the chair confirms the step. One that the dialog has as it opens, from an earlier look at it or from the last time that the item was current, is shown in the same way.

Closing the dialog without confirming, whether with **Cancel**, Esc, or a click outside it, keeps the conclusion typed into it, what was chosen to come next, and what was chosen about a continuation of the item, so that a stray click can't lose them, and so that the chair can check the queue partway through. Opening the dialog again brings them back, with the caret at the end of the conclusion if it is in a field, and a note says when the conclusion was last changed, as in "Draft kept from 10:02 AM". There is no note when the text is the same as the conclusion already stored on the item. The draft lasts until the item stops being current, and only in the window it was typed in: other chairs don't see it, and reloading the page loses it.

While the dialog is open, the items it names follow changes to the agenda, so it always names the item that confirming would start. If the item ending stops being current, because another chair has advanced past it or concluded the meeting, the dialog closes, along with the one that the conclusion is written in on phones, discarding the conclusion typed into either, so that confirming can't act on an item it doesn't name.

**Conclude meeting** opens the same dialog for the final item, titled **Conclude meeting** and naming only the item ending, so that a conclusion can still be recorded for it; its confirm button also reads **Conclude meeting**, and confirming concludes the meeting. Chairs can still carry on from there (see **Continuing a Concluded Meeting**).

**Conclude session** opens the same dialog for the last item of a session, when the item that comes next is in a later one. It is titled **Conclude session**, as its confirm button is, and names the item ending. What comes next is then not an item but the end of the session, so beside "Next" it has "End of session", above a line reading "This pauses the meeting until you resume it." A chair who would rather prolong the session can choose an item instead, with **Change…** (see **Choosing What Comes Next**).

### Choosing What Comes Next

When a presenter has to leave early, or isn't there yet, a chair can take the agenda out of order as they advance it. The dialog gives the whole name of the item starting, however long it is, then its presenters, and then has **Change…**. This opens a list of every item still to come, each with its name and estimate, under the name of its session. Choosing one puts its name and presenters in the dialog in place of the other's. The item that comes next on the agenda is chosen until the chair chooses another. If it is the only item to come, and the session isn't about to end, there is nothing to choose from, so there is no **Change…**.

Confirming moves the item chosen to directly after the one ending, wherever it was, and starts it. The rest of the agenda keeps its order, so the items that were passed over follow it.

At the end of a session, the list begins with "End of session", which is chosen until the chair chooses otherwise, and has every later item below it, the next session's first one included. Choosing one prolongs the session: the dialog and its confirm button then read as they do partway through a session, and confirming moves the item into the session that was about to end and starts it, without a pause. Choosing "End of session" again has the session end after all.

While the dialog is open, the list follows changes to the agenda. If the item chosen is deleted, or is no longer to come because another chair has moved it, the choice goes back to what the agenda has next. If the item can't come next after all, because another chair removed it just as this one confirmed, the dialog says so, and the current item doesn't end.

### Coming Back to an Item Later

When an item runs out of time, the dialog that ends it can put the rest of it off until later. Beside its confirm button, it has **Add continuation…** while the item looks unfinished: when at most 1 minute of its estimate is left or it has run over, or when anyone is still in the queue. Once the button is there, it stays until the dialog closes, so that it can't vanish as a chair reaches for it because somebody has left the queue.

Pressing it turns the dialog to a second step, titled "Add continuation". This says that it ends the item now, and that the item continues in the session the chair chooses, and asks for:

- **Where** — a list of the agenda's sessions, from the item's own one on, to choose 1 from. Each says which item the continuation would come after, at the end of the session, or that the session has no items yet, and how much of the session's time would be free, or how far over it is, as on the Agenda tab. The time counts the item as ending now, so one that ends early leaves its own session the time it didn't use. The next session is suggested, or the item's own if there is no later one, and the choice goes back to that suggestion if the session chosen is deleted. Places where the item would start again as soon as it ends are left out: the end of its own session when it is that session's last item, for example. If the chair has chosen a different item to come next, the list shows the sessions as they will be once it has moved. On an agenda without sessions, there is nothing to choose, and the step says that the item will continue at the end of the agenda.
- **For how long** — an estimate in minutes: the time that the item has left, or 15 minutes if that is longer. Emptying it leaves the continuation without an estimate.

If entries remain in the queue, it says that they go with the item, as in "It continues in the session you choose, with its 5 queue entries." If this pauses the meeting, it says that too. **Advance**, or **Conclude session** at the end of one, then ends the item as the first step does, with the conclusion written there. **Back** returns to the first step, where confirming ends the item without a continuation. What was chosen is there again if the chair returns to the second step. If other chairs' changes to the agenda leave nowhere to put the continuation, the dialog goes back to the first step and stays there.

The continuation is a new agenda item. It is called "Continuation: " followed by the item's name, unless the name starts that way already, so that an item can be put off more than once without collecting prefixes. It has the same presenters, and the remaining queue is saved with it, to be restored when the meeting reaches it (see **Agenda → Saved Queues**). An entry whose topic is still being written is saved with the topic it has so far. From then on, it is an item like any other, to rename, move, or delete. The item that ended is finished as usual, and its section of the Log still lists its remaining queue.

On the last item, there is nowhere later to come back to it, so there is no **Add continuation…**, unless sessions without items follow it. Its second step then has **Conclude session** rather than **Conclude meeting**, as something is left to come.

**Add continuation…** is disabled, and says why, when the agenda is full or the item's name is too long to add the prefix to (see **Limits**). If the continuation can't be added after all, for example because another chair has just deleted the entry that it was to follow, or moved it to before the current item, the dialog says why and the item doesn't end, so that its queue isn't lost.

### Pausing Between Sessions

Confirming **Conclude session** finishes the item as advancing always does, and then pauses the meeting instead of starting the next item. Sessions without items are passed over, so the meeting pauses only once between 2 items, however many sessions start between them. Finishing the agenda's last item concludes the meeting rather than pausing it, even if sessions without items follow. Items above the first session aren't in one, so finishing the last of them doesn't pause the meeting, and an agenda without sessions never does.

**Resume meeting** starts the next item at once, without a dialog like the one that **Start meeting** opens: its timer and its first presenter's start then. The button is held for 2 seconds as the meeting pauses, as it appears where **Next speaker** was, and another chair may have been about to press that. If 2 chairs press it together, only the first press counts.

Chairs can change the agenda during the pause, and the meeting resumes with whichever item then comes first after the place where it stopped. That can be one added to the end of the session that has just ended. Moving or deleting the item that the meeting stopped after doesn't move that place, so a chair can put an unfinished item off until a later session during the break. An item that the meeting has gone past stays behind that place wherever in the sessions before it a chair moves it, even to the bottom of the session that has just ended. Adding an item doesn't start it. If no items are left after that place, the queue view tells chairs "There's nothing left on the agenda. Add an item, or conclude the meeting.", and the button becomes **Conclude meeting**, which concludes it without a dialog.

Nobody is notified that the meeting has paused. The log doesn't record the pause: it has when each item started and finished.

### Continuing a Concluded Meeting

A chair continues a concluded meeting by adding or importing an item after all the others. That doesn't start the item. Instead, the meeting is paused, for everyone, as if it had paused rather than concluded when its last item ended: the queue view and the Agenda tab give that time, even if the item is added days later, and the new item is what it will resume with. If the last item wasn't in a session, the queue view has no session to name, and says "It paused at 05:02 PM yesterday." instead. Chairs can therefore add everything that is left to discuss, and put it in order, before anything is timed. **Resume meeting** then starts the first of those items, as after any pause (see **Pausing Between Sessions**).

A chair who thinks better of it can delete what was added, and then conclude the meeting again, with the **Conclude meeting** button that a paused meeting has when nothing is left on its agenda.

An item added before one that has finished leaves the meeting concluded, as the items after it are already complete. So does a session, until an item is added to it.

## Navigation

The meeting view has 4 tabs:

- **Agenda** — displays the chairs, the agenda's prologue and epilogue, and the ordered list of agenda items and sessions, with controls for managing them for chairs, and a list of the sessions beside them in a wide window (see **Agenda → Sessions List**).
- **Queue** — what is happening now, any pending poll requests, and the speaker queue, with the agenda beside them in a wide window (see **Queue**).
- **Log** — the meeting's minutes: a section per agenda item, newest first until the meeting concludes, recording its conclusion, the topics discussed, and the polls run, with a contents list beside them in a wide window, and behind a button in a narrower one (see **Log**).
- **Help** — a user guide to TCQ, meant to be read through before a first meeting, covering what most users need to know rather than every detail. It has 2 numbered parts, each of numbered sections. **For everyone** covers how a meeting runs (the order of entry types, and the current topic), joining and inviting others, reading the agenda, what the top of the Queue tab shows (and the agenda beside it), entering the queue (including saved topics, and when it can't be joined), managing your own entries (including EOM entries and +1s, markdown, and local date-times), points of order, polls and poll requests, the meeting log and export, presentation mode, and preferences, notifications, and keyboard shortcuts. **For chairs** covers setting up a meeting (including renaming it, managing chairs, and when **Start meeting** appears), building the agenda (including import and export, and the prologue and epilogue), sessions, running the meeting (Start meeting, Next speaker, Next agenda item, Conclude meeting, and taking down points of order), managing the queue (reordering, changing types, closing, copying, and restoring it), running polls and reviewing poll requests, and how long a meeting is kept (see **Persistence**). The chairs' part is shown to chairs in a meeting and to everyone on the home page.

  The section on the top of the Queue tab opens with a picture of the whole tab, with numbered badges on the current agenda item, the speaker, who is up next, and the entry type buttons along the bottom, which a numbered list below the picture explains in turn. The picture follows the app's theme. Sections refer to each other by number, as links.

  A contents list names every section shown, by number and title, as links, under its part with that part's reading time. On wider screens it sits beside the guide and stays in view as the guide scrolls, marking the section being read, as the Log's does (see **Log → Contents List**). On narrower screens it comes between the guide's introduction and its first part.

  Each section can be linked to, and its link opens the Help tab scrolled to it: the URL fragment `#help/` followed by the section's name, such as `#help/now`.

A tab opens at its top, wherever the last one was scrolled to, unless there is something further down it to show:

- **Agenda** — a form left open in the agenda, or else the session that the URL names, or else the current item or, while the meeting is paused, the place where it stopped (see **Agenda → Agenda Display**).
- **Queue** — the form of one of the participant's own entries, which can be at the end of a long queue: that of an entry just added from another tab, with its button or its keyboard shortcut (see **Queue → Entering the Queue**), or one left open.
- **Log** and **Help** — the section that the URL names.

As others add, change, move, and delete entries, and as the meeting pauses and resumes, the Agenda and Queue tabs keep whatever the participant is reading where it is on the screen, rather than following an entry that moved. An entry that takes up most of the tab stays in view even if it becomes much shorter or longer, as when its conclusion is corrected: if its end was in view, that stays where it was. While the top of the list is in view, it stays in view, so that what is added there can be seen. Whatever is behind the strip, or the lines, that stand in for the Queue tab's cards counts as out of view. An entry that the participant is dragging stays under the pointer throughout, and one that they are moving with the keyboard stays where they moved it, as do the entries around either.

Switching tabs keeps what was typed in a form left open on the tab: a new or edited agenda item or session, the prologue or epilogue, an agenda's URL to import, what is ticked in an agenda being imported, a queue entry, a queue to restore, or a conclusion in the Log. So does presenting the meeting (see **Presentation Mode**).

Below whichever tab is open, along the bottom of the page, sit the entry type buttons for entering the queue (see **Queue → Entering the Queue**) and, for chairs, while it has something for them to do, the chair dock below them (see **Queue → Chair Dock**), so that queueing and running the meeting never need a visit to the Queue tab. While a running poll is hidden, the poll's bar sits above them (see **Polls → Hiding the Poll**). Each tab scrolls above these bars, which never cover any of its content. Each bar is a region of the page, named for what it holds, so that screen readers can jump to it.

**Next speaker** ends the current speaker's turn, and **Reply** responds to the current topic, which is theirs or the one they are responding to, so every tab says who is speaking. The Queue tab has its card (see **Queue → Current Speaker**). Above each of the others, a line gives the speaker's avatar and name, their organisation (except on phones, where there is no room for it), the topic they queued with, as plain text cut short to fit, or a typing indicator if it was still being typed when they were called (see **Queue → Being Called While Typing**), and how long they have been speaking. For an EOM entry, the line has the **EOM** label before the topic, and no time, as its author isn't speaking (see **Queue → EOM Entries**). On the speaker's own screen, it is marked as theirs, as the card is. It stays in view as the tab scrolls, on phones as in wider windows, and never covers any of the tab's content. Pressing the line anywhere opens the Queue tab. It ends in a link, **Queue →**, that does the same, and that on phones only screen readers and the keyboard find. While nobody is speaking, such as after a turn ends with the queue empty, before the meeting starts, while it is paused, and after it concludes, there is no line. Points of order have lines of their own above it (see **Points of Order → Where They Are Shown**).

A top navigation bar shows the TCQ logo, the meeting's title (see **Meetings → Meeting Title**), the tabs (with the active one marked), the connection status (see **Real-Time Updates**), and the user menu (user badge and a hamburger menu button in OAuth mode, or a clickable user badge with user-switcher form alongside the hamburger menu in mock auth mode). The hamburger menu opens a dropdown with Share and Present (inside a meeting, once it has loaded; see **Meetings → Sharing a Meeting** and **Presentation Mode**), Preferences, Report an issue, and Sign out entries; the Report an issue entry opens the project's GitHub repository in a new tab.

On the meeting page, the title tells one meeting from another, so when the bar runs short of room, everything else gives way before the title is cut short. The bar shortens one part at a time, only as far as it must for its contents to fit: first the user badge shows only the avatar, leaving the name to screen readers; then the connection status shortens from "Live (12)" to "12" (see **Real-Time Updates**); then the gaps between the parts tighten. So the width at which each happens depends on the title, the user's name and organisation, and the number of connections, and each part returns to its full form as soon as there is room. While the user badge shows only the avatar, hovering it says who is signed in (see **Disambiguation Tooltip**), except in mock auth mode, where it says that clicking switches user.

On phones, the meeting page has a layout of its own, the **phone layout**, which it also uses in any window as narrow as a phone's, switching layouts as the window is resized; "on phones" refers to this layout throughout this document. Its top bar keeps only the logo, the meeting's title, the connection status, and the user's avatar, which in mock auth mode opens the user-switcher form. The tabs move to a tab bar along the bottom of the screen: **Agenda**, **Queue**, and **Log**, then **More**, which opens a menu holding **Help** and the hamburger menu's entries, so the top bar has no hamburger button. While the Help tab is open, **More** is marked as the active tab. While the user scrolls a tab's content down, the tab bar slides away off the bottom of the screen, giving its room to the content, so that more of the queue is in view; the poll's bar, the entry type buttons, and the chair dock stay. The tab bar slides back as soon as the user scrolls up or switches tabs, or the tab's content becomes short enough to fit, or keyboard focus moves to the bar, so that it can always be reached from the keyboard. While it is in view, it stays for as long as it holds keyboard focus, and from then until the user next scrolls down, so that nothing moves as focus leaves it. Any other key press leaves the bar away, even if the tab that the user last pressed still has the focus, as bringing it back would move the buttons above it.

The active tab is reflected in the URL as a hash fragment (`#queue`, `#agenda`, `#log`, `#help`). A fragment can also name a place within a tab, and opens the tab there: `#help/now` names a section of the Help tab's guide (see **Help** above), `#agenda/` followed by a session's ID names that session (see **Agenda → Sessions List**), and `#log/` followed by an agenda item's ID names that item's section of the Log (see **Log Display**). Switching tabs pushes a new browser-history entry, so the back button returns to the previously viewed tab rather than leaving the meeting. The browser back/forward buttons update the active tab in place without pushing further entries. An empty hash, as in the meeting's link, or an unrecognised one resolves to the Queue tab, or to the Log tab if the meeting had already concluded when the page loaded it, as people then come for its minutes. A meeting that concludes or resumes while it is open takes nobody to another tab.

## Dialogs

The application's dialogs (preferences, the keyboard-shortcuts reference, rename meeting, invite participants, the confirmation that starts the meeting, the agenda-advance confirmation, poll setup, reviewing a poll request, the running poll on phones and in presentation mode, the Log's contents list in a window without room for it beside the minutes, everything listed under **Writing on Phones** below, moving an agenda or queue entry, editing a saved queue, choosing what to import from an agenda, deleting an agenda entry once the meeting has started, deleting a queue entry, managing chairs, the prologue and epilogue confirmations, and admin delete-confirmation) are modal: while one is open keyboard focus is trapped inside it, and it can be dismissed by pressing Esc, clicking outside it, the platform back gesture, or its own close/cancel control (but see **Writing on Phones**, and **Agenda → Saved Queues**), with focus returning to whatever opened it, or, if a menu item opened it, to the button that opened the menu. Following a link in the contents list moves focus to the item instead (see **Log → Contents List**).

Dialogs built around a field (rename meeting, invite participants, the agenda-advance confirmation except on phones, those for writing on phones, moving an agenda or queue entry when its position is all there is to choose, and editing a saved queue) open with focus in that field. Dialogs whose first control would otherwise be a choice or an action (preferences, the keyboard-shortcuts reference, the running poll where it is a dialog, the Log's contents list where it is one, managing chairs, moving an agenda item that can come next, choosing what to import from an agenda, admin delete-confirmation, the confirmation that starts the meeting, the agenda-advance confirmation on phones, the agenda entry confirmations described under **Agenda Management** and **Sessions**, the queue entry confirmation described under **Queue → Deleting an Entry**, and the prologue and epilogue confirmations described under **Agenda Prologue and Epilogue**) open with focus on their title instead, so that a screen reader announces the dialog, no control appears selected before the user has chosen it, and a stray Space or Enter changes nothing; the first Tab reaches the dialog's first control. Poll setup and reviewing a poll request open on their title too, since Enter in their first field, the topic, would start the poll at once.

### Writing on Phones

On phones, the following are written in a dialog along the bottom of the screen, above the on-screen keyboard, instead of in their place on the page:

- a queue entry's topic, and the reason for a point of order;
- a new or edited agenda item or session;
- the agenda's prologue and epilogue;
- a conclusion in the Log;
- the conclusion of an agenda item that a chair is ending, from the dialog that ends it (see **Meetings → Advancing the Agenda**).

The dialog says what is being written and, where the page behind it would otherwise have to, what it belongs to: the agenda item whose conclusion it is, or the entry that a new agenda item or session will go below. The page goes on showing everything as it was before the edit. However much is written, **Save** (or **Add**) and **Cancel** stay in view. A second tap on **Add** while the dialog closes doesn't add a second entry, and one on **Save** doesn't press, or close, the dialog that ends an agenda item underneath.

If another dialog is open when there is something to write, this one waits for it to close. That can happen when a chair undoes **Next speaker**, giving a new entry back to an author who has gone on to request a poll (see **Queue → Undoing Next Speaker**). The conclusion of an item that a chair is ending is the exception: it is written over the dialog that it is opened from.

The dialog can be dismissed as any other can, and by swiping down on the top of it, all of which do what **Cancel** does. The prologue, the epilogue, and conclusions are the exception, as they can be long: once the text has been changed, only **Cancel** discards it, and clicking outside, swiping, and Esc do nothing. The back gesture then goes back as it does when no dialog is open, which keeps the text if that leads to another of the meeting's tabs.

What was typed is also kept when the user looks at another tab, which closes the dialog until they come back (see **Navigation**), and when the window is resized so that the layout changes, as when a phone is turned on its side: the form moves between the dialog and its place on the page, or in the dialog that ends an agenda item. If several forms are open on the page as it changes to the phone layout, the dialog starts with the one being typed in, and turns to the others as each is finished.

## Menus

Every menu (the hamburger menu, **Saved** topics, the ⋯ menu of a queue entry, an agenda row, the prologue, or the epilogue, the one beside **Add item**, the chair dock's, and **More** on phones) opens from a button and works by keyboard. It opens with focus on its first action, the arrow keys, Home, and End move between actions, disabled ones included, and Esc closes it, returning focus to its button. Choosing a disabled action shows why it can't be taken (see **Accessibility**), and leaves the menu open. Keys pressed in an open menu don't act as keyboard shortcuts. Clicking outside the menu, or its button again, also dismisses it, as does scrolling the list that its button is in. A menu never moves while it is open, even if others change the page in a way that moves its button, as whoever opened it may be about to press something in it. One in a row of the agenda or the queue stays open, and keeps its focus, as others add and move entries, unless that both moves its button and scrolls the list.

## Copying to the Clipboard

Every control that copies to the clipboard — **Copy link** (see **Meetings → Sharing a Meeting**), **Copy queue** in the chair dock (see **Queue → Copy and Restore Queue**), in the Next agenda item dialog (see **Meetings → Advancing the Agenda**), and in the Log (see **Log → Log Display**), and **Copy results** (see **Polls → Results**) — confirms with a brief "Copied" beside the control, which disappears on its own, or "Couldn't copy" if the browser denies access to the clipboard. The dock's **Copy queue** closes the menu it sits in, so its confirmation appears beside the menu's button instead.

## Dates and Times

Every date and time TCQ shows is in the viewer's own time zone. Day and month names are in English, like the rest of the interface, but the order of day and month and the choice of a 12- or 24-hour clock follow the viewer's own locale. A viewer whose browser prefers French sees "Wed, 9 Dec, 00:00" rather than "mer. 9 déc., 00:00", and a viewer in the United States sees "Wed, Dec 9, 12:00 AM". Where English has no regional variant for the viewer's region, international English conventions (day before month) are used, still with the viewer's own clock.

When the clocks go back in the viewer's time zone, an hour happens twice there, so 2 different moments can read as the same time. A time in that hour is followed by "(first)" or "(second)", to say which time round it is, wherever TCQ shows it, including in tooltips and notifications. This depends only on the moment and the viewer's time zone. For a meeting in Tokyo, which has no daylight saving, `2026-11-01T16:30[Asia/Tokyo]` and `2026-11-01T17:30[Asia/Tokyo]` are "Sun, Nov 1, 01:30 AM (first)" and "Sun, Nov 1, 01:30 AM (second)" to a viewer in Denver, whose clocks go back from 02:00 to 01:00 that night, but are not marked for a viewer in Tokyo or New York. Likewise, an item that ran for 20 minutes across the change reads "01:50 AM (first)–01:10 AM (second)" in the Log.

## Right-to-Left Text

The interface is in English, but people can write in any script. Whatever they write in a right-to-left one, such as Arabic or Hebrew, reads in its own direction, along with any digits, punctuation, and English words in it, and leaves everything around it in order. This goes for the names of people and organisations, the meeting's title, agenda items, sessions, topics, reasons for points of order, poll topics and options, and conclusions, wherever TCQ shows them, including in tooltips, notifications, and lists to choose from. So the number of items in a session still comes after the session's name, and a list of presenters is still in the order that they were entered in.

The direction of a text is that of its first letter, and a field takes that direction as the text is typed. In the prologue and epilogue, each paragraph, heading, list item, and table cell has its own, and code always runs from left to right. Text that is too long for its place is cut short at its end, never at its beginning.

Text that is copied or exported holds only what people wrote, with nothing added to it.

## Markdown & Links

### Inline markdown

Agenda item names, session names, queue entry topics, the reasons for points of order, agenda item conclusions, and poll topics support a limited subset of inline markdown: **bold**, _italic_, ~~strikethrough~~, `code`, [links](<>), bare-URL autolinks, and a small set of inline HTML tags (`<a>`, `<b>`, `<strong>`, `<i>`, `<em>`, `<u>`, `<s>`, `<del>`, `<ins>`, `<sub>`, `<sup>`, `<code>`, `<dfn>`, `<abbr>`, `<br>`). Links must use `http:`, `https:`, or `mailto:`.

Disallowed HTML, markdown images, and links with disallowed URL schemes (e.g. `javascript:` or `data:`) are **escaped to their literal source** at the write boundary — the user's text appears as written, with angle brackets and parentheses visible, rather than the save failing or the tag silently vanishing. So `<script>alert(1)</script>` typed into an agenda item name is stored and rendered as the visible text `<script>alert(1)</script>` (no script executes; no element is created). An inline-only field can't show a block construct, so a single line that markdown would read as one — a heading, list item, blockquote, horizontal rule, code fence, link definition, or footnote definition — is accepted as text, so `# of attendees`, `- 1 is lonely`, `> note`, and `2026. A year in review` are shown as typed. The stored text escapes the character that marks the construct, so the field's editor shows a backslash before it (`\# of attendees`). Content over several lines can form a structure the field can't show, so the strict validator rejects it: submitting a list, table, blockquote, heading, code block, or multiple paragraphs in an inline-only field surfaces a specific error like _"Lists are not supported"_. Rendering is **lenient**: legacy stored content that pre-dates the validator is escaped or flattened to its supported subset rather than crashing the page. Agenda import is also lenient. An imported name on a single line is shown as it is in the document, as a typed one is, disallowed nodes included, and one over several lines is flattened to its supported subset. Neither is cause to reject the import.

### GitHub issue and PR link prettification

GitHub issue and PR links get a display-time prettification: when the source is a bare URL autolink or a `[url](url)`-style link with no custom text, a URL of the form `https://github.com/<org>/<repo>/(issues|pull)/<number>` renders as `org/repo#number` (e.g. `tc39/ecma262#3776`). Links with author-supplied text (e.g. `[the PR](url)`) are rendered as written. Sub-views such as `/files` or `/commits/...` are not shortened. The link target is unchanged — only the displayed text differs. It is shortened too wherever the text is repeated without its formatting, as in a tooltip, a notification, the question that a dialog asks, or what a screen reader reads out for a button.

### Local date-times

A date and time written with its time zone or UTC offset in user-authored text is shown in each viewer's own time zone and locale, so remote participants never need to convert meeting times by hand. A chair can name a session `Day 1 2026-12-08T10:00[America/New_York]`, and a viewer in Tokyo sees `Day 1 Wed 9 Dec, 00:00` (see **Dates and Times**). The converted time is underlined with a dotted line, and hovering over it shows the text as it was typed.

The recognised form is an ISO 8601 / RFC 9557 date-time: a date `YYYY-MM-DD`, then `T` (or a space), then a time `HH:MM` with optional seconds and fractional seconds, then a zone. The zone is a UTC offset (`Z`, `-05:00`, `+05:30`), a time zone in square brackets (`[America/New_York]`, `[+05:30]`), or an offset followed by a bracketed time zone (`-05:00[America/New_York]`). Examples: `2026-12-08T15:00Z`, `2026-12-08T10:00-05:00`, `2026-12-08T10:00[America/New_York]`. The converted form includes seconds only when the original did, and the year only when it differs from the current year.

Anything else is shown exactly as typed. This includes a date-time with no zone (which names no particular moment), a date or a time on its own, compact forms such as `20261208T100000Z`, a date-time that does not exist (`2026-02-30T10:00Z`, `2026-12-08T24:00Z`), an unknown time zone, an offset that contradicts its bracketed time zone (`2026-12-08T10:00-08:00[America/New_York]`), and a date-time run together with surrounding letters or digits. Text in inline code, code blocks, and link text is also shown as typed, so code samples and URLs are never altered.

When a daylight-saving change makes a wall-clock time in a named time zone ambiguous, the moment that it names is worked out as follows: a time that occurs twice is its first occurrence, and a time that is skipped moves forward by the length of the gap (`2026-03-08T02:30[America/New_York]` is 03:30 EDT). An explicit offset selects the second occurrence of a repeated time (`2026-11-01T01:30-05:00[America/New_York]`). Whether the converted time is then marked "(first)" or "(second)" depends on the viewer's time zone, not on the one it was written in (see **Dates and Times**).

Conversion applies in agenda item names and conclusions, session names, queue topics, the reasons for points of order, the agenda prologue and epilogue, poll topics and option labels, the log, browser notifications, and the accessible labels and tooltips that repeat these fields. The meeting's title, editors, saved topics, Copy queue and the log's remaining-queue snapshot, Copy results, the log export, and the agenda export all keep the text as typed.

### Block markdown (prologue & epilogue)

The agenda prologue and epilogue (see **Agenda → Agenda Prologue and Epilogue**) accept a wider subset of markdown than the inline allowlist: paragraphs, headings (h1–h6), ordered and unordered lists (including nesting), thematic breaks (`---`), blockquotes, fenced code blocks, GFM tables, `<details>`/`<summary>` disclosure blocks, plus everything from the inline subset (bold, italic, code, links, autolinks, line breaks, allowed inline HTML). Every supported markdown construct's corresponding raw-HTML tag is also accepted, so authors can write `# heading` or `<h1>heading</h1>` interchangeably. Anything outside the allowlist — images, generic structural tags (`<div>`, `<span>`), XSS-vector tags/attributes (`<script>`, `<iframe>`, `<form>`, `on*` handlers, `style`, `class`, `id`, …), and `javascript:` / `data:` link schemes — is escaped to its literal source so the original markup appears as written; no element is created and nothing executes. Reference links, whose addresses are listed apart from them (`[docs]: https://example.com`), and footnotes are the exceptions. Text with either is refused, with an error that names it and, for a reference link, says how to write it instead.

### External links

Any link that points to a destination outside the application — whether it appears in a user-generated markdown field (agenda item names, session names, queue topics, the reasons for points of order, conclusions, poll topics, the agenda prologue and epilogue) or in the application chrome itself (e.g. the hamburger menu's Report an issue entry) — opens in a new tab or window, without giving the destination a handle on the TCQ page or its address, and is marked with an indicator so users can tell, before clicking, that the link leaves TCQ.

## Agenda

The agenda is an ordered list of entries. Most entries are **agenda items**; interleaved among them chairs may also add **session headers** that group a contiguous run of items by capacity (see "Sessions" below). Each agenda item has:

- **Name** — the title of the item.
- **Presenters** — zero or more users who will introduce/present it (each shown with their avatar). When the meeting advances to the item, the first presenter, if any, becomes the current speaker; if the item has no presenters, advancement leaves the floor open and no current speaker is set until a chair calls somebody from the queue.
- **Duration** (optional) — how long the item takes. Before an item is reached, this is an estimate, entered in whole minutes, of how long it will take; once the chair advances past the item, the estimate is automatically replaced with the exact elapsed time, so the agenda's estimates self-correct as the meeting progresses. Durations are always displayed rounded to the nearest minute, but the exact elapsed time is kept so that totals (such as a session's used time) don't accumulate rounding error. The agenda list labels the value as "Estimate" for future items and as "Duration" for past items, and measures the current item's time against its estimate (see **Agenda Display**).
- **Conclusion** (optional) — free-form text recording what was decided or concluded for the item. It is set in the dialog that advances past the item (see **Meetings → Advancing the Agenda**), and can be edited after that in the Log (see **Log → Editing Conclusions**); it is shown at the top of the item's section in the meeting log and underneath the item in the agenda list once the item has been advanced past. If an item that already has a conclusion becomes the current item again (e.g. via reorder), the dialog's conclusion field starts with the stored conclusion, rather than a draft from when the item was last current, so the chair can edit or replace it. If that conclusion is then corrected in the Log, the field follows it until the chair changes the text.

### Chair Management

The Agenda tab shows the chairs next to the "Chairs" heading as a row of avatars, the viewer's own first, each giving its chair's name on hover and to screen readers; chairs past the 8th are summarised as "and N more". Pressing the avatars lists every chair (see **Lists of Participants**). Chairs and admins also see a **Manage** button beside the avatars, which opens a dialog listing every chair by avatar and name:

- **Add** — an "Add a chair" input backed by username autocomplete, which also accepts a name that matches no suggestion (see **Username Autocomplete**). The input clears after each addition, so several chairs can be added in turn.
- **Remove** — a button on each chair's row. Pressing it asks "Remove [name] as a chair?" in place on that row, with **Cancel** and **Remove** buttons; the chair is only removed once confirmed, so a double press of the row's button only asks.

For regular chairs: they cannot remove themselves from the list (their own row has no such button), and at least 1 chair must remain. Admins bypass both restrictions — they can remove any chair, including themselves, even if it leaves the chair list empty. Someone who stops being a chair or admin while the dialog is open loses it.

### Agenda Management (Chair Only)

Chairs' controls for adding sit where what they add appears. Below the agenda, an **Add item** button opens the form for a new item at the end of the agenda, which takes the button's place until it closes; the ▾ menu attached to the button offers **Add session**, **Import from URL…**, and **Import from file…**. While the prologue or epilogue is unset, a button to add it takes its place, above the agenda or below **Add item** (see **Agenda Prologue and Epilogue**). An **Export** button at the end of the chairs' row exports the agenda while it is non-empty (see **Agenda Import & Export**).

An empty agenda, as a new meeting has, offers chairs **Start the agenda** in place of **Add item** and its menu, so that a chair with an agenda already written finds the imports straight away. It sets 3 ways to begin side by side, each saying what it takes: **Add an item** opens the form for a first item, **Import a TC39 agenda** opens the URL import form, and **Import a JSON file** opens the file picker. An **Add session** button below them adds a session instead. The options give way to the form for a first entry while it is open, and to the usual controls once the agenda has an entry. Everyone else, and chairs in presentation mode, see "The agenda is empty." instead.

Each agenda item and session header has a ⋯ menu offering **Edit**, **Add item below**, **Add session below**, **Move to…**, and **Delete**, which reads **Delete…** once the meeting has started, as it then asks for confirmation. An item's menu also offers **Add saved queue…**, or **Edit saved queue…** if it has one (see **Saved Queues**), and moves to the top and the bottom of its session.

New entries can also go anywhere after the first row: a row menu's **Add item below** and **Add session below** open the form for that kind of entry just below the row. An entry meant to go first is added and then moved there. The form opens in the agenda list where the entry will go, or on phones in a dialog that names the entry above it (see **Dialogs → Writing on Phones**), with its name field focused; Enter saves it and Esc, or its Cancel button, closes it. A form in the agenda opens with all of it in view, down to its buttons. If another chair deletes the entry the form was opened after, the form keeps its draft and stays where it was, after the nearest entry before it that remains, or at the start of the agenda if none does. Once the agenda reaches its limit of entries (see **Limits**), every control for adding an item or a session is disabled, saying why (see **Accessibility**). Someone who stops being a chair loses any of these forms they have open, along with the forms for editing items and sessions, the **Move to…** dialog, the saved queue, prologue, and epilogue editors, and the editor of anybody else's queue entry.

- **Add** — Add an agenda item with a name, zero or more presenters, and an optional estimate in whole minutes. Presenters are entered as chips in an input backed by username autocomplete, which also accepts a name that matches no suggestion, so presenters without an account can be recorded (see **Username Autocomplete**).
- **Edit** — Edit an existing agenda item's name, presenters, and estimate or duration in its place in the agenda, or on phones in a dialog, in the same fields as for a new item, starting from the item's current values. Saving changes only the fields the chair changed, so chairs who edit different fields of an item at once both keep their changes.
- **Delete** — Remove an agenda item. Until the meeting starts, the item is deleted at once. From then on, including after the meeting has concluded, a "Delete agenda item" dialog asks first, as everyone is working from the agenda and a deleted item can't be brought back. It names the item (for example, "Delete “Pattern matching for Stage 2.7”?"), and the item is deleted only once the chair confirms. The dialog closes if, in the meantime, another chair deletes the item or advances to it, or if the user stops being a chair. The current agenda item (the one actively being discussed) cannot be deleted — its menu has no Delete, and the server rejects the request if it arrives anyway. The chair must advance to the next agenda item first.
- **Reorder** — Drag-and-drop to rearrange agenda items, by a drag handle on each item; the rest of the row is not draggable. The handle remains active while an item is being edited in its row, so the chair can reorder it mid-edit without losing in-progress changes. Drag handles show, here and in the queue alike, only where there is room for them and something to drag them with: on phones, and on devices that have touch and no more precise pointer, such as a tablet without a trackpad, rows have no handles and can't be dragged, as a drag would fight the page's scrolling. The ⋯ menu moves them there, as it can everywhere. A device that reports no pointer at all keeps the handles, for use by keyboard. An item can also be moved with the keyboard: with its drag handle focused, Space picks it up, the arrow keys move it, and Space drops it (Escape cancels). Screen readers hear the item's name as it is picked up, what it would go after as it moves, and where it ended up.
- **Move to…** — A dialog for moving an item or session without dragging. Its **Position** list offers every place the entry could go — "At the start", "After the session “[name]”" for each session, and "After “[name]”" for each item — with the entry's current position preselected, and **Move** moves it there. While the meeting is under way, an item still to come can also be made the next, so the dialog has 2 choices. **Next**, which is chosen to begin with, says where that is, as in "After “Iterator join for Stage 3”, which is current". If the current item is the last of its session, the item moved prolongs that session. While the meeting is paused, it is the place just before the item that the meeting would resume with, as in "After the session “Day 2 — Afternoon”, when the meeting resumes". **Somewhere else** has the **Position** list, and choosing from the list chooses it too. An item that comes next already has just the list. If the meeting moves on while the dialog is open, **Next** follows it, and once the item is no longer to come, only the list is left. If another chair moves it on just as **Move** is pressed, the item stays where it was, and an error says that the meeting has moved on. The dialog closes if another chair deletes the entry. If they delete the one chosen to move it after, the nearest entry before that which remains is chosen instead, or the start of the agenda if none does.
- **To the top of the session** and **To the bottom of the session** — Move an item straight to either end of the session it is listed under. For an item above every session, or in an agenda without sessions, they read **To the top of the agenda** and **To the bottom of the agenda**, and move it to either end of the agenda. The one for the end that the item is already at is disabled, saying so. Sessions don't offer them, as a session moves without its items.

### Agenda Import & Export

Chairs can import an agenda from a **TC39 agenda URL** (a markdown document on the tc39/agendas GitHub repository) or from a **local JSON file**, using the **Import from URL…** and **Import from file…** actions of the menu beside **Add item**, or an empty agenda's **Import a TC39 agenda** and **Import a JSON file** options, and can **export** the current agenda to a JSON file. A URL import opens a form for the URL just below the control that opened it, and if the document can't be imported, the reason is shown there too, whichever kind of import it was. Otherwise, a dialog asks what to add from it. Nothing is added to the agenda before then.

#### Choosing What to Add

Agendas go on changing after they are first imported, as late items come in, so the same agenda may be imported several times. An **Import agenda** dialog therefore lists everything that was found in the document, as a checkbox for each entry. Items give their name, presenters, and estimate, and sessions their name and capacity. Names are plain text, without their links. A chair who has opened another dialog by the time the document has been read, as to end an agenda item, or is writing in the sheet on a phone, gets this one once that closes.

- **What is new** comes first and starts ticked. **What is on the agenda already** follows it, starts unticked, and leaves out presenters. Each part keeps the document's order. Above the list, the dialog sums this up: "**1 new item.** The other 9 items and 1 session are on your agenda already." If all of it is new, it says what was found, and that anything unwanted can be unticked, and if nothing is, "**Nothing new.**"
- An entry is on the agenda already if an entry of the same kind has the same name. Formatting, links, letter case, and spacing don't count, and neither do parentheses that have a link in them, or that say that something is "TBD", "TBA", or "to follow", as items gain slides in this way shortly before a meeting. Each entry on the agenda matches only 1 in the document, so a second "Break" is still new. An item renamed in any other way is new too. Differences in presenters and estimates are ignored, and importing never changes an entry that is on the agenda.
- If the agenda changes while the dialog is open, so does what is new, except that an entry which the chair has ticked or unticked stays as they left it.
- The dialog's button says what it adds, such as **Add 9 items and 1 session**. It is disabled, saying why, while nothing is ticked, or while more is ticked than the agenda has room for (see **Limits**).
- What is ticked is added after the existing agenda, in the document's order, unless a URL import slots it into sessions (see below). If the server refuses it, the dialog says why above its buttons, and keeps what was ticked.
- **Cancel** adds nothing, even while the dialog says that it is adding, unless the server has added it by then. The URL form stays open with its URL, in case that was the wrong one.

#### URL import (TC39 agendas)

The server fetches the document and parses its numbered list items and markdown tables to extract item names, presenters, and estimated durations (from the column TC39 agendas label "timebox").

While the agenda has a session, the URL form also offers a **Slot into sessions with time free** checkbox. When it is ticked, each item that the chair chooses to add, in source order, is inserted into the first existing session that isn't over and whose run still has enough remaining capacity, as the session's header counts it (see **Sessions**), without reordering any existing agenda entries; items that fit no such session are added at the end. A session is over once the meeting has moved past its run, or has concluded.

The server only fetches public HTTP or HTTPS addresses on the standard ports. An address that is, or resolves to, a loopback, private-network, link-local, or other non-public address is refused, as is a redirect to one. Documents larger than 128 KB, or that take longer than 10 seconds to fetch or to parse, are refused too.

#### Markdown parsing rules

- A presenter column or parenthetical may list multiple names separated by `,`, `&`, or whitespace-bounded `and` (or any mix), each becoming a distinct presenter; bare markdown links inside the parenthetical (slides/notes metadata) are ignored.
- If a row has no presenter information, the imported item is created with no presenters (the chair can edit one in afterwards).
- A numbered list item is imported only when its trailing parenthetical contains a duration (e.g. `(15m, Samina Husain)`, `(Chair, 10m)`, `(5m)`); a trailing parenthetical with no time (e.g. `(Jordan Harband)`, `(in insertion order)`) is treated as decorative metadata and the item is skipped, as are items with no trailing parenthetical at all.
- The parser still descends into any nested ordered list — children with their own timed parentheticals are imported as separate agenda items, and each child's name is prefixed with the chain of ancestor item names joined by `: ` (so "Project Editors' Reports → ECMA262 Status Updates (10m)" imports as `Project Editors' Reports: ECMA262 Status Updates`).
- Markdown formatting in item names is preserved.

#### File import (JSON schema)

File import accepts a JSON document that is a **top-level array** of entries — flat, mirroring the flat agenda data model (no object wrapper, no nesting). Each entry is discriminated by `type`: a session (`type: "session"`) or a topic (`type: "topic"`), and every entry requires a `name`. A session requires a `capacity` (positive integer minutes). A topic may optionally include `presenters` (an array of names) and a `duration` (a positive number of minutes; fractions are accepted so that a completed item's exact duration from an export re-imports unchanged). There are no field aliases — unknown fields (including `timebox`, singular `presenter`, or a nested `topics` array) are rejected. A file that can't be imported is refused whole, and the reason names the first entry at fault and what is wrong with it, as in “Entry 2 (“Morning”): Session capacity must be a positive whole number of minutes”. The file's size is limited (see **Limits**). For example:

```json
[
  { "type": "session", "name": "Tuesday morning", "capacity": 90 },
  { "type": "topic", "name": "Welcome", "presenters": ["Chair"], "duration": 5 },
  { "type": "topic", "name": "Secretary's report", "presenters": ["Samina Husain"], "duration": 15 },
  { "type": "topic", "name": "Temporal update", "presenters": ["Philip Chimento"], "duration": 30 },
  { "type": "session", "name": "Afternoon", "capacity": 120 }
]
```

#### Presenter resolution

Each parsed presenter name, from either kind of import, is looked up in the importing chair's provider directory, as username autocomplete searches it but without any global search (for a GitHub chair, only users known to the meeting and members of the chair's organisations; see **Username Autocomplete**). When a name yields exactly 1 match, the imported item is bound to that user; otherwise the name is recorded as typed, without an account.

#### Export

The **Export** button downloads the current agenda as a `.json` file in exactly the flat format the file import accepts, so an exported file can be re-imported. Sessions serialise as `{ "type": "session", "name", "capacity" }` and topics as `{ "type": "topic", "name", "presenters"?, "duration"? }`, with the optional topic fields omitted when empty. A completed item's `duration` is its exact elapsed time, written as unrounded fractional minutes (e.g. `10.666666666666666`), so re-importing the file reproduces the same session totals. Presenter names are the presenters' display names (free-text presenters round-trip verbatim; directory-resolved presenters export the display name the directory matched on). Saved queues aren't exported.

### Username Autocomplete

Every place the app accepts a user — the agenda form's presenters input, the inline agenda-item edit form, the chair-add input, the admins' input for adding a premium user, and the dev user-switcher — is backed by a fuzzy-match autocomplete dropdown that searches the **directory of the signed-in user's own provider**, and suggests only users of that provider.

For a **GitHub**-authenticated searcher the dropdown surfaces 3 deduped tiers in priority order:

1. Users already known to the current meeting. This is anyone the meeting state has ever recorded a user record for, and once recorded a user is never removed. Specifically it covers:
   - **Anyone who has connected to the meeting via a socket** (from the moment they join, even if they only sit and watch and never grab the floor or are referenced anywhere else).
   - **Every chair ever set on the meeting** — current chairs and chairs who have since been removed.
   - **Every presenter ever named on an agenda item** — current items, items whose presenter list has since been edited, and deleted items.
   - **Every queue entrant ever** — current waiting speakers and speakers whose entries have already been popped or removed.
2. Public members of any GitHub organisation the searcher publicly belongs to. The app uses only the `read:user` OAuth scope, so it sees only the orgs the searcher has chosen to make public on GitHub and only the public members within those orgs — concealed memberships are deliberately invisible to TCQ.
3. Global GitHub user-search results, fetched on the searcher's behalf using their OAuth token. Only consulted when tiers 1 and 2 produce fewer matches than the dropdown holds.

In the first 2 tiers, matching ignores case, whitespace, and diacritics, and runs against each user's GitHub login, display name, and `company` field — so a typist can enter "Samina Husein" and match the camel-case login "SaminaHusein", or type "Jose Perez" and match the stored name "José Pérez" (in either direction). Within each tier, prefix matches always rank above substring matches, which always rank above subsequence ("fuzzy") matches; within a single match class, login matches outweigh name matches, which outweigh company matches. The third tier is GitHub's own search, by login alone, with its results in GitHub's order. Each suggestion shows the user's avatar, login, display name, and company, if any, and marks those already in the meeting or in one of the searcher's organisations.

For an **ORCID**-authenticated searcher the same dropdown instead searches the ORCID directory: tier 1 is still the ORCID users already known to the current meeting, and beyond that it queries the global ORCID **registry** by name and affiliation, plus a direct **ORCID-iD** lookup when the typed query is itself a well-formed iD. ORCID users have no handle, so each suggestion shows the researcher's name and affiliation; the bare ORCID iD is surfaced only to disambiguate a duplicate (name, affiliation) pair (or when no name is available).

**Discord**, **Google**, and **Microsoft** offer no directory TCQ can search, so for their users the dropdown suggests only users of the same provider already known to the current meeting (tier 1 above).

For every provider but GitHub, the users already known to the meeting are matched by their name, affiliation, and account ID, and by their Discord username. Case, whitespace, and diacritics don't matter here either, but what was typed must be found together, not spread through a name.

In local development with mock auth, the dropdown is backed by a hardcoded seed list of TC39 public members (no network access), so the feature works offline.

**Interaction.** The dropdown is a _suggestion_ layer, not a constraint:

- Typing a name that matches no suggestion and pressing Enter (or comma, in the presenters input) still commits the typed text, so presenters who have no account can still be recorded. Saving an agenda item with a name still typed in the presenters input includes that presenter. The server binds the name to an account when it can find one (a GitHub login, for a GitHub user), and otherwise records it as typed. It only looks for accounts of the typist's own provider, since the same name at another provider may belong to somebody else.
- The dropdown stays hidden until the user has typed at least 1 character. Focusing an empty input (or one whose value is pre-filled, such as the dev user-switcher pre-populated with the current username) does not open the dropdown or start a search — the user must edit the input first.
- Once results arrive, no entry is highlighted by default. Pressing Enter commits the typed text. Pressing ArrowDown moves focus into the dropdown and highlights the first entry; subsequent ArrowDown / ArrowUp move through the list, and Enter commits the highlighted suggestion. ArrowUp past the first entry releases focus back to "nothing highlighted" so a follow-up Enter commits the typed text again.
- Pressing Esc while the dropdown is open closes only the dropdown, so the form or dialog around the input stays open until the next Esc. The dev user-switcher is the exception: a single Esc closes both the dropdown and the switcher.
- Suggestions are only committed on a primary-button click; right-click and middle-click pass through to default browser behaviour without selecting a user.
- The dropdown stays inside the window, opening above the input when there isn't room below it.

In the presenters input, each committed user is a chip showing their avatar and handle (or name, for providers without handles), with a button to remove it; pressing Backspace in the empty input removes the most recently added chip. Once an item has as many presenters as it may (see **Limits**), the input stops accepting text and says why until a chip is removed.

### Agenda Display

The Agenda tab shows the meeting's chairs at the top (see **Chair Management**), followed by a numbered list of agenda items. Each item shows its name on a line of its own. Beneath the name come its duration, if set, labelled as an "Estimate" for future items and as a "Duration" for past items (see the **Duration** field above), then a badge per presenter (each with avatar, display name, and organisation), and then, for an item with a saved queue, how many entries it has, as in "5 in queue" (see **Saved Queues**). The order is the same at every width, on phones included: the duration comes first so that the durations of successive items line up and can be compared at a glance. Items the current user presents are marked as theirs.

In its duration's place, the current item has the time since it started, measured against its estimate with the same text and bar as on the Queue tab (see **Queue → Timers**). In place of when the item is expected to end, it says how much of the estimate is left, rounded to the nearest minute: for example, "12:41 of 30m" is followed by "17m remaining". Once the item has run over its estimate by enough to round to at least 1 minute, it says by how much instead, as a warning: for example, "52:23 of 30m" is followed by "22m over". When the chair advances past the item, all of this gives way to the item's duration.

The current agenda item — the one actively being discussed — is labelled **Now** and highlighted, so that it stands out from the rest of the list. Items that have already been covered (those above the current item) are dimmed, except while being edited or dragged, so that they can be read. Before the meeting starts, no item is labelled, highlighted, or dimmed. Dimmed past items remain fully interactable: chairs can still edit them, delete them, or drag them to reorder. Past items that have a saved conclusion show it at the bottom of the item, below the duration and presenters.

Each item that has been discussed has a **Log →** link to its section of the Log, which opens the Log tab there (see **Log Display**). The link isn't dimmed with its row. An item has one only if the log records it finishing, and while it isn't the current item, so an item that chairs add above the current one, and that is never discussed, has none.

Whenever the Agenda tab becomes visible — switching to it from another tab, or landing on it via the URL fragment — the current agenda item is automatically scrolled into the centre of the viewport, so a participant returning to the agenda doesn't have to hunt for the actively-discussed row. While the meeting is paused, the line showing where is scrolled there instead (see **Sessions → Where the Meeting Paused**). The scroll is a no-op when there is neither (before the meeting starts, and after it has concluded). A URL fragment that names a session opens the tab at that session instead (see **Sessions List**).

### Saved Queues

An agenda item can have a queue saved with it. When the item becomes current, however that comes about, its saved queue becomes the queue: the same entries in the same order, each by its own author, with their +1s, to be called, edited, or deleted as usual. The saved copy is then gone, so the queue can't come back a second time.

Putting an item off until later saves what is left of its queue with its continuation (see **Meetings → Coming Back to an Item Later**). Chairs can also write or change an item's saved queue themselves, with **Add saved queue…** in its ⋯ menu, which reads **Edit saved queue…** once it has one. For the current item, that is disabled, saying that its queue is on the Queue tab. Sessions, which have no queue, don't offer it.

Either opens a dialog, with the same name, that has the saved queue as text, in the format that **Copy queue** writes and **Restore queue** reads, 1 entry per line (see **Queue → Copy and Restore Queue**), so a queue can be copied from one to another. An entry without an author is the chair's own. Empty lines, and lines of only whitespace, are ignored, so saving with nothing else in the field leaves the item without a saved queue. Unlike in a paste, any other line that isn't an entry is refused, as is one whose topic is too long (see **Limits**): the dialog says which line it is, and why, quoting it, and selects it. Too many entries, or too much text to send at once, is refused too.

However the entries are written, they are saved in the order that the queue would put them in: clarifying questions first, then replies, then new topics. Entries that stay the same keep their +1s, and any whose type, topic, or author changes loses them.

**Save**, or Ctrl/Cmd+Enter, saves it, and the dialog closes once the server has done so. As a queue can be long, only **Cancel** discards one that has been changed: clicking outside and Esc do nothing. If another chair saves a different queue for the item in the meantime, the dialog says that it has changed, and that saving replaces the new one. It closes if another chair deletes the item or advances to it, or if the user stops being a chair. Going to another tab and back, as with the browser's Back button, keeps what was typed.

### Sessions

A **session** is a named time block that visually groups a contiguous run of agenda items by capacity. Sessions are not themselves agenda items — advancement (next agenda item) skips over them, and the items a session "contains" are derived from its position in the list, not from any parent/child linkage.

- **Add** — Chairs add a session at the end of the agenda with **Add session** in the menu beside **Add item**, or below any row from the row's menu (see **Agenda Management**). A session takes a **name** and a **capacity** (positive integer number of minutes).
- **Edit** — Chairs can edit a session's name and capacity, in the same place as an item's. As with an item, saving changes only what the chair changed.
- **Delete** — Removing a session does **not** delete the agenda items that were visually contained within it; only the session header is removed. Once the meeting has started, a "Delete session" dialog asks first, as for an agenda item (see **Agenda Management**), and says that the session's items stay on the agenda.
- **Reorder** — Sessions can be dragged up and down to rearrange them. Unlike agenda items, a session has no drag handle — its entire header row is the drag target. For the keyboard and for screen readers, the session's name is the handle. Moving a session does not move the agenda items that were contained within it; containment is recomputed from the session's new position. Where agenda items have no drag handles, sessions can't be dragged either (see **Agenda Management**). **Move to…** in a session's ⋯ menu moves it on any device.
- **Display** — A session renders as a header row in the agenda list, distinct from the items. Durations in it are formatted as a localised, compact duration (e.g. `45m`, `2h`, `5h 15m`), computed from the items' exact durations (including the exact elapsed time of past items; future items without an estimate count as 0m) and rounded to the nearest minute only for display. The current item counts as its estimate until it has run for longer, and from then on as the time it has taken; one without an estimate counts as the time it has taken from the start. That is the duration the item is given when the chair advances past it, so the header shows what an overrun costs the session while it is happening, and doesn't jump when it ends. The header, and everything below that follows from the same total, catches up with the clock at least every 15 seconds. The header of a current or upcoming session also says how the session's run compares with its capacity:
  - **"[free time] free of [capacity]"** when the run fits — for example, "40m free of 1h 30m". The free time is what the items' durations leave of the capacity, not the time until the session ends, so it isn't called "remaining", as the time left of the current item's estimate is (see **Agenda Display**); OR
  - **"[excess] over [capacity]"**, as a warning, when the run exceeds the capacity — for example, "1h 15m over 2h".

  The header of a past session gives only the time its run took — for example, "1h 48m used" — as its capacity no longer matters (see **Past sessions**).

- **Capacity bar** — Under the name, a bar draws the session's run: a piece per item with a duration, end to end and in agenda order, with past items and the current item told apart from those to come.
  - When the run fits, the bar's full width is the capacity, so the empty part of the bar is the free time.
  - When the run exceeds the capacity, the bar's full width is the whole run. A mark, labelled with the capacity, shows where the capacity ends, and everything after it is marked as excess, which stands out without relying on colour. The length of that part is therefore how far over the session is. An item that the capacity ends partway through, even the current one, is marked as excess only from there on. A past session's mark has no label, as its capacity no longer matters (see **Past sessions**).
  - Once the current item has run over its estimate, its piece still stands for the estimate, and the time over it is marked in the same way as the excess just after, whether or not it is past the capacity, moving the pieces of later items along.

  Hovering a piece shows its item's name and duration, or, for the time over an estimate, how far over it is. Hovering the mark shows the capacity. Screen readers skip the bar, as the header's text gives what matters of it.

- **Containment** — The run of agenda items under a session starts at the item immediately after the session and ends at the next session header (or end of agenda). The items in a session's run are shown as belonging to it. Items that would push the running sum past capacity still belong to the run, but are grouped under an auto-inserted **overflow** subheader, described below. A run only counts as exceeding its capacity when the excess rounds to at least 1 minute; a run that ends less than 30 seconds past capacity is treated as fitting, so the agenda never reports a `0m` overflow.
- **Over capacity subheader** — When a session's run exceeds its capacity, an "over capacity" subheader, marked as a warning, is inserted automatically before the first overflowing item, dividing the run into a contained prefix and an overflow tail. The subheader cannot be dragged, and it disappears as soon as the run fits again (e.g. after a reorder or duration edit). As the current item runs over its estimate, the subheader moves up past items that no longer fit.
- **Overflowing durations** — Every item in a session's overflow tail has its duration marked as a warning, which screen readers announce as over the session's capacity. The current item is the exception, as it has its time measured against its estimate in place of a duration (see **Agenda Display**).
- **Past sessions** — Both in-list overflow indicators (the over capacity subheader and the marked durations) are shown only for **current** and **upcoming** sessions. Once a session is in the past — the meeting has advanced beyond every item in its run, or the meeting has concluded — they are hidden to reduce clutter, since a past session's capacity no longer matters, and its header gives only the time its run took (see **Display**). A session is _current_ when the current agenda item sits within its run and _upcoming_ when the current item precedes its run (or the meeting hasn't started). While the meeting is paused, the session that has ended is past, unless a chair adds an item to its end. Every session's header and capacity bar still render.

#### Where the Meeting Paused

While the meeting is paused (see **Meetings → Pausing Between Sessions**), a line across the agenda, reading "Paused since 12:00 PM", shows everyone where it stopped: the rows above it are behind the meeting, and the ones below are to come. It says the day too if the pause began on an earlier one. The line stays below the last finished item as chairs add, move, and delete rows, above any form that is open there for adding one, and goes when the meeting resumes.

### Sessions List

In a window at least 1024px wide, a list of the agenda's sessions sits beside the agenda, as its table of contents, and stays in view as the agenda scrolls. It is there for everyone once the agenda has at least 2 sessions, except in presentation mode (see **Presentation Mode**). It lists only the sessions, in order, each as a link with its name as plain text and the numbers of the items in its run, such as "16–20". A long name is cut short, with the full name on hover. The session that the current item is in also says **Now**, with that item's number.

The list marks the session being read, taking a session to be its header and the items in its run, by the same rule as the Log's contents list, and scrolls by itself as that does when it is too long for the window (see **Log → Contents List**). Items above the first session are in none, so nothing is marked while they fill the screen.

The links' URL fragments are `#agenda/` followed by the session's ID. Opening such a link scrolls to the session, rather than to the current item, and moves keyboard focus there. It does so in a window of any width. If a form was left open on the tab, the tab opens at the form instead.

### Agenda Prologue and Epilogue

Chairs can attach 2 optional, free-form, sanitised-markdown sections to the agenda:

- **Prologue** — rendered above the agenda list (between the chairs section and the first agenda item).
- **Epilogue** — rendered below the agenda list.

Both fields accept the block-markdown subset described under **Markdown & Links**.

#### Display

A populated section is rendered for every participant. While a section is unset, chairs see an **Add an agenda prologue** or **Add an agenda epilogue** button in its slot, and participants see nothing there.

#### Editing (Chair Only)

A populated section has a ⋯ menu for chairs, offering **Edit** and **Delete…**. **Edit**, or the button in an unset section's slot, opens the editor in that slot, or on phones in a dialog (see **Dialogs → Writing on Phones**): a focused multi-line text field holding the current value, and Save / Cancel buttons. Pressing Ctrl/Cmd+Enter in the field is equivalent to clicking Save.

A confirmation dialog gates 2 destructive or overwriting actions:

- **Deleting a populated section** — choosing **Delete…** in the section's ⋯ menu opens a "Delete prologue" or "Delete epilogue" dialog. The section is only cleared once the chair confirms.
- **Knowingly overwriting another chair's changes** — when the conflict warning (described below) is active, clicking Save opens an "Overwrite prologue" or "Overwrite epilogue" dialog before the chair's draft is committed. Without an active conflict, Save submits directly.

Saving an empty field still clears the section directly (no confirmation), since the chair is acting on their own draft rather than on another chair's saved content. The 2 flows differ in scope: **Delete…** acts on the saved content; emptying the editor acts on the chair's own working draft.

#### Concurrent Edits

If another chair updates the same section while the editor is open, a sticky warning toast appears (see **Toasts**) reading "Another chair has changed the [prologue/epilogue] since you started. Saving replaces their version with yours." Unlike transient toasts, this one does **not** auto-dismiss — chairs can finish their thought and read the warning afterwards. It clears when the chair dismisses it, cancels the edit, or saves. On phones, where the editor is a dialog, the warning is in the dialog, above its buttons, until the chair cancels or saves. Clicking Save while the warning is active opens the overwrite confirmation dialog described above.

## Queue

The queue is the core of the application. It determines who speaks next.

### Queue Entry Types

There are 3 types of queue entry, listed here from highest to lowest priority:

1. **Clarifying Question** — questions for clarification
2. **Reply** — a response to the current topic being discussed; only available when there is a current topic
3. **New Topic** — a new line of discussion

Each type has its own colour and icon. Problems with the meeting itself are raised apart from the queue (see **Points of Order**).

When a participant enters the queue, their entry is automatically inserted at the correct position based on type priority. Within the same type, entries are ordered FIFO (first in, first out). Duplicate entries by the same user are allowed.

### When No Agenda Item Is Current

Every type of queue entry presupposes an agenda item under discussion, so none can be added while no agenda item is current — before the meeting has started, while it is paused, and after it has concluded. The queue is empty in those states, as advancing the agenda clears it.

Unlike the queue open / close rule below, this restriction has **no chair exemption** — the reason is that there is nothing to discuss, not that permission is being withheld. It applies to chairs and participants alike. Its message takes precedence over the closed-queue message when both would apply.

The chair-only **Restore queue** feature is likewise unavailable in these states — the chair dock has no Queue menu while no item is current (see **Chair Dock**), and the server rejects restore adds. A queue can only be restored while there is an agenda item for its entries to be about.

In these states every button but **Point of Order** in the row of entry type buttons gives way to a line reading "Until the meeting starts, you can only raise a Point of Order." before the meeting starts, "Until the meeting resumes, you can only raise a Point of Order." while it is paused, or "You can still raise a Point of Order. Only the chairs will see it." once it has concluded (see **Entering the Queue** and **Points of Order → After the Meeting Concludes**), and the entry types' keyboard shortcuts are disabled. The server also refuses a new poll request (see **Polls → Poll Requests**).

### Queue Open / Close

The queue can be open or closed. When the queue is closed, non-chair participants can neither join it nor request a poll. Every button but **Point of Order** in the row of entry type buttons gives way to a notice reading "The queue is closed. You can still raise a Point of Order." (see **Entering the Queue**), and the entry types' keyboard shortcuts are disabled. Chairs are not affected: they keep every button, and can still add any entry type when the queue is closed (e.g. via Restore queue or on behalf of others).

The queue is closed by default when a meeting is created; before the meeting starts this is belt-and-braces, since the stricter rule above already keeps everyone out of it. When a chair advances to a new agenda item, the queue is automatically reopened, even if a chair had manually closed it during the previous item. While an item is current, chairs can manually close and reopen the queue via **Close queue** / **Open queue** in the chair dock's Queue menu, whose button says whether the queue is open or closed.

### Entering the Queue

A row of entry type buttons runs along the bottom of the page, below whichever tab is open (see **Navigation**), so it stays in reach however far down the queue the participant has scrolled: **New Topic**, **Reply**, and **Clarifying Question**, then the **Saved** button (see **Saved Topics**) and, for non-chairs, **Request poll** (see **Polls → Poll Requests**). **Point of Order**, which is rarely needed and adds nothing to the queue (see **Points of Order**), is set apart at the end of the row and drawn in red, at the size of the others. Reply is always shown while the queue can be joined: while there is a current topic, hovering it names the topic being replied to ("Reply to: …"); while there is none, it is disabled, and its reason also says what to add instead: "You can reply once a New Topic has been called. For now, add a New Topic or ask a Clarifying Question." The 2 types at its end are called whatever their buttons currently read. Every entry type button is disabled once the queue, or the participant's share of it, is full (see **Limits**), and that is then Reply's reason too, as the types it would suggest can't be added either. Disabled buttons give their reasons as described under **Accessibility**. Each entry type button has a keyboard shortcut, as **Point of Order** has (see **Keyboard Shortcuts**).

While the participant can't join the queue (see **When No Agenda Item Is Current** and **Queue Open / Close**), every button in the row but **Point of Order**, **Saved** and **Request poll** included, gives way to a line saying what they can do, so that it is where the participant looks for the buttons, and reaches keyboard and touch users as well as those with a pointer to hover. When a chair has closed the queue, it also says why: "The queue is closed. You can still raise a Point of Order." Saved topics can still be edited in Preferences (see **Preferences**).

The row stays on one line. As the window narrows, its buttons shorten one at a time, and only as far as they must to fit: **Request poll** becomes an icon alone, then **Saved** does, "Clarifying Question" becomes "Question", "New Topic" becomes "Topic", the keycaps (see **Keyboard Shortcuts**) go, and, last, **Point of Order** becomes an icon alone. They lengthen again as the window widens. The line that takes the buttons' place stays on one line for as long as shortening **Point of Order** beside it makes room. On phones, every button is in its shortest form from the start, and **Reply** becomes an icon too on a screen too narrow for its label. However short its label, a button keeps its full name for screen readers, and the icon-only ones show it on hover.

Clicking one of the entry type buttons immediately adds the participant to the queue in a "composing" state, and opens the Queue tab if another tab was open. The entry appears in the queue for all connected users in real time: for the author, an inline editor opens pre-filled with the default topic for that entry type (for example, "New Topic" or "Clarifying Question"), with the text selected so they can type to replace it or submit it as-is; for everyone else, the entry's topic area shows a typing indicator, signalling that the author is still composing. The editor's field wraps and grows to show the whole topic, so the author can read it through before anyone else does. The editor opens only in the window that the entry was added in. If the author has the meeting open in others, on the same device or another, those show the typing indicator too.

Because the button and the server-side add happen over the network, the current topic may change in the gap between a participant clicking Reply and the server processing the add. The reply is rejected in either of 2 cases. If a chair has advanced to a different topic (one that is still current), the participant sees "Couldn’t add your Reply, as the topic just changed. Try again." If there is no current topic at all when the server processes the reply (for example, the agenda item has just been advanced and the topic has been cleared), the participant sees "You can’t reply until a topic starts." In both cases the inline edit form does not open and no typing-indicator entry is created.

If the participant clicks Save, or presses Enter in the field, with a non-empty input, that text becomes the entry's topic and the typing indicator is replaced with the topic text on every viewer's screen. A topic is a single line of text, so any line breaks pasted into it become spaces. If they leave the composing state via Escape, Cancel, or Save with an empty input, the entry is removed from the queue, unless a topic they had already pressed Save on has reached the server, in which case the entry keeps it. Cancelling an edit on an already-saved entry (opened via **Edit** in the entry's actions menu) is a separate flow that leaves the entry unchanged. While an entry is in the composing state, its actions menu doesn't offer chairs **Edit** or a change of type. They can still delete it, and move it, which changes its type if they move it into another group (see **Queue → Queue Reordering**).

On phones, the editor opens in a dialog instead, both for new entries and for edits to saved ones (see **Dialogs → Writing on Phones**). The dialog is titled with the entry's type, and its field grows for as long as it fits on the screen, then scrolls. While the entry is new, it says "You’re already in the queue", so the author knows that they needn't hurry to save their place; while a saved one is edited, it says "Editing your entry", or, to a chair, whose entry it is. Behind it, the entry appears in the queue as it does to everyone else, and is scrolled into view. For a moment after the dialog opens, until something is typed, taps outside it or on its buttons do nothing, so that a double tap on an entry type button neither removes the entry nor saves it with its default topic.

If the author loses their connection before they save, the entry keeps its place. For as long as they have no connection to the meeting, from this window or any other, the typing indicator on everyone else's screen is followed by the word "Disconnected", wherever it is shown, so that nobody waits for a topic that can't arrive yet. The author's editor stays open, and they can carry on typing in it, and save once the connection is back, as with any other form (see **Real-Time Updates**). If they cancel instead, the editor closes at once, and the entry leaves the queue once the connection is back.

Refreshing the page while composing opens the editor again in the same window, but with the default topic, as at first. An author who has closed that window can open the editor in any other by choosing **Edit** from the entry's actions menu, and it works in the same way there, so cancelling it removes the entry. The entry of an author who has left for good stays in the queue, marked as above, until a chair deletes it or moves on to the next agenda item.

#### Being Called While Typing

A chair may call an entry while its topic is still being typed. The editor then moves from the queue to the card at the top of the Queue tab (see **Current Speaker**), keeping its text, selection, and keyboard focus, so that whoever is typing can carry on mid-word. On phones, the editor stays where it is, in its dialog. If it is the speaker who is typing, a line below the editor tells them what has happened: "You’ve been called. Finish your Clarifying Question here, or just start speaking." It names the type of their entry. What they can do, and what everyone else sees, depends on whether the entry has been saved before:

- **A new entry** — Everyone else goes on seeing the typing indicator, in the card and in the Log tab, until the author saves. Only a chair can end a turn, so Escape, Cancel, and Save with an empty input leave the author the floor, with the default topic for the entry's type. Losing their connection, or refreshing the page, is no different from when the entry was in the queue: the typing indicator says that they are disconnected, and they can finish the topic once they are back, in that window, or in any other by choosing **Edit** beside the typing indicator in the card.
- **An edit to a saved entry**, by its author or a chair — Everyone else goes on seeing the saved topic, with no sign that it is being edited, until the edit is saved. Cancelling it leaves the topic as it was.

A topic saved from the card takes its place everywhere, as if it had been saved before the entry was called: in the card, as the current topic if it raised one, and in the log. An entry's type can't be changed once it has been called.

The editor closes when the turn ends. Undoing **Next speaker** takes an editor in the card back to the queue, or reopens one that closed as its turn was cut short, with its text either way (see **Undoing Next Speaker**).

### EOM Entries

Participants often want something on the record without speaking, such as a "+1" or a brief statement of support. By convention they end such a topic with **EOM** ("end of message"), and the chair reads the topic out and moves on. An entry of any type whose topic is marked this way is an **EOM entry**.

A topic is marked by 1 or more EOM markers at its start or end:

- **At the end:** the word `EOM` in any letter case, on its own (`+1 EOM`, `+1 EOM.`), in brackets (`(EOM)`, `[EOM]`, `〖EOM〗`, `【EOM】`), as a tag (`<EOM>`, `</EOM>`, `<EOM />`), or after a slash or hyphen (`/EOM`, `-EOM`). No space is needed before it (`+1<eom>`).
- **At the start:** `EOM` in brackets or as a tag (`<eom> +1`), so a topic wrapped in `<eom> … </eom>` is marked.
- **The `<end>` tag:** `<end>` or `</end>` at either end, so a topic wrapped in `<end> … </end>` is marked. The word "end" on its own is ordinary text.
- **"End of message" in brackets:** the phrase in any letter case, with spaces or hyphens between its words, in any of the brackets above, at either end (`+1 (end of message)`). Unbracketed, the phrase is ordinary text.

`EOM` must be a whole word, so "geom" is not a marker. A marker in the middle of a topic does not count (for example "…if we run out of time, consider this <EOM>"), and a topic made up only of markers is not an EOM entry.

When an entry is added or its topic is edited, the server strips the markers from the topic and records the entry as EOM. This applies however the entry arrives: typed into the inline editor, posted from a saved topic, or restored by a chair. Every edit to an entry's topic decides afresh whether it is EOM. Changing only an entry's type, from its actions menu or by reordering, leaves it as it was.

Wherever an EOM entry's topic appears — in the queue, as the current speaker's on any tab, as the current topic, and in the Log tab — an **EOM** label is shown just before the topic text in place of the stripped marker, with a tooltip spelling it out ("End of message"). When an EOM entry is edited, the inline editor shows its topic followed by " (EOM)" as ordinary text, so deleting that text and saving makes it an ordinary entry again.

Once an EOM entry is called, it is shown as a message rather than as somebody speaking, so that nobody waits for its author to talk. The card at the top of the Queue tab (see **Current Speaker**) is headed "Message from" in place of "Speaking", or "Your message" on the author's own screen, and has no timer. The entry holds the floor until a chair moves on, like any other, and the Log records for how long. If the marker is edited away in the meantime (see **Being Called While Typing**), it becomes an ordinary turn, with its timer running from when it was called.

Wherever an EOM entry is written out as text — **Copy queue**, an agenda item's remaining-queue snapshot in the Log, the editor of an item's saved queue, and the Log's Markdown export — its topic ends with " (EOM)". Restore queue and that editor recognise the marker, so a copied EOM entry is restored as an EOM entry.

### +1s on EOM Entries

An EOM entry's topic often says exactly what others would. Rather than queue the same thing again, anyone but the entry's author can **+1** it, putting their agreement on the record alongside the author's. Entries that aren't EOM can't be +1'd, since that would presume what their author is going to say.

On an EOM entry in the queue, the line with the author's name continues with a 👍 button and the avatars of everyone who has +1'd the entry. Pressing the button gives the viewer's +1; pressing it again withdraws it. The button reads "👍 +1" while nobody has +1'd the entry and a plain 👍 once someone has, and is highlighted once the viewer has given theirs. The author sees the avatars but no button.

The avatars appear in the order the +1s were given, except that the viewer's own comes first, marked as their own queue entries are. At most 4 are shown; the rest are summarised as "and N more". An avatar has no name beside it, so hovering one shows the person's name followed by their identifier in parentheses (see **Disambiguation Tooltip**), and pressing the avatars, or "and N more", lists everyone who has +1'd the entry (see **Lists of Participants**).

Any change to an entry's topic text clears its +1s, since they agreed with the old wording, as does an edit that makes it an ordinary entry. Saving the topic unchanged keeps them, as do changing the entry's type and reordering. Copy queue doesn't record +1s, so a restored entry starts with none.

When the chair advances to a +1'd entry, its +1s go with it. The current speaker, and the current topic while others respond to it, show them after the author's name, so the chair can read them out; from then on they can no longer be given or withdrawn. The Log tab records them the same way, and the Markdown export lists them after the speaker's name as " (+1: …)", naming each person as it names speakers.

### Saved Topics

Among the entry-type buttons sits the **Saved** button (named "Saved topics" for screen readers), which opens a dropdown, kept inside the window, of the user's saved queue topics followed by an **Edit saved topics…** entry. Each topic has the icon of its type before it, the one on the button that adds an entry of that type, and is shown in full on hover when it is too long to fit; a saved topic with an EOM marker shows the **EOM** label in place of the marker (see **EOM Entries**). Clicking a saved topic immediately adds an entry to the queue with the chosen text as its topic, with the saved topic's type (New Topic, Reply, or Clarifying Question), skipping the composing state entirely — the entry appears as a finished entry on every viewer's screen the moment the server processes it, with no typing indicator and no inline editor on the author's side. With nothing to edit, the author stays on whichever tab they chose it from. A saved topic can instead be set to raise a point of order, with its text as the reason, already written (see **Points of Order**).

Each saved topic only makes sense while an entry of its type can be added, so the dropdown disables a **Reply** entry while no topic is active, for the same reason as the **Reply** button, and a **Point of Order** entry while the user has one up. While the user can't join the queue, the **Saved** button is left out of the row, and an open dropdown closes with it (see **Entering the Queue**). In the rare case that an entry of its type can no longer be added between opening the dropdown and clicking it (for example, the chair advances past the active topic), the choice is refused: an error is shown and nothing is added to the queue.

Each user has their own list of saved topics, persisted to the browser's local storage keyed by their account (provider and identifier), so accounts sharing a browser do not see each other's lists. A change made in 1 tab appears in that browser's other tabs at once. A user with no stored list (the first time they open the dropdown) is automatically seeded with a single default entry: "👍 I support this. (EOM)", which posts as an EOM entry. A user who has explicitly emptied their list is not re-seeded; the dropdown says "You have no saved topics." above the **Edit saved topics…** entry.

The editing interface is a section of the Preferences modal titled **Saved topics**. It lists each saved topic as a row with a drag handle, its text, a list to choose its type from, and a delete button. The list names the types of queue entry, and Point of Order. New saved topics start as a **New Topic**. Edits to the text commit on blur or Enter; pressing Escape inside an input reverts that row without closing the modal. Entries can be reordered by dragging, or with the keyboard, as agenda items can (see **Agenda Management**). The **Add saved topic** button below the list inserts a new empty row and focuses its input; if the user leaves the row without typing anything, it is removed. There is a hard cap of 5 saved topics per user — the **Add saved topic** button is disabled once the cap is reached, saying why. Empty edits do not persist; a row whose text is cleared and then blurred reverts to its previous value.

### Queue Display

The queue is shown in groups, so each type is named once rather than on every entry. Each run of consecutive entries of the same type sits under a header giving the type's plural name and the number of entries in the run (for example, "Replies · 1" or "New Topics · 5"). Since the queue is kept in priority order, there is a group for each type present, in priority order; if the order is ever broken, each run gets its own header, so a second header for a type shows where. Position numbers run on across the groups. The Speaker queue heading shows how many entries the queue holds ("6 entries"). The headers are hidden from screen readers, which instead hear each entry's type read out before its topic.

Each queue entry shows:

- Position number
- An **EOM** label, for EOM entries (see **EOM Entries**)
- Topic description
- Speaker name, organisation, and avatar
- For EOM entries, a 👍 button and the avatars of those who have +1'd the entry (see **+1s on EOM Entries**)
- An actions button (⋯), when the viewer can act on the entry

The user's own queue entries are marked as theirs. Chairs see a drag handle on each entry for reordering, and participants on their own entries, wherever the agenda has them (see **Agenda Management**). The actions button opens a menu of **Edit** (see **Queue Editing**), the ways to move the entry (see **Queue Reordering**), the types it can be changed to (chairs only, see **Changing an Entry's Type**), and **Delete…** (see **Deleting an Entry**). Chairs can act on all entries, participants on their own entries only.

### Chair Dock

Chairs see every chair action in a dock along the bottom of the page, below the entry type buttons, on every tab (see **Navigation**). Each tab scrolls above it, so the dock stays in reach however long the queue grows, and it never covers any of the tab's content. A chair can therefore run the meeting from any tab: each action takes effect without leaving it, except **Restore queue…**, which opens the Queue tab, where its paste box is. Its controls are ordered by how often a chair uses them:

- **Next speaker** (see **Queue Advancement**) is the most prominent control in the dock. Beside it is a preview: the name of the person at the head of the queue, or, when nobody is queued and the speaker was called from the queue, "Back to" and the names of the current item's presenters. Otherwise, with nobody queued, it reads "The queue is empty". The button is then disabled while the presenters have the floor, but while someone called from the queue is speaking with no presenters to hand the floor back to, because the item has none, it still ends their turn. Screen readers announce the preview as the button's description.
- The agenda step: **Next agenda item**, or **Conclude session** or **Conclude meeting** on the last item of a session or of the agenda (see **Meetings → Advancing the Agenda**).
- **Create poll**, while no poll is running (see **Polls**).
- A **Queue** menu holding **Close queue** / **Open queue**, **Copy queue**, and **Restore queue…** (see **Queue Open / Close** and **Copy and Restore Queue**). Its button reads "Queue: open" or "Queue: closed", and is highlighted while it reads "Queue: closed". While the queue is empty, Copy queue is disabled, saying why.

While no agenda item is current, the dock holds only what can be used. Before the meeting starts, once the agenda has an item, **Start meeting** stands where **Next speaker** will be, so that a chair's first press is in the same place as the many that follow. Its preview is the number and name of the item the meeting will start on, and pressing it opens a dialog to confirm the start (see **Meetings → Starting the Meeting**). While the meeting is paused, **Resume meeting** stands there likewise (see **Meetings → Pausing Between Sessions**). Before the agenda has an item, and once the meeting has concluded, there is no dock.

The dock stays on one line too. In a window too narrow for all of its controls, **Create poll** and the **Queue** menu's items fold into a single ⋯ menu, **Chair actions**, while **Next speaker**, with its preview, and the agenda step remain buttons of their own.

On phones, the dock holds only 2 buttons: **Next speaker**, with its preview inside it, and the **Chair actions** menu, holding the agenda step and **Create poll**, when they apply, followed by the **Queue** menu's items. Before the meeting starts, and while it is paused, there is no menu: **Start meeting** or **Resume meeting**, with its preview inside it, has the row to itself. At any width, while the queue is closed, the **Chair actions** button reads "Closed", and its name for screen readers says the queue is closed.

### Queue Advancement

- **Next speaker** (chair action) — the first person in the queue becomes the current speaker; their entry is removed from the queue.
- If the queue is empty when advancement occurs, the current speaker is cleared, and the floor returns to the current agenda item's presenters. The presenters have the floor whenever nobody called from the queue is speaking, including during the turn the agenda item began with, so while nobody is queued, **Next speaker** is available only during the turn of someone called from the queue. Otherwise it is disabled, and says that the queue is empty.
- If a chair's view of the current speaker or current agenda item is out of date when the **Next speaker** or **Next agenda item** action reaches the server (for example, another chair has just advanced), the action is rejected to prevent conflicts.
- The **Next speaker** action is debounced to ignore rapid repeated activations. After another user changes the current speaker (for example, another chair advances), it enters a brief cooldown during which it is disabled, preventing accidental double-advancement. Pressing it then says that the queue just changed, as does pressing anything else held by the cooldowns described below. Pressing it while it is disabled because of the user's own press, during the debounce, says nothing.
- When the pending poll requests shown above the queue change by another user's hand while the Queue tab is open, every interactive element on the tab, and those along the bottom of the page (the entry type buttons and the chair dock with its Queue menu), is disabled for the same brief cooldown, and says that the poll requests just changed (see **Polls → Poll Requests**).
- **Next speaker** and the button that opens the agenda step's confirmation dialog (**Next agenda item**, **Conclude session**, or **Conclude meeting**; see **Meetings → Advancing the Agenda**) also enter the same cooldown whenever a different entry comes to the head of the queue, however it gets there: an entry of a higher-priority type is added ahead of it, the queue is reordered, an entry's type is changed, the entry at the head is deleted, or any chair, this one included, calls the entry at the head while others wait behind it. Without the cooldown, a press already on its way when the head changes would call someone the chair hadn't seen was next, or set about ending the item before the chair had seen who had come to the front. An entry added to an empty queue is not a change of head.
- **Next speaker** also enters the cooldown when the queue's only entry is deleted (for example, its owner removes it just as the chair is about to advance), and when someone joins an empty queue while someone called from the queue is speaking:
  - While someone called from the queue is speaking, either change switches the press between calling the entry at the head and handing the floor back to the presenters, so a press already on its way would do the opposite of what the chair meant. A chair handing the floor back just as someone joins the queue would call that person instead.
  - While the presenters have the floor, deleting the queue's only entry leaves **Next speaker** with nothing to do, but the cooldown still holds it if someone joins straight afterwards, so that a press meant for the withdrawn entry doesn't call the newcomer.
- The **Move** button of the queue's **Move to…** dialog (see **Queue Reordering**) enters the same cooldown whenever the current speaker changes, whoever advanced the queue or undid an advance. The entries are renumbered at that moment, and the position chosen may have gone, so a press already on its way could move the entry somewhere the user didn't mean. The rest of the dialog stays available.

#### Undoing Next Speaker

A stray press of **Next speaker** ends someone's turn, so a chair can undo it. After each one, the window it was made in shows a toast reading "The queue advanced to _name_." or, when the queue was empty, "_name_’s turn ended.", with an **Undo** button. There is no toast when the press changed nothing, or in any other window, such as another chair's. An advancement before a press that changed nothing can still be undone. The toast shows how much of its 8 seconds is left, as a bar along its bottom edge, and waits while the pointer or keyboard focus is on it. It goes early once the speaker or agenda item changes, so it only ever offers to undo what is on screen.

Pressing `u` does the same as **Undo**, for any chair, on any tab, and in any window. It works after the toast has gone, until the next advancement, whether by **Next speaker** or **Next agenda item**. In presentation mode, so that a stray key can't change the meeting, it works only while the toast is up. Only the last advancement can be undone, and only once. Pressed so soon after **Next speaker** that its change has yet to arrive, `u` takes effect once it has.

Undoing isn't a step back in time, but a step forward that puts the floor and the queue back as they were before the advancement:

- The speaker who was cut short has the floor again, with their topic, and their timer reads as if it had never stopped. If nobody was speaking, the floor is empty again.
- The entry that was called returns to the front of its type's group in the queue, with its topic, including any change saved since it was called, its author, and, for an EOM entry, its +1s, which people can still give and withdraw. An entry of a higher-priority type added in the meantime stays ahead of it.
- Either of them whose topic was still being typed goes back to that too, with the same text in the same editor (see **Entering the Queue → Being Called While Typing**). Focus goes back with it, unless its author has moved on to another control by then, such as the editor of another entry.

The log keeps its record of what happened (see **Log → Event Types**): the turn that was cut short, with how long it lasted, then the undo, then a new turn for the speaker who has the floor again. That turn is timed from the undo, so nobody's speaking time is counted twice.

Whatever else has happened since, such as new queue entries and finished polls, is kept. A returned Clarifying Question isn't newly raised, so nobody is notified about it a second time (see **Notifications**).

When there is nothing to undo, or the undo is refused, an error toast says why: "There’s nothing to undo."; "Couldn’t undo Next speaker, as the speaker has changed since.", when another chair's action arrived first; the limit that the returning entry would break (see **Limits**); or that the user is disconnected (see **Real-Time Updates**). A server restart also leaves nothing to undo.

### Queue Reordering

Chairs can move any queue entry. Participants can move their own entries downward freely (deferring their position) and upward only across other entries they themselves own — that is, they may reorder among their own contiguous block but never jump ahead of someone else's entry. An entry is moved by dragging its handle, with a mouse, trackpad, or keyboard, or from its actions menu, which works on any device, by touch included.

The cursor over each drag handle shows which directions that entry can move: up, down, or both. The handle, and the menu's ways to move the entry, are omitted entirely when no move is possible (for example, a chair viewing a single-entry queue, or a participant whose only entry sits at the bottom under someone else's).

An entry's actions menu offers:

- **Move to…** — A dialog like the agenda's (see **Agenda Management**). Its **Position** list offers every place where the user could drop the entry by dragging it, with the entry's current position preselected: "At the top of [type]" for each group, such as "At the top of New Topics", and "After [position], “[topic]”" for each entry, as several can have the same topic. The positions are listed under the names of their groups. When the one chosen would change the entry's type, the dialog says so (for example, "Becomes a Reply in this position"). **Move** moves the entry there. The dialog closes if the entry leaves the queue or can no longer be moved. If the position chosen goes, as when the entry before it is called, the nearest position before it that remains is chosen instead, or the first if none does.
- **To the top of [type]** and **To the bottom of [type]** — Move the entry straight to either end of its own group, such as "To the top of New Topics", keeping its type. One that isn't available is disabled, saying why: the entry is already there, or the user is a participant and the move would pass someone else's entry.

A dropped entry joins the group it is dropped into and takes that group's type, so the queue stays in priority order. Which side of a group header the entry is dropped on decides which group that is, even where both sides give the same order. For example, in a queue of a Reply followed by 2 New Topics, the second New Topic dragged up to just above the New Topics header becomes a Reply, queued after the existing Reply; dragged to just below that header, it stays a New Topic, queued before the other New Topic.

A participant's move may lower their entry's type, but raises it only to the type of one of their own entries that it moves above. For example, a participant whose Reply is directly followed by their own New Topic may move the New Topic above the Reply, making it a Reply. Moving an entry across a header without taking it above any other entry never raises its type, since that would let participants promote their own entries past everyone else's.

While an entry is dragged, the queue previews the drop. The other entries and the group headers move to where they will be once it's dropped, and a header whose group the drop would leave empty fades out. The headers' counts change only once the entry is dropped. When the drop would change the dragged entry's type, the entry shows the type it would take (for example, "Becomes New Topic"). When the entry is dropped, it settles into its place from where it was let go, and nothing else moves, since the queue is already shown as it will be. An entry can also be moved with the keyboard: with its drag handle focused, Space picks it up, the arrow keys move it a place at a time, stopping on both sides of each group header, and Space drops it (Escape cancels). Screen readers hear the entry's position and topic as it is picked up, the position it would move to and any type it would take as it moves (including when it would keep its position but join the group across a header), and the outcome when it is dropped or the move is cancelled.

### Changing an Entry's Type

Chairs can change any queue entry to any type from its actions menu, which lists every type under **Change type**, highest priority first, with the current type marked and unavailable. The entry then moves as little as it must to keep the queue in priority order: given a higher-priority type, it moves up to the end of that type's group, and given a lower-priority type, it moves down to the start of that type's group, staying ahead of the entries it was already ahead of. For example, in a queue of a Clarifying Question, a Reply, and 2 New Topics, making the second New Topic a Clarifying Question moves it up to just after the existing one, ahead of the Reply; making the Clarifying Question a New Topic moves it down past the Reply to just before the New Topics. An entry whose new type already fits where it is stays put and moves under its new type's header. Participants cannot choose a type from the menu, but moving one of their own entries can change its type (see **Queue Reordering**).

### Queue Editing

Chairs can edit any queue entry's topic by choosing **Edit** from its actions menu. Participants can edit their own entries. The editor opens inline, or, on phones, in a dialog (see **Entering the Queue**). The drag handle remains active while an entry is in edit mode (subject to the same per-entry move rules described under "Queue Reordering"), so a reorder mid-edit preserves the in-progress changes.

### Deleting an Entry

Chairs can delete any queue entry, and participants their own, by choosing **Delete…** from its actions menu. As a deleted entry can't be brought back, a "Delete queue entry" dialog asks first, naming the entry's author and its topic (for example, "Delete Alice’s entry, “Memory overhead”?"), or calling it "your entry" if the user wrote it. For an entry that is still in the composing state, it says that its author is still writing it, in place of the topic. The entry is deleted only once the user confirms. The dialog closes if the entry leaves the queue in the meantime, as when it is called or someone else deletes it, or if the user is no longer allowed to delete it.

Leaving the composing state without saving removes the entry without asking, since the author is discarding their own draft (see **Entering the Queue**).

### Copy and Restore Queue (Chair Only)

Chairs can copy the entire queue to the clipboard with **Copy queue** (see **Copying to the Clipboard**), in a human-readable text format, each entry on its own line:

```
New Topic: My discussion point (alice)
Clarifying Question: How does this work? (bob)
```

An EOM entry's topic ends with "(EOM)", as in `New Topic: +1 for Stage 1 (EOM) (carol)` (see **EOM Entries**).

Chairs can also restore a queue by pasting entries in this format into the box that **Restore queue…** opens above the queue, focused and ready for the paste, and choosing **Restore queue** (or **Cancel** to close the box). **Restore queue** is disabled until something is pasted, and while the entries are being added, saying which. When a line includes a trailing `(reference)`, the entry is added on behalf of that user, preserving the original author. The reference is whatever Copy emitted: a GitHub handle for GitHub users, or a provider-qualified `provider:accountId` (e.g. `google:1234…`) for users of any other provider, even one with usernames of its own (Discord), as the same username on GitHub may be somebody else's. It is resolved against everyone the meeting has on record (its chairs, participants, and agenda presenters among them) and the server's known-users cache, then by asking the provider, where it can look accounts up. A reference that none of these resolves creates a placeholder user. A trailing `(EOM)` or `(end of message)` is an EOM marker, not a reference, so `New Topic: +1 (EOM)` restores as the chair's own EOM entry. Non-chairs cannot add entries on behalf of other users.

A restore is sent to the server as a single action, which is accepted or refused as a whole, and all participants see the restored entries appear at once. If the pasted queue has more entries than the queue has room for (see **Limits**), only the first entries that fit are restored, and a toast says how many were left out. A paste too large to send at once is refused with a toast asking the chair to restore it in smaller parts. The paste stays open until the server accepts the restore, so a refused restore can be corrected and retried.

Copying and restoring the queue are only offered while an agenda item is current, as the dock has no Queue menu before the meeting starts, while it is paused, or after it has concluded (see **Chair Dock**), when restore adds are rejected too (see **When No Agenda Item Is Current**). A line that isn't an entry is skipped.

The queue that an item left behind can be copied and restored from the Log, without a paste (see **Log → Log Display**), and one saved with an item is restored by itself when the meeting reaches that item (see **Agenda → Saved Queues**).

### Current Agenda Item

The top of the Queue tab is a card showing what is happening now. It opens with the current agenda item: its number (as the Agenda tab numbers it), its name, and its presenters, above a bar that measures how long the item has run against its estimate (see **Timers**). Before the meeting starts, while it is paused, and after it concludes, the card instead says where the meeting stands, and what the viewer can do about it (see **Meetings → Meeting Flow**).

In a wide window, the agenda can be open beside the queue, and the current item is then shown there rather than on the card (see **The Agenda Beside the Queue**).

On phones, the card leaves out the item's presenters and its expected end (see **Timers**), so that the queue starts higher up. Once the card has scrolled out of view, a strip at the top of the Queue tab stands in for it, showing the current speaker (without their organisation) with their topic and timer, marked as the card is during the viewer's own turn, and the current item with the time it has used against its estimate. While no agenda item is current, it says where the meeting stands, as the card does. The strip only repeats the card, so screen readers skip it and it has nothing to focus, and it never covers an entry scrolled into view, such as one whose topic is being written.

### The Agenda Beside the Queue

In a window at least 72rem wide (1152px at the default text size), an abbreviated agenda can be open to the left of the now card and the queue, so that everyone can see what comes next without leaving the queue.

- **Opening and closing** — The card's line for the current agenda item is the switch: it begins with a button, and clicking anywhere on the line but a link in the item's name opens the agenda. While the agenda is open, the line leaves the card, which then starts with the current speaker, and the agenda's heading is the switch that closes it, with its button where the line's was. Before the meeting starts, and while it is paused, the card's line saying so is the switch, and stays on the card while the agenda is open. `a` does the same as either (see **Keyboard Shortcuts**). Keyboard focus on the button follows it from one place to the other.
- **States** — It has 2 states: open whenever the window has room, and closed. Every load of the page starts in the first, whatever the window's width, and nothing is remembered between loads. In a narrower window, the agenda goes and the card's line is plain text. Neither changes the state, so an agenda that wasn't closed comes back as the window is widened, and one that was stays closed. Switching tabs doesn't change it either.
- **What it lists** — It starts at the current session (see **Agenda → Sessions**) and runs to the end of the agenda. That session's finished items are included, dimmed, but earlier sessions are only on the Agenda tab. While the current item comes before any session, as in an agenda without sessions, it starts at the top of the agenda. Before the meeting starts, it is the whole agenda, under "Waiting for the meeting to start…". While the meeting is paused, it starts at the session of the item that it will resume with, under "Waiting for the meeting to resume…"; with no items left to resume with, it starts at the last session.
- **Rows** — Each item is its number, its name, and its duration or estimate. The current item is labelled **Now** and highlighted, and adds what the card's line would show: its presenters, the bar measuring its time, and its expected end. The current user's own items are marked as theirs, sessions have the same header and capacity bar as on the Agenda tab, and durations past a session's capacity are marked as a warning. Nothing in it can be edited.
- **Scrolling** — The list scrolls on its own, the current item included, with no scroll bar: its bottom edge fades out instead while there is more below. Once it is scrolled down, a **Back to top** button floats over its top edge, so that the first row in view isn't taken for the next item. The list can also be focused and scrolled from the keyboard. It opens with the current item in view, scrolling down to it if need be, and returns to it whenever the agenda moves on. Until then, it keeps whatever the participant is reading where it is as others change the agenda, as the tabs do (see **Navigation**). If that puts the current item out of view, though, or the list gets shorter, as it does with the window, the list brings the item back, unless the participant had scrolled away from it. While the item's start is still in view, the list scrolls only as far as it must. Otherwise, as when a chair moves the item, it returns to the item as it does when the agenda moves on.
- **When there is none** — While the agenda has no items, once the meeting has concluded, and in presentation mode, there is neither the agenda nor a switch for it.

### Current Speaker

The currently speaking person is the most prominent thing on the Queue tab. The card shows their avatar, name, and organisation; a "Presenter" label on every turn taken by one of the current agenda item's presenters; a label naming the turn's queue entry type, except for a new topic, which goes unlabelled, as does the opening turn an item's first presenter is given when it starts; a large count-up timer of how long they have been speaking (see **Timers**); and the topic or question they queued with, or its editor or a typing indicator if it was still being typed when they were called (see **Entering the Queue → Being Called While Typing**).

This part of the card is headed "Speaking", or, on the speaker's own screen, "You’re speaking". There it is also marked as theirs, as their entries in the queue are, so that they notice they have been called. Presentation mode does neither (see **Presentation Mode**). An EOM entry has headings of its own, and no timer, as its author isn't speaking (see **EOM Entries**).

While an agenda item is current but nobody holds the floor, the card reads "Nobody is speaking. Enter the queue to get started.". Only 1 person speaks at a time.

### Current Topic

When a speaker introduces a new topic, that topic becomes the "current topic". Once the turn that introduced it has ended, the card shows it on a single line below whoever is speaking, or the notice that nobody is: its author, the topic itself (in full on hover when it is too long for the line), and a count-up timer of how long it has been under discussion (see **Timers**). Until then, it is shown as the current speaker's own, so the line is left out. The current topic determines whether the "Reply" queue entry type is available, and hovering the **Reply** button names it (see **Entering the Queue**).

### Up Next

The card ends with who is up next: the type and author of the entry at the head of the queue, or "Nobody is in the queue.". While no agenda item is current, the card leaves it out. Everyone sees it, chairs included. Presentation mode leaves it out, as the queue below the card starts with the same entry (see **Presentation Mode**).

### Timers

The Queue tab displays live count-up timers on 3 elements:

- **Current agenda item** — time since the agenda item started (the item's row on the Agenda tab shows it too; see **Agenda → Agenda Display**). Without an estimate, it reads as time elapsed (e.g. "12:41 elapsed"). With one, it reads as time used of the estimate (e.g. "12:41 of 30m"), beside a bar that fills towards the estimate, and is annotated with the projected end time: "expected to end by HH:MM" in the viewer's time zone and regional format (see **Dates and Times**). When the projected end time falls on the next local day, "tomorrow" is appended; for 2 or more days out, an explicit weekday and date are appended (e.g. "expected to end by 09:00 on Wed, 4 May"). Once the estimate is exceeded, the bar fills and both it and the timer show the overrun as a warning, and the annotation is dropped, as the time used of the estimate already shows the overrun.
- **Current topic** — time since the current topic was introduced.
- **Current speaker** — time since the current speaker began speaking.

Timers update every second and are displayed in M:SS format (or H:MM:SS for durations over an hour). They remain visible in presentation mode. EOM entries do not display a speaker timer, as their authors aren't speaking (see **EOM Entries**).

## Points of Order

A **point of order** says that something is wrong with the meeting itself and needs attention now, such as "remote attendees can't hear the presenter" or "the notes document isn't working". A chair deals with it at once, whoever is speaking. Points of order are therefore apart from the queue: raising one, and dealing with it, leaves the queue, the current speaker, their timer, and the log as they are.

### Raising a Point of Order

Anyone can raise a point of order at any time, including when they can't join the queue: before the meeting starts, while it is paused, after it concludes, and while the queue is closed or full. Each person, chairs included, can have 1 up at a time. While theirs is up, the **Point of Order** button is disabled, saying so.

The **Point of Order** button (see **Queue → Entering the Queue**), or `p`, raises one immediately, without leaving the open tab. Everyone sees at once who raised it, with a typing indicator, so that the chairs know of a problem even before the raiser has said what it is. Where the raiser sees it, an editor like a queue entry's (see **Queue → Entering the Queue**) opens with "Point of Order" in it, selected so that they can type to replace it or submit it as it is. Its field grows to show the whole text, but above the tabs other than Queue, only so far that the tab stays in view, and then scrolls. The editor opens only in the window that they raised it in, and if they change tab, it goes with them, keeping its text, selection, and keyboard focus. On phones, the editor is a dialog, as a queue entry's is, over whichever tab is open. While the point of order is new, it says "The meeting can see that you’ve raised one.", or, once the meeting has concluded, "The chairs can see that you’ve raised one."

Saving the text makes it the **reason**, which replaces the typing indicator on every viewer's screen. Escape, Cancel, or Save with an empty input takes the point of order down again, unless a reason they had already pressed Save on has reached the server, in which case it stays up with that.

If the raiser loses their connection before they save, the point of order stays up, since the chairs still need to know, and the connection may itself be the problem. As with a queue entry (see **Queue → Entering the Queue**), the typing indicator is followed by the word "Disconnected" until they are back. They can carry on typing and save once they are, refreshing the page opens the editor again, and they can open it in any other window by choosing **Edit**.

A saved topic can raise a point of order that is already written (see **Queue → Saved Topics**). An EOM marker in a reason (see **Queue → EOM Entries**) is dropped, as nobody is called to speak to it.

### Where They Are Shown

Until the meeting concludes (see **After the Meeting Concludes**), everyone sees every point of order on whichever tab they have open, above who is speaking, until it is taken down:

- **On the Queue tab**, a card above the one showing what is happening now lists them all, oldest first, with the reason for each, who raised it, its +1s, and how long ago it was raised. It is headed "Point of Order", or, with more than 1, says how many there are ("Points of Order · 3"). Once the card has scrolled out of view, lines like those on the other tabs stand in for it at the top of the tab, above the strip that phones have there (see **Queue → Current Agenda Item**). Pressing one scrolls back up to the card. They only repeat the card, so screen readers skip them and they have nothing to focus, and they never cover an entry scrolled into view.
- **On every other tab**, each has a line above the one that says who is speaking (see **Navigation**), with the same contents as in the card, but with the reason as plain text cut short to fit. The lines stay in view as the tab scrolls, and never cover any of its content. Pressing one anywhere but on its buttons opens the Queue tab. It ends in a link, **Queue →**, that does the same, and that on phones only screen readers and the keyboard find. There are at most 3 lines, for the oldest points of order, with the viewer's own in place of the last if it would be left out. A further line says how many more there are ("2 more Points of Order").

On phones, the lines give the number of +1s rather than avatars, and leave out how long ago each point of order was raised.

Screen readers announce each one that somebody else raises, and its reason once that is written.

The chairs, who have to deal with them at once, are told of them even while the meeting is in a browser tab that they aren't looking at: for as long as any is up, their tab's title starts with what heads the card ("Point of Order · TCQ", or "Points of Order · 2 · TCQ"), and its icon is a red flag. Both go back to what they were once the last is taken down. Nothing changes while they present the meeting.

### After the Meeting Concludes

Once the meeting has concluded, people open it to read its minutes, and the chairs may be gone. A point of order can still tell them something, such as that a conclusion is wrong, but there is nothing in it for anyone else to act on. So from then on, only the chairs and whoever raised a point of order see it, in the same places as before, and can do the same about it. Everyone else sees nothing of it, and the server doesn't send it to them. The same goes for a point of order that is still up as the meeting concludes. If a chair then adds an item to continue with (see **Meetings → Continuing a Concluded Meeting**), everyone sees those that are still up.

So that its raiser knows whom it reaches, "Only the chairs see this" follows how long ago it was raised in the card, and the reason in the lines above the other tabs, where there is room for both. Phones leave it out of the lines. Before anyone raises one, the line beside the **Point of Order** button says the same (see **Queue → When No Agenda Item Is Current**).

While a concluded meeting is being presented (see **Presentation Mode**), no point of order is shown, even to a chair, as everyone in the room would see it.

### Dealing With Points of Order

- **Done** — A chair presses this on any point of order once it has been dealt with, which takes it down. If another chair has just done so, it does nothing.
- **Edit** and **Withdraw** — Whoever raised it can change its reason, or take it down themselves. To a chair, **Done** replaces **Withdraw** on their own.
- **+1** — Anyone else who sees it can +1 it once its reason is written, to say that they have the same problem. This works as it does on an EOM entry in the queue, down to a change of wording clearing the +1s (see **Queue → +1s on EOM Entries**).

None of these asks for confirmation. Only **Done** and **Withdraw** take a point of order down: it outlasts **Next speaker**, **Next agenda item**, and the start and conclusion of the meeting.

Everything below the points of order moves as one is raised or taken down, and on the Queue tab also as its reason is written or reworded, if that takes more or fewer lines than before. When that is by another user's hand, everything that moved is therefore disabled for the brief cooldown described under **Queue → Queue Advancement**, and says that points of order just changed. The controls along the bottom of the page don't move, so they stay in use. So do pressing a line to open the Queue tab, typing in a field, and submitting it with Enter. Rapid repeated presses of **Done** or **Withdraw** are ignored, so that a double click doesn't take down the next point of order too.

## Polls

A poll is a lightweight, real-time sentiment check that allows the chair to gauge participant opinion on the current topic.

### Configuration (Chair Only)

A chair can create a poll while an agenda item is current (see **Queue → Chair Dock**). When a chair clicks **Create poll** in the chair dock, a setup form appears with an optional topic/question field at the top, followed by a list of response options. Each option has an emoji and a label. The default options are a deliberately broad set, meant to be trimmed down to the ones that fit the question: a support/opposition scale centred on "Indifferent", followed by non-committal responses.

| Emoji | Label            |
| ----- | ---------------- |
| ❤️    | Strongly support |
| 👍    | Support          |
| 😐    | Indifferent      |
| 👎    | Oppose           |
| 🚫    | Strongly oppose  |
| 🤔    | Undecided        |
| 😕    | Confused         |

Chairs can add, remove, and edit options before starting the poll. Each option's emoji is selected via a dedicated emoji picker with search, categories, and skin tones, which follows the app's theme. The picker covers every emoji up to Emoji 18.0, the emoji of Unicode 18.0, but hides any that the browser can't render. Choosing an emoji closes the picker, as does clicking elsewhere in the form or pressing Escape, which leaves the form open. A newly added option starts with a random emoji that no other option in the form uses, so it is ready to submit once given a label. Random picks leave out flags, emoji that take a skin tone, families, and emoji that could offend or read as a statement about a group when attached to an option: religious symbols and places of worship, gender and identity symbols, national emblems, sexual innuendo, insults and crude humour, weapons and death, and alcohol, tobacco, and gambling. The picker still offers all of these. A minimum of 2 options is required, and a maximum of 50: an option can't be removed while there are only 2, and once a poll has 50, **+ Add option** is disabled. **Create poll** is disabled, saying why, until at least 2 options have a label; those without one are left out of the poll. A checkbox controls whether participants can select multiple options (default) or only 1. The chair clicks the form's **Create poll** to begin; dismissing the dialog (see **Dialogs**) starts nothing.

A meeting runs 1 poll at a time. If another chair starts a poll while the form is open, the form stays in front, with everything filled in as the chair left it, but its **Create poll** is disabled, with the reason beside it, until the running poll closes. To vote in that poll, or to close it, the chair first closes the form. On phones, the poll opens over the form instead, and hiding it returns the chair to the form. The server refuses to start a second poll, so if 2 chairs start one at the same moment, the first to reach it runs and the other chair is told why theirs didn't.

The form also stays open, with everything filled in, if the meeting moves on without the chair. Once another chair has paused the meeting (see **Meetings → Pausing Between Sessions**) or concluded it, **Create poll** is disabled, with the reason beside it, until an agenda item is current again. If the chair filling it in is removed as a chair, it becomes the form for requesting a poll (see **Poll Requests**).

### Reactions

When a poll starts, it opens for every participant, on whichever tab they have open, as a card in the bottom-right corner, above the entry type buttons. The card stays open as they change tabs, and everything around it stays in use, so that a participant can follow the speaker, join the queue, and edit their entries, and a chair can run the meeting, with the poll in view. Opening it doesn't interrupt whatever they are doing, such as typing a queue entry, and screen readers announce it. The card covers part of the tab, whose content can be scrolled clear of it, but never the lines above the tab that give points of order and say who is speaking (see **Navigation**). When the card goes, by itself or because the participant has put it away, whatever they were reading or typing stays where it was. On phones and in presentation mode, the poll is a dialog instead (see **On Phones** below and **Presentation Mode**).

For 2 seconds after the poll opens by itself, whether because it has started or because the page has loaded during it, its options can't be chosen, so that a press meant for whatever the poll has just covered isn't taken as a vote. The poll says that voting opens in a moment, in place of how many options to choose, and so does an option that is pressed too soon; such a press isn't counted later. Everything else in the poll works at once, and so do the options of a poll that the participant brings back themselves (see **Hiding the Poll**).

The poll is headed by its topic (or "Poll", if it has none) beside a **Hide** button. Below the heading are a count-up timer showing how long the poll has been open and the number of participants who have reacted so far (e.g. "12 voted"), then how many options each can choose: "choose any that apply" in multi-select mode, and "choose 1" in single-select mode. Below, each option is a row giving its emoji and label, then a bar, then how many participants have selected it. The bars are scaled so that the option with the most reactions fills its bar, and are all empty while nobody has reacted. Clicking a row toggles the user's reaction (adds if not present, removes if already selected). In single-select mode, selecting a new option automatically deselects the previous one. Hovering over a row that anybody has chosen, or moving keyboard focus to it, shows a tooltip listing those who did, as a stack of avatars does when pressed (see **Lists of Participants**). The pointer can move onto the tooltip, which stays while it is there, so that a long list can be scrolled, and goes once the pointer has left both it and its row. It may cover other rows meanwhile, but never its own. Pressing it puts it away, without choosing a row that it covers, and so does Esc. Screen readers hear the list as the row's description. Each option the user has chosen is marked as chosen, including by a tick beside its count, so that it can't be mistaken for a row that only has keyboard focus (see **Accessibility**).

Chairs also have **Copy results** and **Close poll** along the bottom of the poll, at the other end from **Hide** so that neither is clicked in place of the other.

When a poll has more options than fit, the options scroll, and everything else stays in view: the heading, **Hide**, the timer, how many have voted, and the chair's buttons. The scrollbar shows the whole time, even on platforms that otherwise show one only during scrolling, so that nobody misses the options out of view. A heading too long to leave room for the options is limited to a quarter of the screen's height, and scrolls by itself in the same way. Only in a window too short for even 2 options does the whole poll scroll.

### Hiding the Poll

Anyone can put the running poll away with **Hide**. Clicking elsewhere on the page, or pressing Esc, leaves the card open. Hiding affects only the person who hides it, in that browser tab, until they bring the poll back, the poll ends, or they reload the page: the poll stays open for everyone else, and the next poll opens for everyone, including those who hid the last one. While the poll is hidden, a bar takes its place along the bottom of the page, above the entry type buttons and on every tab, giving the poll's topic, how long it has been open, how many have voted, and **Vote**. Clicking anywhere on the bar brings the poll back. When the poll ends, the bar goes.

### On Phones

On phones, the poll is a dialog, shown as a sheet along the bottom of the screen, leaving what is at the top of the page in view above it: any points of order, and the current speaker. Any way of dismissing a dialog hides it (see **Dialogs**), and the bar leaves out the poll's topic. Swiping down on the top of the sheet also hides the poll, except on a heading long enough to scroll, where it scrolls the heading; swiping up on the bar brings the poll back.

### Results

Chairs can copy a summary of the results with **Copy results** (see **Copying to the Clipboard**): each option's emoji, label, and count on a separate line, sorted by count descending.

### Termination (Chair Only)

**Close poll** ends the poll for everyone, and records its results in the log (see **Log**). Advancing the agenda, or concluding the meeting, ends a running poll in the same way (see **Meetings → Advancing the Agenda**). Another poll can be started straight away.

The poll stays open for everyone who had it open, so that they can see how it ended. It is marked as closed, and takes no more votes. It gives how long it was open, how many voted, and the final count of every option, with the viewer's own choices still marked and those who chose each option still listed on hover. It says that the results are kept in the log, with a link to the Log tab, except in presentation mode, and chairs can still copy them. Screen readers announce that the poll has closed.

A closed poll goes by itself after 8 seconds, as long as **Next speaker** can be undone for, and shows how long it has left. The time stops while the viewer moves the pointer over the poll and leaves it there, or has keyboard focus on one of its controls, but not for a pointer that has rested where it was since before the poll closed. A close (×) button, in place of **Hide**, puts it away at once, as does following the link to the log, which can be pressed once the poll has been closed for 2 seconds, as a press before that may have been meant for an option, or for **Close poll**. The meeting moving on, including to another agenda item, doesn't affect it, but the next poll replaces it. Someone who had hidden the poll isn't shown how it ended, nor is anyone who loads the page after it has closed; both can find it in the log.

### Poll Requests

Any participant can propose a poll for a chair to approve, rather than asking for one out loud. Non-chairs have a **Request poll** button after **Saved** in the row of entry type buttons, on every tab, where chairs instead have **Create poll** in the chair dock. While a poll is running the button is disabled, saying why. A poll can be requested whenever the participant can join the queue: while they can't, the button is left out of the row (see **Queue → Entering the Queue**), and the server refuses a new request, though participants can still revise or withdraw a pending one. It opens the same setup form (topic, options, selection mode, same validation) with the heading "Request poll" and a submit button labelled **Request poll**; submitting sends the fully-configured proposal to the server instead of starting a poll. If the queue closes while the form is open, its submit button is disabled, with the reason, so that nothing filled in is lost.

Pending requests are listed in a **Poll requests** section below the card at the top of the Queue tab (hidden in presentation mode). Each request shows the requester's user badge, the proposed topic on a single truncated line (or "No topic"), the proposed options' emoji, and how long ago it was requested, followed by 2 buttons that are always visible: one opens the same poll setup form, pre-filled with the requested poll, and the other drops the request without opening it. Clicking anywhere else on the request opens it too. On wider screens each request is a single row with its buttons at the end; on a phone it is a card, with the topic on a line of its own, then the requester, emoji, and time, then the 2 buttons side by side, large enough to tap. Visibility is asymmetric:

- **Chairs** see every pending request, with **Dismiss** and **Review** buttons. Review opens the review dialog (titled "Review poll request"), which names the requester, lets the chair edit anything before approving, and has **Approve and create poll** and **Dismiss request** buttons. Approving starts a poll with the reviewed configuration (edits included) — the approving chair is recorded as the chair who started it, the original requester is still recorded as the requester, and the request is removed. Approval is disabled (with an explanation) while another poll is running, so a chair who hides the running poll can review a request but must close the poll before approving it. There is deliberately no inline Approve — a chair approves only after seeing the full proposal.
- **Participants** see only their own request, with **Withdraw** and **Edit** buttons. Edit opens the form titled "Edit poll request", where they can revise it with **Update request** (replacing their pending request) or remove it with **Withdraw request**.

If the requester revises a request while a chair has it open, the form keeps what the chair was looking at, including any edits, and shows a notice that the requester has revised the request with a **Load revision** button that replaces the form contents with the revision. Approving runs the poll exactly as shown in the form, whether or not the revision was loaded. If the request is removed while open, the form closes.

As with **Queue Advancement**, **Approve and create poll**, **Dismiss**, and **Withdraw** are debounced to ignore rapid repeated activations. Because the **Poll requests** section sits above the queue, any change to it moves everything below it on the page. Whenever the visible requests change by someone else's hand (a request added, revised, or removed by another user, or cleared by an agenda advance another chair triggered) while the Queue tab is open, the whole tab, and the bars along the bottom of the page with it, enter a single brief cooldown during which every interactive element in them is disabled, including drag-and-drop. Pressing one says that the poll requests just changed, unless it was disabled anyway, in which case it gives that reason. Text already being typed is unaffected. Open dialogs, and the running poll, are not affected by the cooldown, except that **Approve and create poll**, **Dismiss request**, and **Withdraw request** in the request dialogs are also disabled for its duration. Changes the user caused themselves do not trigger the cooldown.

Each user may be associated with at most 1 pending request per meeting at any time: submitting a new request replaces that user's earlier one for that meeting.

All pending requests are cleared automatically when a chair ends the agenda item, whether the meeting then moves to the next one, pauses, or concludes, since a request is only applicable to the item that was current when it was made. Pending requests are part of the persisted meeting state and are sent in real time only to chairs and to the requester. Other participants never receive them, so pending requests cannot be used as a communication channel between participants.

A poll started from an approved request records the requester on the resulting **Poll ran** log entry, shown as "requested by _name_" on the poll's card in the log and included in the Markdown export. Chairs can opt in to a browser notification when a request arrives (see **Notifications**).

## Log

The Log tab records what has happened during the meeting, giving participants its minutes as it goes. It is kept for as long as the meeting is (see **Persistence**) and updated for all clients in real time.

### Log Entries

Each log entry records:

- **Event type** — determines how the entry is shown.
- **Timestamp** — when the event occurred, as set by the server.
- **Event-specific data** — varies by event type (see below).

### Event Types

The following events are logged:

| Event                    | Logged when                                                                                                                                 | Shown as                                                                                                    | Additional data                                                                                                                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Meeting started**      | Chair advances to the first agenda item                                                                                                     | "Meeting started at _time_"                                                                                 | —                                                                                                                                                                                                                                                                                                               |
| **Agenda item started**  | Chair starts the meeting, advances to an agenda item, or resumes a paused meeting                                                           | Opens the item's section, headed by its number and name                                                     | The item's identity, so the section shows the item's current number on the agenda; item presenters (the first presenter is the initial speaker; may be empty for items with no presenters, in which case no initial speaker is set)                                                                             |
| **Agenda item finished** | Chair advances past an agenda item, whether to the next one, to a pause, or to the meeting's conclusion                                     | Closes the item's section, giving its end time and duration                                                 | Duration, conclusion, participant summary (all distinct users who spoke during the item), remaining queue (text serialisation of any entries left in the queue when the item was advanced, shown in a collapsible disclosure)                                                                                   |
| **Conclusion edited**    | A chair or presenter corrects, adds, or removes the conclusion of a finished agenda item (see **Editing Conclusions**)                      | Changes the conclusion in the section of the item it is for, and the line below it that says who changed it | Who edited it, the new conclusion                                                                                                                                                                                                                                                                               |
| **Topic discussed**      | The discussion of a topic, or of the item's introduction, ends: a chair calls a New Topic, ends the agenda item, or undoes **Next speaker** | The topic's turn, with any responses nested below it                                                        | Total topic duration, list of reply/clarification speakers with their durations (see Speaker Grouping below)                                                                                                                                                                                                    |
| **Poll ran**             | Chair closes a poll, or advances or concludes the agenda while one is running                                                               | A card headed "Poll" (or "Poll: _topic_" if a topic was provided)                                           | Chair who ran it (or both chairs, if 1 started it and another closed it), the requester ("requested by _name_") if the poll came from an approved poll request, poll topic (if provided), duration, how many voted, how many options each could choose, results summary (each option's emoji, label, and count) |
| **Next speaker undone**  | Chair undoes **Next speaker** (see **Queue → Undoing Next Speaker**)                                                                        | A line saying "Next speaker undone by _name_", between the turn it cut short and the one that carries on    | Chair who undid it                                                                                                                                                                                                                                                                                              |

### Speaker Grouping

Speaker changes are not logged as individual top-level events, except for one that is undone. Instead, they are grouped under the topic they relate to. Each **Topic discussed** log entry shows the turn that raised the topic, with the replies and clarifying questions it drew nested below it in the order they were given. Every turn shows its type ("Topic", "Reply", or "Clarifying Question"), what the speaker queued to say, their user badge, and how long they spoke.

The opening turn an item's first presenter is given when the item starts is shown as the item's **Introduction**, with no type, since its topic only restates the item's name.

A speaker called before writing a topic may never write one (see **Being Called While Typing**). Their entry's default topic only restates its type, so the turn says "not written down" in its place, for example "Reply not written down".

Points of order aren't logged. They are about how the meeting is run, and aren't part of the discussion record.

The current (ongoing) topic group appears in the current item's section as soon as its first speaker takes the floor; its last speaker has no duration yet, and shows a live timer instead.

### Durations

An item's duration covers the full time from when it started to when it was advanced; the current item's counts up from its start. Each turn shows its speaker's own duration. Each poll's duration, the chairs who ran it, and each item's participant summary appear only in the Markdown export.

### Log Display

The Log tab reads as the meeting's minutes. Each agenda item has a section, within which everything is listed in the order it happened. While the meeting goes on, the sections are listed in reverse chronological order (most recent first), so that what is new is at the top. Once it has concluded, they are listed in chronological order. Before anything is logged, the tab says that there are no events yet, and if the log can't be loaded, it says so and keeps trying.

- **Heading** — the item's number as the agenda currently numbers it (omitted when the item has since been deleted, and for items started before the log recorded which item was started), its name, and the clock times it ran between, with its duration: e.g. "10:05–10:20 · 15m". The current item is labelled **Now**, and its times are in a highlight colour and end in "now", with its duration so far: e.g. "10:20–now · 15m". Clock times are in the viewer's time zone and format (see **Dates and Times**), and hovering over one shows the full date and time. Once the headings' times fall on more than 1 day, in the viewer's time zone, each gives the date too: e.g. "Thu, Jan 28, 01:29 PM–02:11 PM · 42m". An item that ended on a later day than it started has the date of each. Each date has its year when that isn't the current one. So a meeting held on 1 day shows dates to a viewer for whom it ran past midnight, and not to the others.
- **Conclusion** — the item's conclusion, if it has one, as a highlighted callout directly below the heading, labelled "Conclusion:". If it has changed since the item finished, the callout also says who changed it last, and offers what it said before (see **Editing Conclusions**).
- **Topics and polls** — the topics discussed (see **Speaker Grouping**) and the polls run, in the order they started. A poll is shown as a card with its topic, how many voted, how many options each could choose, in the words that the poll used (see **Polls → Reactions**), and a row per option giving its emoji, label, count, and a bar for its count, scaled so that the option with the most votes fills its bar.
- **Remaining queue** — the queue left when the item was advanced, in a collapsible disclosure at the end of the section. Inside it, chairs have **Copy queue**, which copies it as it is listed, and **Restore queue**, which adds the entries listed to the current queue, on behalf of their authors, as pasting them into the Queue tab's box would (see **Queue → Copy and Restore Queue**). A toast says how many were added. Restore queue is disabled, saying why, while no agenda item is current.

Topics and polls from before the first agenda item started, or from between one item finishing and the next starting, are grouped under a heading of their own.

The sections are grouped under headings naming the agenda's sessions (see **Agenda → Sessions**), rather than the days they started on, as participants around the world don't share a calendar day: a single session may span midnight for some of them. Like the items' numbers, the headings follow the agenda as it is now:

- Items above the agenda's first session are headed "Before the first session".
- Anything that isn't in a session, because its item has been deleted or because it isn't an item's section, stays with the section before it in time.
- The sections stay in order of time, so a session that the meeting left and came back to is headed more than once.
- While the agenda has no sessions, there are no headings.

While the meeting goes on, the log ends with a line saying when it started, with the date. Once it has concluded, a notice above the sections takes that line's place, and says when the meeting ran, from its start to the end of its last item: "This meeting has concluded. It ran on Thursday, December 10, from 10:02 AM to 12:27 PM." If it ended on a later day than it started, the notice gives both: "It ran from 10:02 AM on Tuesday, December 8, to 04:27 PM on Thursday, December 10." The notice then gives the day on which the meeting will be deleted (see **Persistence**): "It will be deleted on Wednesday, March 10, 2027." That is worked out from the last change to the meeting, so a change made after it has concluded, such as correcting a conclusion, moves the date for everyone at once. Each date has its year when that isn't the current one.

The order of the sections changes for everyone as the meeting concludes, and changes back if a chair resumes it by adding an agenda item. A participant who has scrolled down the Log keeps the section that they are reading, or whose conclusion they are writing, where it is on the screen, as they also do when the meeting moves on to another item, which adds a section at the top. While the top of the Log is in view, it stays in view.

Item names, session names, topics, and conclusions render inline markdown.

#### Editing Conclusions

A conclusion is written while everyone waits for the next item, so it can be put right afterwards, by any chair or by the item's presenters. Each finished item's section offers them **Edit conclusion**, or **Add conclusion** if the item has none. Either opens an editor in place of the conclusion, or on phones in a dialog (see **Dialogs → Writing on Phones**), with the same limits and markdown as the dialog that first asks for it. Ctrl/Cmd+Enter saves, as **Save** does, and Enter starts a new line. Saving an empty conclusion removes it, and saving it unchanged does nothing. After saving or cancelling, keyboard focus returns to the button.

An item's presenters are all those the agenda lists for it now, whoever they were when it was discussed, so a chair can let somebody who was left off the item edit its conclusion, or stop somebody listed by mistake, by editing the item's presenters. If the item has since been deleted from the agenda, they are those it had when it started.

The log is a record of what happened, so it keeps every version. Below a conclusion that has been changed, everyone sees:

- **Who changed it last** — "Corrected by _name_", "Added by _name_" if the item had no conclusion before, or "Conclusion removed by _name_" in place of one that has been removed.
- **What it said before** — **Show original**, or **Show earlier versions** if there is more than one, lists them in the order they were written, each with who wrote it and when: the time, and the date too if it was written on a different day from the one the item ended on, in the viewer's time zone. The same button hides them again.

The item on the Agenda tab shows the conclusion as it now stands. An item that was discussed more than once has a section, and a conclusion, for each time, and the agenda shows the latest, so editing an earlier one changes only the log. So does editing the conclusion of an item that has since been deleted from the agenda, or one that started before the log recorded which item was started.

If somebody else changes the conclusion while the editor is open, the editor keeps what was typed, and says who changed it and what their version says. Saving then replaces it, with no further confirmation, as the log keeps their version too. The editor closes if its user may no longer edit the conclusion, having stopped being a chair or a presenter of the item.

#### Contents List

The Log has a contents list, except in presentation mode (see **Presentation Mode**). It lists every section in the same order and under the same headings, each as a link with the item's number and its name as plain text, cut short to fit on 1 line, with the full name on hover. The current item is labelled **Now**.

In a window at least 1024px wide, the list sits beside the minutes, and stays in view as they scroll. In a narrower one, a **Contents** button beside **Export**, above the first item, opens it in a dialog, which on phones runs along the bottom of the screen, with links large enough for a finger. Following a link closes the dialog, scrolls to the item, and moves keyboard focus there. On phones, swiping down on the top of the dialog closes it too. The button is hidden when the log is empty.

The list marks the section being read. Of the sections that start in the upper half of the tab's visible area, that is the first one wholly on the screen, or, if there is none, the last one, as long as any of it is on the screen. So a section that is scrolling away gives way to the next, and one taller than the screen stays marked all the way through. When no section qualifies, nothing is marked.

Following a link marks the section it leads to. The last few sections can't be scrolled to the top, so once the log is scrolled to its end, the section whose link was followed stays marked while its start is on the screen.

The Help tab's and the Agenda tab's lists mark sections in the same way (see **Agenda → Sessions List**). A list too long for the window scrolls by itself to keep the marked link in view.

#### Links to an Item

Each agenda item's section can be linked to, as the contents list and the Agenda tab do: the URL fragment is `#log/` followed by the item's ID. An item that was discussed more than once has a section for each time, and its link leads to the latest. Opening such a link scrolls to the section and moves keyboard focus there.

### Export

The **Export** button downloads a Markdown file (named `{meeting-id}-{epoch-seconds}.md`) containing the full meeting log in chronological order (oldest events first). Agenda items are rendered as headings, speaker topics as nested lists with entry types in bold (an EOM speaker's topic ending with "(EOM)", a topic never written given as "not written down", and any +1s listed after the speaker's name), and poll results as lists. Each item's conclusion is given as it now stands, followed, if it has been changed, by who changed it last and when, and a list of its earlier versions, each with who wrote it and when. All timestamps are UTC. The file ends with a **Participants** summary table listing every user who has joined the meeting via a socket connection, or has spoken in it, sorted by total speaking time (descending); attendees who joined but never spoke are included with a duration of `0 sec`. The button is hidden when the log is empty and in presentation mode.

Once the meeting has concluded, the Queue tab offers the same export (see **Meetings → Meeting Flow**). Its button is disabled until the log has loaded.

### Printing

Printing the Log tab, or saving it as a PDF from the browser's print dialog, gives the whole log, however much of it was in view, in the order that the tab lists it. Only the minutes print, without the bars around the tab, the contents list, any buttons, or anything open over the page. The notice that the meeting has concluded gives way to a heading, which says:

- **Which meeting it is** — the meeting's title.
- **When it ran** — the days that it started and that its last item ended, such as "Thursday, January 28, to Saturday, January 30, 2027", or the one day if they are the same. The year is always given, as paper may be read long afterwards. Until the meeting concludes, this is only the day that it started: "Started on Thursday, January 28, 2027".
- **Which time zone its times are in** — the viewer's, by name: "Times are in Pacific Time".

What is left in an item's queue prints in full, whether or not its disclosure is open. A conclusion whose editor is open prints as it was last saved. An item isn't split between 2 pages unless it is longer than a page, and then no turn or poll is. Paper is white, so a dark theme prints in the light palette, and a high contrast one in the light high contrast palette (see **Themes**).

The other tabs print in full too, without the bars around them, but have no such heading.

## Admin Tools

Admins have an **Admin** tab on the home page (see **Home Page**), hidden from everyone else. It holds the active-meetings list, the diagnostics panel, and the Premium users section described below, all of which refresh every 10 seconds.

### Active Meetings List

The Admin tab shows a list of all active meetings, showing each meeting's ID (linked to that meeting), creation time, last connection time, last activity time, and distinct participant count. The last activity time is when anyone last interacted with the meeting, which is what the 90-day retention runs from (see **Persistence**). The times render as relative durations (e.g. "3h ago") that update live, with the full date and time shown on hover. While at least 1 client is currently connected, the last-connection cell instead reads `now (N)`, where N is the current active-connection count (inclusive of every connected socket, admin or otherwise).

The distinct participant count reflects how many unique users have joined the meeting via a socket connection — it is incremented on first join and is not affected by reconnections, additional tabs, or being added to an agenda item without connecting. Admins who join a meeting also count as participants.

### Diagnostics

A diagnostics panel (alongside the meetings list) summarises server health: wall-clock uptime, active CPU time (which lags uptime when the server is throttled or paused), Node version, deployed git SHA, memory usage, aggregate active meetings / participants / live connections, the total connected Socket.IO clients, how many times since process start a client that missed an update has asked for a meeting's state afresh, cumulative HTTP traffic since process start (total responses, 4xx, 5xx, and overall error rate), persistence health (current dirty-meeting backlog plus the timestamps of the last sync that actually wrote a meeting and of the last failed sync — idle sweeps that find nothing to write don't refresh the success timestamp — with the failure message when present), and the most recent ERROR or CRITICAL log entries (with a count of how many have been recorded since the server started). All counters and recent-error history are process-local and reset on restart.

### Soft-Delete and Restore

Admins can **soft-delete** any meeting (with a confirmation dialog). A soft-deleted meeting is no longer joinable — attempting to join (by URL or otherwise) responds as if the meeting did not exist, anyone who has the meeting open is told that it wasn't found, and the meeting is hidden from every user's home-page meeting lists. Soft-deleted meetings remain visible on the admin active-meetings list, rendered with a strikethrough and with the meeting ID no longer linked. A soft-deleted meeting is still subject to the normal 90-day inactivity retention (see **Persistence**), so it is eventually purged outright.

Admins can **restore** a soft-deleted meeting. The Delete button on each admin row is replaced by a **Restore** button on rows in the soft-deleted state; clicking it returns the meeting to the live set immediately, with no confirmation prompt. Restored meetings become joinable again and reappear in associated users' home-page meeting lists.

### Premium Users

Premium-tier users are designated via the **Premium users** section of the Admin tab, by either a GitHub username or a provider-qualified identifier (the same 2 forms admins are configured with). Admins add or remove premium users at runtime; changes take effect immediately for every connected participant of any meeting where the affected user is present — the premium badge appears or disappears next to their name and their queue-entry glow turns on or off without a refresh. The premium list is persisted server-side and survives restarts. (The premium visual treatments themselves are described under **User Roles → Premium-tier users**.)

## Keyboard Shortcuts

Pressing `?` opens a dialog listing the keyboard shortcuts in groups, each under a heading (on the meeting page: Queue, Display, Navigation, and General), with each shortcut's key beside a short label. The queue-entry and **Next speaker** shortcuts are labelled as their buttons are. Below the list, a **Keyboard shortcuts** switch enables or disables shortcuts; it states in words whether they are on, and notes that they are ignored while typing in a text field. The list is dimmed while shortcuts are off. This preference is persisted to `localStorage` and defaults to enabled; the same switch is in the Preferences modal (see **Preferences**). Shortcuts are always disabled when the user is typing in a text field, and holding a key down acts only once. The `Escape` key works even when shortcuts are globally disabled, so that any open dialog can always be dismissed, and presentation mode can always be left.

Somebody else can take a text field away while the user is typing in it, as a chair does by deleting the entry whose topic they are writing, or by advancing the agenda while another chair writes a conclusion. The rest of the sentence then doesn't run as shortcuts, and its spaces and line breaks don't press whatever button has the focus by then: both are disabled until the user has gone 2 seconds without pressing a key, presses Esc or Tab, or clicks or taps something. When the user leaves the field themselves, by submitting or cancelling what they typed, pressing Tab, or clicking elsewhere, both work again at once.

Available shortcuts:

| Key     | Action                         | Where              |
| ------- | ------------------------------ | ------------------ |
| `n`     | New Topic                      | Meeting page       |
| `r`     | Reply to current topic         | Meeting page       |
| `c`     | Clarifying Question            | Meeting page       |
| `p`     | Point of Order                 | Meeting page       |
| `s`     | Next speaker (chair only)      | Meeting page       |
| `u`     | Undo next speaker (chair only) | Meeting page       |
| `a`     | Agenda beside the queue        | Queue tab          |
| `f`     | Toggle presentation mode       | Meeting page       |
| `1`–`4` | Switch to the _n_th tab        | Any tabbed page    |
| `?`     | Open shortcuts dialog          | Anywhere signed in |
| `,`     | Open preferences dialog        | Anywhere signed in |

A numeric key selects the _n_th tab of whichever page the user is on, counting the tab bar from left to right; a key with no corresponding tab does nothing. The meeting page has 4 tabs (Agenda, Queue, Log, Help). The home page has Home and Help, plus — for admins only — Admin in second place, so an admin's `2` and `3` select Admin and Help while everyone else's `2` selects Help and `3` is unbound. The `?` dialog lists only the shortcuts the current page and user actually have: chair-only shortcuts only for chairs, numeric keys only where they select a tab, each described by the tab it selects, and, in presentation mode, only those that work in it.

The 2 General shortcuts — `?` and `,` — work on every signed-in surface, so they are available on the home page as well as inside a meeting. Neither works on the login page, which has no preferences modal or shortcuts dialog to open. The meeting-page shortcuts are registered as soon as the page is opened, including while the meeting data is still loading.

While shortcuts are enabled, the entry type buttons, the **Next speaker** button, its toast's **Undo** button, and the hamburger menu's **Present** entry each show their key as a keycap beside the label, and tell assistive technology about it. The keycaps are not shown in 4 cases: while shortcuts are disabled; on devices whose primary pointer is coarse, such as phones and tablets, which seldom have a keyboard; in the phone layout (see **Navigation**), even in a narrow window on a computer, as its single-row bars have no room for them; and, on the entry type buttons, in a wider window where they would push the row past one line (see **Queue → Entering the Queue**).

The queue-entry and **Next speaker** shortcuts are subject to the same gates as the buttons they mirror. While the button is disabled, as Reply's is while there is no active topic, its shortcut shows why, just as pressing the button does (see **Accessibility**). Where the button isn't on the page, a shortcut that can't be used is a no-op: `n`, `r`, and `c` while no agenda item is current or while the queue is closed to a non-chair, and all of them in presentation mode, as is `u` without its toast (see **Queue → Undoing Next Speaker**).

`a` opens or closes the agenda beside the queue, and does nothing on the other tabs or while there is no switch for it (see **Queue → The Agenda Beside the Queue**).

The queue-entry and **Next speaker** shortcuts work on every tab of the meeting page, as their buttons do: a queue-entry shortcut opens the Queue tab, where the new entry's editor opens. `p` raises a point of order, `s` advances the queue, and `u` undoes an advance (see **Queue → Undoing Next Speaker**), without leaving the tab that is open.

Context-specific editing shortcuts are documented with their features: Ctrl/Cmd+Enter submits a dialog or editor (the agenda-advance confirmation, the prologue/epilogue editor, the saved queue editor, the Log's conclusion editor), Backspace removes the most recent chip in a presenters input, and Esc dismisses an open dialog, cancels an edit of a queue entry, agenda item, or session, or leaves presentation mode. Esc doesn't cancel an edit of the prologue, the epilogue, or a conclusion in the Log, as these can be long, except in the phone layout while the text is unchanged (see **Dialogs → Writing on Phones**). For the same reason, it cancels an edit of a saved queue only while the text is unchanged.

## Preferences

The hamburger menu contains a **Preferences** entry that opens a modal for user-facing settings. The modal can also be opened with the `,` keyboard shortcut, on the home page as well as inside a meeting. It is a modal dialog (see **Dialogs** for its dismissal behaviour). Changes are saved immediately to `localStorage` and applied right away — there is no explicit Save button. Each on/off setting is a switch, shown with the setting's name, its current state in words ("On" or "Off"), and a line describing what it does. Current preferences:

- **Keyboard shortcuts** — a switch that enables or disables global keyboard shortcuts. Mirrors the switch inside the `?` dialog; both locations read and write the same value.
- **Notifications** — a top-level switch plus a checkbox per event (see the **Notifications** section below).
- **Theme** — choose Light, Dark, High contrast light, High contrast dark, System, Inverse system, Random, or Inverse random (see **Themes**).
- **Saved topics** — manage the personal saved-topics list (see **Queue → Saved Topics**).

## Notifications

Browser-native notifications can be enabled from the Preferences modal. The top-level **Notifications** switch is off by default; the first time the user switches it on, the browser prompts for permission. If permission is granted, the switch stays on. In a browser without notification support, the switch is disabled and its description says so. The per-event checkboxes can be changed only while the switch is on, saying so when pressed while it is off, and default to on, except for the 3 chair-oriented ones (point of order, poll request, and agenda-item overrun), which default to off:

- **When it’s your turn to speak** — a chair has called a queue entry you authored, or undone the advancement that ended its turn, so you have the floor. An EOM entry doesn't count, as its author isn't speaking (see **Queue → EOM Entries**), nor does introducing your own agenda item, as "meeting started" or "agenda advances" covers that. A chair who calls themselves is not notified about their own action.
- **When your queue entry is next** — a queue entry you authored has reached the head of the queue.
- **When your agenda item is next** — the agenda item immediately after the current one lists you as one of its presenters. Each presenter who has opted in is notified independently. (Items with no presenters trigger no notifications.)
- **When the meeting has started** — fires once when the first agenda item becomes active. Mutually exclusive with "agenda advances" — only the meeting-started notification fires on the initial transition. It names the first item, or if the page was suspended as the meeting started, the item being discussed when it wakes.
- **When the agenda advances** — the current agenda item has changed after the meeting is already underway, or a paused or concluded meeting has resumed.
- **When a poll has started** — a chair has opened a new poll. The chair who started the poll is not notified about their own action.
- **When a Clarifying Question is raised on your topic** — you are the current topic author, and someone else has queued a clarifying question. You are not notified about your own questions.
- **When a Point of Order is raised** — another participant has raised a point of order. It is notified once, as it is raised, so if the reason is still being written, the notification says only who raised it. Nobody is notified about their own. Once the meeting has concluded, only chairs are notified, as nobody else sees it. If the meeting is then continued, everyone else sees it too, but isn't notified. Off by default.
- **When a poll is requested (chairs only)** — a participant has submitted a poll request (see **Polls → Poll Requests**). Only fires for chairs of the meeting; the requester is not notified about their own request. Off by default.
- **When the current agenda item goes over its estimate** — a time-based notification that fires once, the moment the current agenda item crosses its estimate. Skipped if the item was already overrun when the page loaded. Off by default.

If the user denies permission at the browser prompt (or permission was already denied for the site), the top-level switch silently stays off. If permission is later revoked through browser settings, the next in-page transition detects the change, self-heals the preference back to off, and no notification is fired.

Notifications are generated by the open meeting page, so they fire whether or not its tab is in the foreground, but not once the tab has been closed, or suspended by the browser, as mobile browsers do to background tabs. Clicking a notification brings the meeting's tab to the front, or reopens the meeting if its tab has since been closed. When the meeting is open in several tabs of the same browser, each event still produces a single notification.

Notification bodies that draw on user-authored markdown fields (topics, agenda item names, the reasons for points of order) are shown as plain text — link syntax collapses to the link label and any other inline markdown is stripped — because the browser's Notifications API displays the body verbatim with no formatting support. Date-times in them are converted to the viewer's time zone as they are on the page (see **Markdown & Links**).

## Toasts

Transient, in-app messages — server-reported errors, failed actions, edit conflicts, and the offer to undo **Next speaker** — surface as **toasts**: small dismissible cards stacked over the page content but clear of the controls docked along the bottom of the screen (a running poll's card or bar, the entry type buttons, the chair dock, and, on phones, the tab bar). Each toast has an explicit close (×) button. Most toasts are **transient** and auto-dismiss after a few seconds (e.g. "The queue is closed.", "Couldn’t create the meeting. Try again.", a rejected action from the server); the edit-conflict warning is the exception — it is **persistent** and stays until the chair dismisses it, cancels, or saves. The toast that offers to undo **Next speaker** is dark rather than tinted, as nothing has gone wrong, and shows how long it has left (see **Queue → Undoing Next Speaker**).

This is distinct from the browser-native **Notifications** described above (which fire at the OS level, even when the tab is in the background) and from the connection status in the navigation bar (see **Real-Time Updates**).

## Presentation Mode

Presentation mode is for showing the meeting on a projector, or on any other screen that a room shares. Anyone in a meeting can start it, on whichever tab is open, with **Present** in the hamburger menu (on phones, under **More**) or by pressing `f`. In presentation mode:

- The browser enters fullscreen. Where it can't, or refuses to, the meeting is presented in the browser's window.
- The navigation bar is hidden, as are the bottom tab bar on phones and the line above the tabs that says who is speaking. Points of order stay until the meeting concludes (see **Points of Order**), with nothing to act on: as a card above what the Agenda and Queue tabs show, and as lines above the others. The connection status, which the navigation bar carries (see **Real-Time Updates**), moves to the bottom of the screen, below the tab's content rather than over it.
- All interactive controls are hidden: forms, entry type buttons, drag handles, the queue entries' actions buttons and 👍 buttons, the chair dock, the agenda's controls for adding and exporting, the agenda rows' ⋯ menus and **Log →** links, the agenda's list of sessions, the Log's **Export** and **Contents** buttons, contents list, and controls for conclusions and remaining queues, and the **Manage** chairs button.
- The chairs' avatars, the running poll and its bar, and +1s on EOM entries and points of order remain visible.
- The Agenda and Queue tabs are laid out for a room to read from a distance, as below. They are sized to the screen, as a slide is, so that they fill a projector at any resolution, with everything on them, and any running poll, in type large enough to read from the back of the room. On a screen as small as a phone's, the type stays large enough to read there, and less fits. With more than 3 points of order up, the card above either lists 3, then says how many more there are. The card cuts a long reason short, to leave room below for who is speaking and who is next, and shorter once it lists more than 1. It then leaves out the organisations of those who raised them too.

A form left open on a tab is out of sight while the meeting is presented, and is there again afterwards, with what was typed in it.

### Leaving Presentation Mode

Pressing Esc, pressing `f` again, or exiting fullscreen via the browser returns to normal mode. Esc works even without fullscreen, and while shortcuts are disabled. In fullscreen, the browser takes the key for itself, so it always leaves; otherwise, it first closes any open dialog, as it does elsewhere.

As presentation mode starts, a message at the bottom of the screen says how to leave, then goes after about 5 seconds. It names Esc and, while shortcuts are enabled, `f`. On a device that has touch as its only pointer, which may have no keyboard, it is a **Stop presenting** button instead. Touching the screen brings the button back for as long again, whatever the device, so that nobody is left without a way out.

### The Agenda Tab in Presentation Mode

The Agenda tab shows the chairs, the prologue, the whole agenda, and the epilogue, in the same order as outside presentation mode, with nothing to act on but the links in them.

- **A session** has its name, and the time that its items leave of its capacity or run over it by, or, once it is over, the time that they took (see **Agenda → Sessions**).
- **A finished item** has its number, its name, and the time it took, on a single line, on which a longer name is cut short.
- **The current item** stands out from the rest. It has its number, name, and presenters, and its elapsed time against its estimate, with how much of that is left or how far over it the item has run, as outside presentation mode (see **Agenda → Agenda Display**).
- **An item still to come** has its number, name, and presenters, and its estimate, which is marked when the item is beyond its session's capacity.

The list follows the meeting, so that the current item, the one before it, and the one after it are all on the screen. Whenever the agenda moves on, the list scrolls to start from the earliest of these places from which the next item still fits on the screen: the top of the agenda, the current session's header, the previous item, and the current item. So the previous item is left out only where the names are too long for all 3 items to fit. Before the meeting starts, the list shows the top of the agenda. While it is paused, the list shows the item that it will resume with as if that were current. Once the meeting has concluded, it shows the last item as if that were still current.

The list can also be scrolled by hand, to look ahead or back, with the arrow keys, Page Up, Page Down, and Space as well as with a pointer. It then stays where it was put, even as the agenda is edited, until the agenda next moves on.

A line along the bottom names the next session and says how many items it has ("Next: Day 2 — Afternoon, 6 items"), with the connection status at its other end. During the last session, or in an agenda without sessions, the line has the status alone. While no agenda item is current, it says where the meeting stands, as the Queue tab's card does (see **Queue → Current Agenda Item**).

### The Queue Tab in Presentation Mode

- **What is happening now** is the card at the top of the Queue tab (see **Queue → Current Agenda Item**), as it is there but larger, and without its line on who is up next. The agenda is never open beside it. An agenda item's name, or a topic, so long that it would leave no room for the queue is cut short, and shorter while points of order are up. Presenters who don't fit beside the name are then left out. On a projector, names, topics, and reasons of any length leave room for at least 1 entry of the queue, even with the bar of a hidden poll below it. As the whole room reads it, it says "Speaking" even while the person signed in on that screen has the floor, and isn't marked as theirs. For the same reason, a called EOM entry is always headed "Message from" (see **Queue → EOM Entries**). Nor, while no item is current, does it tell that person what they could do as a chair: it says who will start or resume the meeting. Once the meeting has concluded, the card says only that.
- **The head of the queue** is shown below: as many entries as there is room for, with nothing to act on: no drag handle, actions button, or 👍 button. Each entry takes a single line, with its position number, its type, its author's avatar and name, and its topic, with its EOM label and any +1s. A name or topic that is too long for the line is cut short, and the author's organisation is left out. On a phone, the +1s are only counted, which leaves room for the topic. The type is an icon, in place of the Queue tab's group headers, and screen readers read it out by name.
- An entry is shown whole or not at all: those that would be cut off at the bottom of the screen are left out. How many fit depends on how much room what is happening now takes, and on the shape of the screen: the layout is scaled to fill its width, so a 4:3 screen leaves more room below than a 16:9 one.
- A line along the bottom says how many entries aren't shown ("+ 2 more"), with the connection status at its other end. While the queue is empty, the tab says so in place of the entries, or, while no agenda item is current, leaves that to the card.
- **The running poll** is a dialog over the middle of the tab, rather than a card in its corner, and drawn as large as the rest of the tab, so the room can read its question, options, and counts (see **Polls**). It keeps its controls, so a chair presenting from their own device can still close it, and anyone can hide it and bring it back from its bar, which is drawn as large.

## Themes

The application supports light and dark palettes, each with a high contrast version for people who need more contrast (see **Accessibility**). The **Theme** setting in the Preferences modal chooses between them. The default is `System`, which follows 2 operating system settings, `prefers-color-scheme` and `prefers-contrast`, and switches live when either changes. The available choices are:

- **Light** — always the light palette.
- **Dark** — always the dark palette.
- **High contrast light** — always the high contrast light palette.
- **High contrast dark** — always the high contrast dark palette.
- **System** — matches the OS settings: light or dark, and in high contrast while the OS asks for more contrast (`prefers-contrast: more`).
- **Inverse system** — the opposite of the OS's colour scheme: dark while the OS is light, light while the OS is dark. It isn't the opposite of the OS's contrast setting, which it matches as `System` does, since whoever needs more contrast needs it in either scheme. Like `System`, it tracks both settings live, so flipping the OS scheme flips the application the other way immediately.
- **Random** — light or dark, chosen by an even coin flip on page load. The choice holds for the lifetime of that page; only a reload re-rolls it.
- **Inverse random** — the opposite of whatever `Random` resolved to. Both themes read the same per-page-load coin flip, so at any moment they are exact opposites of each other: switching between them in the Preferences modal flips the palette back and forth deterministically, without re-rolling.

Neither random theme responds to the OS settings, so neither is ever in high contrast.

The choice is persisted to `localStorage` and re-applied before the first paint on subsequent loads. For the random themes it is the _preference_ that persists, not the palette it produced — a reload keeps the setting and draws a fresh flip.

## Accessibility

UI elements should meet the WCAG 2 AA minimum contrast ratio thresholds (4.5:1 for normal text; 3:1 for large text, icons that act as controls, and the borders of form fields) in both the light and dark palettes so that users with low vision can read the interface without strain.

The high contrast palettes (see **Themes**) hold all text to the AAA threshold, 7:1, whatever its size, and including what the other palettes may fade: placeholders, finished agenda items, and controls that can't be used for now. Nothing is told by fading or a faint tint alone in them, so a disabled control, the current agenda item, and the viewer's own vote are each marked by a line too. The only exceptions are the sign-in buttons of providers, whose branding rules fix their colours.

Every focusable control shows keyboard focus the same way, in place of the browser's own indicator: an outline set slightly apart from the control, with at least 3:1 contrast against the page in every palette. It appears when focus arrives from the keyboard, and on a text field whenever it has focus, but not when a button is clicked. A selected state, such as a chosen poll option, is never shown by an outline alone, so focus can't be mistaken for a choice. The outline stays visible in the operating system's forced-colours (high-contrast) modes.

A disabled button, menu action, switch, or checkbox says why it can't be used. Pressing it, with a pointer, by touch, or from the keyboard, shows the reason beside it, pointing at it, and announces it to assistive technology. Hovering a disabled button shows the same words. So that everyone can press it, it still takes keyboard focus. It gives 1 reason: where several apply, the one that will outlast the others, so that nobody waits for something that won't be enough. A lost connection comes before any other reason, since the others may no longer be true of the meeting (see **Real-Time Updates**). The reason goes away when the user presses anything else, moves the focus, or presses Esc, which leaves open any dialog or menu that the control is in. It also goes away once the control can be used, but is shown for at least 1.5 seconds, since some controls are disabled only for a moment, unless the control is used, or becomes unavailable again, before then.

Keyboard focus isn't dropped when the control that has it goes away in the course of running a meeting. A button that pressing it disables keeps focus, so a chair using **Next speaker** by keyboard can press it again as soon as it is back. The switch for the agenda beside the queue keeps it as the meeting starts. Closing a toast, or using its button, returns focus to wherever it came from. So does a closed poll as it goes, by itself or otherwise, if focus is still in it. Following a link to another tab, or going back, moves focus to the start of that tab, or to the part of it that the link names, unless it is in the reason for a point of order, which goes along to the new tab (see **Points of Order**). Closing a form that was opened from a menu, such as the one for editing a queue entry, returns focus to the menu's button. Otherwise, focus moves to what took the control's place, such as the next entry in the queue as the one before it is called, or to the nearest part of the page that held it, such as the queue, the row of entry type buttons, the dialog, or the tab, so that the next press of Tab carries on from there. This includes when somebody else took the control away, as when a chair calls an entry, closes the queue, or concludes the meeting.

Any animations should be disabled when the user agent indicates that the user prefers reduced motion (i.e. the CSS `prefers-reduced-motion: reduce` media query matches).

Form fields with constraints (required text fields, the numeric estimate/capacity inputs with their min/max bounds, and the agenda-import URL) give **inline validation feedback**, but only _after_ the user has finished interacting with a field — never prematurely while typing or on first load. A field left invalid once the user moves on (e.g. a required name left empty, or a number outside its allowed range) is marked invalid, and a required field is marked valid once it is satisfied. The feedback clears the instant the value becomes valid. This visual state is mirrored to assistive technology (the field is marked invalid for screen readers at the same moment the styling appears), and submitting a form with an invalid field focuses the first offending field and shows the browser's native validation message.

## Real-Time Updates

All meeting state changes are broadcast to all connected participants in real time. This includes:

- Meeting title and chair list changes
- Agenda item and session additions, edits, deletions, and reordering, and changes to the agenda prologue and epilogue
- Queue additions, edits, deletions, reordering, and +1s, and the queue opening or closing
- Current speaker and current topic changes
- Points of order, as they are raised, written, edited, +1'd, and taken down
- Agenda item advancement, with the outgoing item's conclusion, and later changes to conclusions
- Poll state, options, and reactions
- Premium status (see **Admin Tools → Premium Users**)
- Pending poll requests (to chairs and the requester only; see **Polls → Poll Requests**)
- Log entries for significant meeting events

The navigation bar shows the connection status in words, after a coloured dot: **Live** while connected to the server, **Disconnected** once the connection is lost, and **Connecting…** before the first connection is made. This helps participants know whether they are seeing live state; the word, not the colour, carries the meaning. A participant whose network blocks WebSockets takes part as anyone else does, though connecting takes a little longer. While connected, the current number of active connections to the meeting follows the word in parentheses, as in "Live (12)". Where the navigation bar is short of room, only the dot and the number show (see **Navigation**). The number then stands for **Live**, as neither of the other states has one, and they always keep their words. The number counts every open connection, so a participant with the meeting open in 2 tabs counts twice. Hovering the status says what the number counts ("Connected — 12 active participant connections"), and screen readers read that description in place of the bare number. Changes of status are announced to screen readers; changes in the connection count are not. In presentation mode the status moves to the bottom of the screen (see **Presentation Mode**). Others are told that a participant is disconnected only while they wait for the participant to write the topic of an entry that they have just added (see **Entering the Queue**), or the reason for a point of order (see **Raising a Point of Order**).

While disconnected, the meeting can't be changed. Every control that would change it, or that opens a form or dialog to change it, is disabled, and says why as any disabled control does (see **Accessibility**): "You're disconnected. You can add this once the connection is back." The same goes for its keyboard shortcut. "Add this" becomes whatever the control does: "save this", "vote", or otherwise "do this". The connection isn't back, and the status doesn't say so, until the page shows the meeting as it now stands. Nothing pressed meanwhile happens later, once the connection is back, by when the meeting may have moved on, except that cancelling a new queue entry still takes it out of the queue, and cancelling a new point of order still takes it down.

- **What still works.** Whatever changes nothing in the meeting: the tabs, menus (though not the actions in them that change it), copying the queue or a poll's results, exporting, seeing who the chairs are, hiding and reopening a running poll, and the user's preferences.
- **Open forms and dialogs** stay open, with everything in them, and can be cancelled. Their submit buttons say why they can't be used, and can be used again once the connection is back. That includes the editor of a new queue entry, which keeps its place meanwhile (see **Entering the Queue**), and of a new point of order, which stays up (see **Raising a Point of Order**). The exception is **Save** for the conclusion of an item that a chair is ending, on phones, as it only returns to the dialog that ends the item. The field for adding a chair, which has no button, can still be typed in, and says below it why nobody can be added yet.
- **Dragging.** An entry that is being dragged as the connection drops returns to its place, and a toast says why.

If the deployed server version changes while a participant is in a meeting — for example after a redeploy — then as soon as their page has reconnected, a banner appears at the top of the meeting page reading "A new version of TCQ is available. Reloading in 10s…" with a countdown and an immediate "Reload now" button. The page reloads automatically after the countdown. The short grace period lets participants copy anything they were typing before the reload discards in-progress input. The check is scoped to the meeting page (the only surface that pins the participant to a specific server via a long-lived WebSocket); other pages reload when they next need a part of TCQ that the new version has replaced, such as the meeting page when a meeting is opened from the home page.

## Error Handling

- A link to a non-existent meeting shows a page for correcting it (see **Meetings → Joining a Meeting**). A meeting that an admin deletes while it is open gives way to the same page.
- Any other error that keeps a meeting from loading (e.g. having too many connections open; see **Limits**) is shown as a full-page error, giving the reason, with a link back to the home page. If the server can't load the meeting for the moment, the page says so and keeps trying, and shows the meeting once it can.
- Nobody is treated as signed out because the server failed to answer, for example while it restarts: a page that is loading keeps loading, one that is open stays as it is, and both keep asking until the server answers.
- If something in a meeting stops a tab from being displayed, the tab says so in place of its content, and the rest of the page keeps working. The tab recovers by itself once whatever stopped it has gone, for example because a chair edited it. If the whole page can't be displayed, it says "Something went wrong", with a **Reload** button.
- Non-fatal errors (e.g. "Only chairs can...", "The queue is closed") are shown as transient, dismissible toasts (see **Toasts**).
- A form that sends something the user typed (a new or edited agenda item, session, or queue entry, the reason for a point of order, the prologue or epilogue, a conclusion, a poll or poll request, the meeting's title, or a queue to restore) stays open, with everything in it, until the server accepts it, and submitting it again meanwhile does nothing. If the server refuses it, the user can correct it and send it again. The reason is shown as a toast, or, for a form in a dialog, above the dialog's buttons, where it stays until the form is sent again. If a look at another tab has closed the dialog for now (see **Dialogs → Writing on Phones**), it is shown both ways: at once in a toast, and in the dialog when it opens again. If no answer comes, because the connection was lost or 30 seconds have passed, the form stays open in the same way, with a message asking the user to check whether it went through before trying again. The same message, as a toast, tells them of a new queue entry, a saved topic, a point of order, a **Next speaker**, or its undo that gets no answer.

## Persistence

Meeting state is persisted and survives server restarts. Meetings are automatically deleted 90 days after anyone last interacted with them. Creating a meeting counts as an interaction, as does every change to it: adding, editing, removing, or reordering agenda items, sessions, and queue entries; giving or withdrawing a +1; raising, editing, or taking down a point of order; renaming the meeting; editing the chairs or the agenda prologue and epilogue; opening or closing the queue; advancing the speaker or the agenda; correcting, adding, or removing the conclusion of a finished agenda item; starting, stopping, or reacting to a poll; requesting a poll or withdrawing or dismissing a request; and importing an agenda. Opening, viewing, or leaving a meeting does not count, so a meeting that people only look at is still deleted 90 days after its last change. Once a meeting has concluded, its Log says on what day that will be (see **Log → Log Display**).

The meeting log is permanent: it cannot be edited or deleted during the meeting's lifetime, and undoing something adds to it rather than taking anything away.

## Limits

TCQ is a free service on a single small server, so it bounds what any single person or meeting can consume. Every limit sits well above what a real meeting needs.

### Rate Limits

Each signed-in user may perform these actions at most so often, counted over a rolling window. The last 2 can be done before signing in, so they are counted for each network address instead, and bind everyone. Admins are exempt from the others.

| Action                                                                            | Limit              | When exceeded                                                                                                                           |
| --------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Creating a meeting                                                                | 5 per 24 hours     | A toast saying how long until another can be created                                                                                    |
| Importing an agenda (URL and file imports share a single allowance)               | 15 per 24 hours    | The import's inline error, saying how long until the next import. Cancelled ones count too.                                             |
| Username autocomplete searches                                                    | 50 per minute      | Until the minute has passed, only people known to the meeting, and on GitHub the members of the searcher's organisations, are suggested |
| Actions in a meeting (adding, editing, reacting, and so on)                       | 40 per 10 seconds  | The action is dropped; a single toast per burst, or each refused form, says how long to wait                                            |
| Raising points of order in one meeting                                            | 10 per 5 minutes   | The point of order isn't raised, and a message says how long to wait                                                                    |
| Rewording points of order in one meeting, once they have a reason                 | 50 per 5 minutes   | The point of order isn't reworded, and a message says how long to wait                                                                  |
| Looking people up by username or account                                          | 100 per hour       | The name is recorded as typed, as for someone without an account                                                                        |
| Opening meetings that don't exist                                                 | 30 per 15 minutes  | No meeting opens for a while: the page says how long to wait, and opens the meeting once it can                                         |
| Opening meetings that nobody has had open in the last 10 minutes                  | 20 per hour        | The meeting doesn't open for a while: the page says how long to wait, and opens it once it can                                          |
| Starting a sign-in, per network address                                           | 500 per 15 minutes | A plain-text page saying how long to wait                                                                                               |
| Looking up meetings that don't exist (sign-in page and Join), per network address | 30 per 15 minutes  | No meeting can be looked up for a while: Join says how long to wait; the login page doesn't name the meeting, but still works           |

An action with a lot of text, such as saving a long prologue or restoring a queue, counts as 1 action for each 500 characters of it, up to 20.

A user may also have at most 20 connections to the server open at once, across all their tabs, windows, and devices; a further connection shows an error asking them to close some, and the page opens the meeting once they have. Admins are exempt.

### Sizes

Text fields stop accepting input at these lengths, in characters, and the server refuses anything longer:

| Field                               | Limit  |
| ----------------------------------- | ------ |
| Meeting title                       | 200    |
| Agenda item name                    | 2,500  |
| Session name                        | 300    |
| Queue topic, including saved topics | 1,500  |
| Reason for a point of order         | 1,500  |
| Poll topic                          | 750    |
| Poll option label                   | 200    |
| Agenda item conclusion              | 7,500  |
| Prologue and epilogue (each)        | 10,000 |
| Username or free-text name          | 200    |
| Agenda import URL                   | 500    |

In every field that supports markdown, formatting may nest at most 100 levels deep (a list inside another list is 2 levels deeper). A field may also have at most 1,500 formatting characters (`[`, `]`, `*`, `_`, `~`, `<`, `` ` ``, and `|`) and line breaks, at most 500 punctuation marks without a space between them, and no table or nested formatting that would be longer than 50,000 characters with every table cell and indentation written out. Real content comes nowhere near these limits: a prologue that is one table of links from end to end has about 1,250 formatting characters. An entry that exceeds one is refused with an error saying which.

An agenda item may have at most 15 presenters, and a poll at most 50 options. A user may keep at most 5 saved topics. An item's estimate and a session's capacity may each be at most 99,999 minutes. An agenda file may be at most 64 KB; a larger one is refused before it is uploaded. An agenda to import that breaks any of these limits is refused whole, naming the first entry at fault, before the chair is asked what to add from it. So is one at a URL whose entries come to more than 64 KB. The document at that URL may be at most 128 KB, and may take at most 10 seconds to fetch, and as long again to parse.

A queue that is restored, or saved with an agenda item, may be at most about 48 KB at once. A larger one is refused before it is sent.

### Per-Meeting Limits

These apply to everyone, admins included:

- **Chairs:** at most 60. Once a meeting has 60, the add-chair input is disabled.
- **Agenda:** at most 600 entries, items and sessions together. Once the agenda has 600, the controls for adding an item or session are disabled. More than there is room for can't be chosen from an agenda being imported, and a document with more than 600 entries can't be imported at all.
- **Queue:** at most 400 entries, and the same for each saved queue. A participant who isn't a chair may have at most 30 entries in the queue at once. At either limit, the entry type buttons are disabled.
- **Points of order:** at most 50 up at a time, and 1 for each person, chairs included. At either limit, the **Point of Order** button is disabled.
- **People:** at most 2,000 people recorded in a meeting by naming them as chairs or presenters, or as the authors of entries in a queue that is restored or saved with an agenda item. Joining a meeting is never refused.
- **Log:** at most 15,000 entries, or about 10 MB of text. Later events are not logged, and conclusions can no longer be edited.
- **Remaining queue:** the queue recorded in the log when the agenda advances lists at most 100 entries, followed by a line saying how many more there were.
- **+1s:** at most 1,000 at a time, counted across the queue, the queues saved with agenda items, the points of order that are up, and the speakers of the topic under discussion. Once a meeting holds that many, the 👍 buttons for giving one are disabled; withdrawing one still works.
- **Size:** once a meeting holds about 800 KB of content, actions that add content — renaming the meeting, adding or editing agenda items, sessions, queue entries, points of order, polls, the prologue or epilogue, giving a +1, saving a queue with an agenda item, adding a continuation, and recording or editing a conclusion — are refused with a message asking the chair to delete content to make room. Deleting, reordering, advancing (without a conclusion or a continuation), removing a conclusion or a saved queue, withdrawing a +1, and reacting to polls keep working, so the meeting can always continue and be cleaned up.

A refused action shows its reason as a toast, or, for an agenda that can't be imported, as the import's inline error. A refused form keeps what was typed in it, and one in a dialog shows the reason there (see **Error Handling**).
