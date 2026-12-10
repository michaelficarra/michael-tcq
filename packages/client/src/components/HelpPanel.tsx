/**
 * Help tab panel — explains how TCQ works for participants and (optionally) chairs.
 *
 * When `showChairHelp` is true, additional sections covering chair-only features
 * are displayed. The home page always passes true (since the reader may be about
 * to chair a meeting); the meeting page passes the result of `useIsChair()`.
 */

import { EomPill } from './EomPill.js';

export function HelpPanel({ showChairHelp, hidden = false }: { showChairHelp: boolean; hidden?: boolean }) {
  // When hidden (not the active tab), render only the empty tabpanel shell —
  // the stable DOM root is enough to avoid tab-switch mount/unmount races
  // without paying the cost of rendering the full help tree.
  if (hidden) {
    return <div id="panel-help" role="tabpanel" aria-label="Help" hidden className="p-4 sm:p-6 max-w-3xl mx-auto" />;
  }

  return (
    <div id="panel-help" role="tabpanel" aria-label="Help" className="p-4 sm:p-6 max-w-3xl mx-auto">
      <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-4">How to Use TCQ</h2>

      <p className="text-stone-600 dark:text-stone-400 mb-6">
        TCQ is a discussion queue for agenda-driven meetings. It helps structure conversation by letting participants
        line up to speak, organised by topic type and priority, while chairs control the flow of the meeting. All
        changes are synced in real time — there's no need to refresh the page.
      </p>

      {/* ------------------------------------------------------------------ */}
      {/*  For Everyone                                                       */}
      {/* ------------------------------------------------------------------ */}

      <section className="mb-8">
        {showChairHelp && (
          <h3 className="text-base font-semibold text-stone-800 dark:text-stone-200 mb-3 border-b border-stone-200 dark:border-stone-700 pb-1">
            For Everyone
          </h3>
        )}

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Joining a Meeting</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          Follow a link to the meeting, scan its QR code, or paste its link or ID into the field at the top of the home
          page and click <strong>Join</strong>. To return to a meeting you've been part of, choose it on the home page
          under <strong>Live now</strong> or <strong>Recent</strong>. Once joined, you'll see the meeting's agenda and
          speaker queue in real time. The navigation bar shows your connection status: <strong>Live</strong> while
          you're connected, followed by the number of connections to the meeting in parentheses, or{' '}
          <strong>Disconnected</strong> if the connection is lost and what you see may be out of date.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Inviting People</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          Choose <strong>Share</strong> from the menu (☰), or from <strong>More</strong> on a phone, to see the
          meeting's link, with a button to copy it, a QR code that people in the room can scan with their phones, and
          the meeting ID.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Reading the Agenda</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          The <strong>Agenda</strong> tab lists the meeting's items in order. The item being discussed right now is
          highlighted and labelled <strong>Now</strong>, and already-covered items are dimmed.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">The Queue</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          The card at the top of the <strong>Queue</strong> tab shows what is happening now: the current agenda item,
          with a bar measuring its time against its estimate; who is speaking, in what role, and for how long; the topic
          they are responding to; and who is up next.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          To join the speaker queue, click one of the entry type buttons along the bottom of the screen, which stay
          there on every tab. You'll be added immediately with a placeholder topic, and the <strong>Queue</strong> tab
          opens with the topic field ready for editing, so you can type a more specific description. If you change your
          mind, press <strong>Cancel</strong> or the{' '}
          <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
            Escape
          </kbd>{' '}
          key before changing the topic to remove the entry.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          There are four entry types, listed from highest to lowest priority:
        </p>
        <ul className="text-sm text-stone-600 dark:text-stone-400 ml-4 mb-3 space-y-1 list-disc">
          <li>
            <strong className="text-red-700 dark:text-red-400">Point of Order</strong> — for procedural matters that
            need immediate attention (e.g. "the notes document isn't working", "remote attendees cannot hear the
            presenter"). Use sparingly.
          </li>
          <li>
            <strong className="text-green-700 dark:text-green-400">Clarifying Question</strong> — for brief factual
            questions about what was just said. Not for expressing opinions or raising new discussion points.
          </li>
          <li>
            <strong className="text-cyan-700 dark:text-cyan-400">Reply</strong> — to respond directly to the current
            topic being discussed. Only available when there is an active topic; hover the button to see which topic
            you'd be replying to. Use this to stay on-topic rather than raising a new thread.
          </li>
          <li>
            <strong className="text-blue-700 dark:text-blue-400">New Topic</strong> — to raise a new line of discussion.
            This has the lowest priority, so points of order, questions, and replies will be addressed first.
          </li>
        </ul>

        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          The queue lists entries under a header for each type, in this order, with the number of entries of that type.
          Your own entries are marked with a teal left border so you can spot them quickly. Point-of-order entries are
          highlighted with a red border and background to reflect their urgency. A chair may close the queue at any time
          to stop accepting new entries — when this happens, a notice saying so takes the place of the entry type
          buttons. You will be able to add entries again once the chair reopens the queue or advances to the next agenda
          item.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          If you want something on the record but don't need to speak, end your topic with <strong>EOM</strong> (end of
          message), as in "+1 for Stage 1 (EOM)". TCQ replaces the marker with an <EomPill /> label so the chair knows
          to read your topic out and move on. Edit the entry and delete "(EOM)" if you change your mind. If someone
          else's EOM entry already says what you would, press 👍 beside their name to +1 it rather than queuing the same
          thing; your avatar joins the others who agree. Editing an entry's text clears its +1s.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
          While no agenda item is being discussed — before the meeting starts, and once it has concluded —{' '}
          <strong>Point of Order</strong> is the only entry type available, since there is nothing yet to discuss. A
          notice saying why takes the place of the other buttons until a chair starts the meeting or moves on to the
          next agenda item.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          You can <strong>edit</strong> or <strong>delete</strong> your own queue entries at any time, from the ⋯ button
          at the end of each entry. You can also drag your own entries <em>downward</em> to defer your position in the
          queue (e.g. to let someone else speak first). Queue topics support basic markdown: <strong>**bold**</strong>,{' '}
          <em>*italic*</em>,{' '}
          <code className="bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 px-1 rounded text-[0.9em]">
            ~~strikethrough~~
          </code>
          ,{' '}
          <code className="bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 px-1 rounded text-[0.9em]">
            `code`
          </code>
          , and{' '}
          <code className="bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 px-1 rounded text-[0.9em]">
            [links](url)
          </code>
          . Wherever TCQ shows text that people have written, a date and time written with its time zone, such as{' '}
          <code className="bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 px-1 rounded text-[0.9em]">
            2026-12-08T10:00[America/New_York]
          </code>{' '}
          or{' '}
          <code className="bg-stone-100 dark:bg-stone-800 text-stone-800 dark:text-stone-200 px-1 rounded text-[0.9em]">
            2026-12-08T15:00Z
          </code>
          , appears in each reader's own time zone.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Polls</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          When a chair starts a poll, its options appear in a list, each with how many people chose it and a bar
          comparing that with the most popular option. Click an option to indicate your sentiment — click it again to
          remove your reaction. Depending on how the chair configured the poll, you may be able to select multiple
          options or only one. Hover over an option to see who chose it.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          To follow the speaker and the queue while a poll runs, click <strong>Hide</strong>. Click{' '}
          <strong>Vote</strong> at the end of the current agenda item&rsquo;s line to bring the poll back. On a phone,
          the poll rises from the bottom of the screen, whichever tab is open: swipe it down to hide it, and tap or
          swipe up the bar along the bottom to bring it back.
        </p>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          You can also propose a poll: click <strong>Request Poll</strong> beside the current agenda item, set up the
          topic and options, and submit. Only you and the chairs can see your request. A chair reviews it, may edit it,
          and either starts it or dismisses it. Your request is listed below the card at the top of the Queue tab: use{' '}
          <strong>Edit</strong> to revise it, or <strong>Withdraw</strong> to remove it. Sending a new request replaces
          your earlier one, and requests are cleared when the agenda moves on.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Meeting Log</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          The <strong>Log</strong> tab holds the meeting's minutes, with the latest agenda item first. Each item shows
          the times it ran between in your local time zone (hover over one for the full date), its conclusion, who spoke
          on each topic (with replies and clarifying questions nested under their topic), and poll results. Click{' '}
          <strong>Export</strong> to download a Markdown transcript of the meeting, including a participant summary
          sorted by total speaking time.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Presentation Mode</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          Press{' '}
          <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
            f
          </kbd>{' '}
          to enter presentation mode — a fullscreen view with all controls hidden, for projecting the meeting. On the
          Queue tab it shows what is happening now, the head of the queue, and any running poll in type sized for the
          screen, so the room can read them. Press{' '}
          <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
            f
          </kbd>{' '}
          again or{' '}
          <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
            Escape
          </kbd>{' '}
          to exit.
        </p>

        <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Keyboard Shortcuts</h4>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
          Press{' '}
          <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
            ?
          </kbd>{' '}
          at any time to see all available keyboard shortcuts, including keys for entering the queue and switching tabs.
          The queue's buttons also show their keys. Shortcuts can also be disabled from the same dialogue.
        </p>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/*  For Chairs (conditional)                                           */}
      {/* ------------------------------------------------------------------ */}

      {showChairHelp && (
        <section className="mb-8">
          <h3 className="text-base font-semibold text-stone-800 dark:text-stone-200 mb-3 border-b border-stone-200 dark:border-stone-700 pb-1">
            For Chairs
          </h3>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Creating a Meeting</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            On the home page, click <strong>New meeting</strong>, optionally give the meeting a title (otherwise its ID
            serves as one), then click <strong>Start meeting</strong>. Invite participants with <strong>Share</strong>{' '}
            in the menu (☰), or in <strong>More</strong> on a phone. You'll be the initial chair. Click the title in
            the navigation bar to rename the meeting at any time. On the <strong>Agenda</strong> tab, click{' '}
            <strong>Manage</strong> beside the chairs to add or remove other chairs (but not yourself).
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Managing the Agenda</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            On the <strong>Agenda</strong> tab, click <strong>Add item</strong> below the agenda to add an item at the
            end, or choose <strong>Add item below</strong> from a row's <strong>⋯</strong> menu to add one there. Each
            item has a name, zero or more presenters, and an optional time estimate in minutes. Drag rows to reorder
            them. Each row's <strong>⋯</strong> menu edits, moves, or deletes it, or adds an item or session just below
            it. Agenda item names support basic inline markdown (bold, italic, strikethrough, code, and links).
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            When an agenda item is completed, its estimate is automatically replaced with the actual duration it took,
            so the agenda reflects real time spent as the meeting progresses. Durations are shown to the nearest minute,
            but session totals add up the exact times, so rounding never makes a session look fuller than it is.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            The <strong>▾</strong> menu beside <strong>Add item</strong> can <strong>import an agenda</strong> from a
            URL to a markdown document (e.g. a TC39 meeting agenda on GitHub) or from a local <code>.json</code> file,
            and the <strong>Export</strong> button beside the chairs <strong>exports</strong> the current agenda to a
            JSON file you can re-import. While the agenda is empty, as it is in a new meeting, both imports sit beside{' '}
            <strong>Add an item</strong> under <strong>Start the agenda</strong> instead. Imports append to the existing
            agenda. URL import can optionally slot each imported item into the first session with enough remaining
            capacity (existing entries are not reordered); file import always appends in source order. The markdown
            parser extracts items from both numbered lists and markdown tables; the JSON file format is a flat array of
            sessions (each with a capacity) and topics (each with optional presenters and a duration).
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Grouping Items into Sessions</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            Choose <strong>Add session</strong> from the <strong>▾</strong> menu beside <strong>Add item</strong> (or{' '}
            <strong>+ Session</strong> while the agenda is empty), or <strong>Add session below</strong> from a row's{' '}
            <strong>⋯</strong> menu, to add a named time block — for example, "Tuesday morning" with a 90&#8239;minute
            capacity. Sessions are interleaved with agenda items in the same list and can be dragged to reorder like
            items. A session visually groups the contiguous run of agenda items that follows it (stopping at the next
            session header): items whose cumulative durations fit within the session's capacity are indented beneath it.
            Items without a duration count as 0&#8239;minutes.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            Each session header shows how much of its capacity remains — for example, "40m remaining of 1h 30m" — over a
            bar with a piece for each item that fits. If the run below it exceeds the capacity, the header says by how
            much, in red ("1h 15m over 2h"), the bar ends in striped red where the first item that doesn't fit begins,
            and the durations of the items that don't fit turn red — useful for spotting over-scheduled blocks at a
            glance. Once the meeting has moved past a session, its header gives just the time it took.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Deleting a session does <strong>not</strong> delete its agenda items — only the header is removed. Moving a
            session doesn't move the items beneath it either; containment is recomputed from the session's new position.
            Sessions are display-only: <strong>Next Agenda Item</strong> skips over session headers and only lands on
            actual items.
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Running the Meeting</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            Every chair action is in the dock along the bottom of the screen, which stays there on every tab, however
            long the queue grows, so you can run the meeting from any tab. In a narrow window,{' '}
            <strong>Create Poll</strong> and the <strong>Queue</strong> menu fold into a <strong>⋯</strong> menu. On a
            phone, the dock is just the main action, and the <strong>⋯</strong> menu holding the rest.
          </p>
          <ol className="text-sm text-stone-600 dark:text-stone-400 ml-4 mb-3 space-y-1 list-decimal">
            <li>
              Click <strong>Start Meeting</strong> to advance to the first agenda item. The item's first presenter, if
              any, becomes the current speaker; if the item has no presenters, the floor is left open.
            </li>
            <li>
              As participants enter the queue, click <strong>Next Speaker</strong> to advance through them. With it, the
              dock shows who it will call next. The queue automatically orders entries by priority.
            </li>
            <li>
              When discussion on an item is complete, click <strong>Next Agenda Item</strong> to move on. A confirmation
              dialog names the item ending and the one starting, with their presenters, and opens with a focused
              textarea for recording a free-form conclusion for the outgoing item (Ctrl/Cmd+Enter submits without
              leaving the keyboard). If the queue is non-empty, the dialog also warns how many entries will be cleared,
              with a <strong>Copy Queue</strong> button to keep a copy first. Click <strong>Advance</strong> to confirm;
              the next item's first presenter, if any, becomes the speaker. Any remaining queue entries are recorded in
              the meeting log, so you can restore them later if the agenda item is revisited. On the final agenda item
              the same button is labelled <strong>Conclude meeting</strong>— clicking it opens the same dialog so a
              conclusion can still be recorded for the last item; after you confirm with{' '}
              <strong>Conclude meeting</strong>, the queue tab shows "Meeting concluded". Adding a new agenda item from
              the Agenda tab while concluded auto-activates it, so you can reopen the meeting without clicking Start
              Meeting again.
            </li>
          </ol>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            The <strong>Next Speaker</strong> button (and the{' '}
            <kbd className="bg-stone-100 dark:bg-stone-800 border border-stone-300 dark:border-stone-600 rounded px-1.5 py-0.5 font-mono text-xs">
              s
            </kbd>{' '}
            keyboard shortcut) is briefly disabled after each use to prevent accidental double-advancement. It is also
            disabled for a longer period when another chair advances the speaker, giving you time to see who is now
            speaking before advancing again.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            You can drag queue entries to reorder them manually. An entry takes the type of the group it's dropped into,
            and which side of a group header you drop it on decides which group that is: a New Topic dropped just above
            the New Topics header, after the Replies, becomes a Reply, and just below it stays a New Topic. While you
            drag, the entry shows the type it would take. From any entry's ⋯ button you can also change it to any type,
            which moves it as little as it must to keep the queue in priority order, and edit or delete it.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Count-up timers are shown for the current agenda item, current topic, and current speaker. When the agenda
            item has an estimate, a bar beside its timer fills towards it, and the bar and timer turn red once the
            estimate is exceeded.
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Copy and Restore Queue</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            The dock's <strong>Queue</strong> menu (<strong>⋯</strong> on a phone) holds <strong>Copy Queue</strong> and{' '}
            <strong>Restore Queue</strong>.
          </p>
          <ul className="text-sm text-stone-600 dark:text-stone-400 ml-4 mb-3 space-y-1 list-disc">
            <li>
              <strong>Copy Queue</strong> copies the queue to your clipboard in a text format (one entry per line,
              including the author's username), and shows a brief confirmation above the menu's button.
            </li>
            <li>
              <strong>Restore Queue</strong> opens the <strong>Queue</strong> tab, where you can paste entries in the
              same format to bulk-add them. Entries that include a username in parentheses are added as that user,
              preserving the original author.
            </li>
          </ul>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Closing the Queue</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">
            Use <strong>Close Queue</strong> in the dock's <strong>Queue</strong> menu (<strong>⋯</strong> on a phone)
            to prevent participants from adding new entries. The menu's button shows when the queue is closed. When the
            queue is closed:
          </p>
          <ul className="text-sm text-stone-600 dark:text-stone-400 ml-4 mb-2 space-y-1 list-disc">
            <li>
              Participants see a notice that the queue is closed in place of their entry type buttons, and keyboard
              shortcuts for adding entries are blocked.
            </li>
            <li>
              Participants can still raise a <strong>Point of Order</strong> — procedural interruptions are always
              permitted, even when the queue is closed.
            </li>
            <li>
              Chairs can still add entries — both directly and via <strong>Restore Queue</strong>.
            </li>
            <li>Existing entries remain in the queue and can still be edited, reordered, or removed.</li>
          </ul>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            The queue is closed by default before the meeting starts. It automatically reopens when advancing to a new
            agenda item. Choose <strong>Open Queue</strong> from the same menu to reopen it manually at any time.
          </p>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Separately, while no agenda item is current — before the meeting has started, and after it has concluded — a{' '}
            <strong>Point of Order</strong> is the only entry anyone can add. There is no topic under discussion, so New
            Topic, Clarifying Question, and Reply are unavailable to chairs and participants alike, even with the queue
            open. <strong>Restore Queue</strong> is unavailable in those states too, since a restored queue only makes
            sense against the agenda item it was captured from.
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Polls</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-2">To gauge the room's sentiment on a topic:</p>
          <ol className="text-sm text-stone-600 dark:text-stone-400 ml-4 mb-3 space-y-1 list-decimal">
            <li>
              Click <strong>Create Poll</strong> in the dock.
            </li>
            <li>
              A setup form appears where you can optionally enter a topic for the poll. It includes default response
              options that you can add, remove, or customise (each has an emoji and a label). You can also choose
              whether participants may select multiple options or only one.
            </li>
            <li>
              Click <strong>Start Poll</strong>. All participants see the poll's options and can respond. To call
              speakers while it runs, click <strong>Hide</strong>; <strong>Vote</strong>, beside the agenda item, brings
              it back.
            </li>
            <li>
              Click <strong>Copy Results</strong> to copy a summary to your clipboard; a brief confirmation appears
              above the button.
            </li>
            <li>
              Click <strong>Stop Poll</strong> when done. The results will be recorded in the meeting log.
            </li>
          </ol>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Participants can also <strong>request</strong> a poll. Pending requests appear in a{' '}
            <strong>Poll Requests</strong> list under the agenda item. Click <strong>Review</strong> on one to open it
            in the poll setup form, edit it if needed, then click <strong>Approve &amp; Start Poll</strong> (the log
            notes who requested it) or <strong>Dismiss request</strong>. To drop a request without opening it, click its{' '}
            <strong>Dismiss</strong>. A running poll must be stopped before a request can be approved. Requests are
            cleared when you advance to the next agenda item.
          </p>

          <h4 className="font-medium text-stone-700 dark:text-stone-300 mt-4 mb-1">Meeting Retention</h4>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-3">
            Meetings are automatically deleted 90 days after anyone last interacted with them. Every change resets the
            clock — editing the agenda or chairs, adding or removing queue entries, advancing the agenda or speaker,
            running or reacting to polls, and importing an agenda — so a meeting that's still in active use will not be
            removed. Simply opening or viewing a meeting doesn't count. For meetings nobody has changed since they were
            created, the 90&#8239;days run from creation, so abandoned meetings don't sit around forever. If you need a
            permanent record of a meeting, export the transcript from the <strong>Log</strong> tab before the retention
            window elapses.
          </p>
        </section>
      )}
    </div>
  );
}
