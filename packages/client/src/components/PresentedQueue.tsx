/**
 * The speaker queue as presentation mode shows it, below the now card on the
 * presentation stage (see QueuePanel): the entries next to speak, drawn as
 * on the Queue tab but grown with the stage, with nothing to act on.
 *
 * It shows the head of the queue rather than all of it, at most
 * {@link PRESENTED_ENTRY_LIMIT} entries, under the same group headers as the
 * Queue tab's list. Each header counts its whole group, shown or not, and a
 * line below the list says how many entries aren't shown ("+ 2 more"), with
 * the connection status, which the hidden nav would otherwise carry, at its
 * other end.
 *
 * While no agenda item is current, the now card says where the meeting
 * stands, so an empty queue goes unmentioned, as it does on the Queue tab.
 *
 * An entry is shown whole or not at all. The now card above takes as much
 * height as its content needs (a topic line, a topic over 2 lines), as do
 * the entries (a topic that wraps), so on a crowded screen not every shown
 * entry fits. Those that would be cut off by the bottom of the list are
 * measured out and hidden instead, and counted among those not shown.
 */

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { QueueEntry, User, UserKey } from '@tcq/shared';
import { meetingNotRunningReason, userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { groupRuns } from '../lib/queueLayout.js';
import { ConnectionStatus } from './ConnectionStatus.js';
import { QueueGroupLabel } from './entryTypes.js';
import { QueueEntryRow } from './QueueEntryRow.js';

/**
 * The most queue entries presentation mode shows: enough for the room to
 * see who comes next, few enough that each can be read from the back.
 */
export const PRESENTED_ENTRY_LIMIT = 5;

interface PresentedQueueProps {
  /** The whole queue, in order. */
  entries: readonly QueueEntry[];
}

export function PresentedQueue({ entries }: PresentedQueueProps) {
  const { meeting, user, connected, activeConnections } = useMeetingState();
  const listRef = useRef<HTMLOListElement>(null);
  const viewerKey = user ? userKey(user) : null;

  const shown = useMemo(() => entries.slice(0, PRESENTED_ENTRY_LIMIT), [entries]);
  const fitting = useWholeRowsThatFit(listRef, shown);
  // The runs are of the whole queue, so that each header counts its whole
  // group; only those that start among the shown entries are drawn.
  const runs = groupRuns(entries.map((entry) => entry.type)).filter((run) => run.start < shown.length);
  const notShown = entries.length - fitting;

  const bottomLine = (
    <div className="flex shrink-0 items-center justify-between gap-4 pt-1 text-stone-600 dark:text-stone-300">
      <span>{notShown > 0 && `+ ${notShown} more`}</span>
      <ConnectionStatus connected={connected} activeConnections={activeConnections} />
    </div>
  );

  if (entries.length === 0 && meeting && meetingNotRunningReason(meeting.current)) {
    return <div className="flex min-h-0 flex-1 flex-col justify-end">{bottomLine}</div>;
  }

  return (
    <section aria-labelledby="queue-heading" className="flex min-h-0 flex-1 flex-col">
      <h2 id="queue-heading" className="sr-only">
        Speaker Queue
      </h2>
      {entries.length === 0 ? (
        <p className="flex-1 text-sm text-stone-600 italic dark:text-stone-300">The queue is empty.</p>
      ) : (
        <ol ref={listRef} aria-label="Queued speakers" className="min-h-0 flex-1 overflow-hidden">
          {runs.flatMap((run) => [
            // Like the Queue tab's, hidden from assistive technology, which
            // hears each entry's type with its topic instead.
            <li
              key={`${run.type}-${run.ordinal}`}
              aria-hidden="true"
              data-queue-group={run.type}
              className={run.start >= fitting ? 'invisible' : ''}
            >
              <QueueGroupLabel type={run.type} count={run.count} />
            </li>,
            ...shown
              .slice(run.start, run.start + run.count)
              .map((entry, offset) => (
                <PresentedRow
                  key={entry.id}
                  entry={entry}
                  index={run.start + offset}
                  hidden={run.start + offset >= fitting}
                  users={meeting?.users ?? {}}
                  viewerKey={viewerKey}
                />
              )),
          ])}
        </ol>
      )}
      {bottomLine}
    </section>
  );
}

interface PresentedRowProps {
  entry: QueueEntry;
  /** The entry's place in the queue, from 0. */
  index: number;
  /** Whether the row is hidden for not fitting whole in the list (see `useWholeRowsThatFit`). */
  hidden: boolean;
  /** The meeting's user records, to draw the entry's author and its +1s. */
  users: Record<UserKey, User>;
  /** The viewer; null when no one is signed in. */
  viewerKey: UserKey | null;
}

/**
 * A queue entry drawn as on the Queue tab (see QueueEntryRow), but without
 * its drag handle, actions menu, or +1 toggle, so that its +1s are only a
 * record.
 */
function PresentedRow({ entry, index, hidden, users, viewerKey }: PresentedRowProps) {
  return (
    <li
      data-presented-row
      // Kept in the layout, so that measuring which rows fit still finds it
      // where it would be. A `flow-root`, so that its height takes in the
      // margins of the row inside it (a Point of Order's, a premium
      // border's), which the measuring counts.
      aria-hidden={hidden || undefined}
      className={`flow-root ${hidden ? 'invisible' : ''}`}
    >
      <QueueEntryRow
        entry={entry}
        index={index}
        users={users}
        isOwnEntry={viewerKey !== null && entry.userId === viewerKey}
        viewerKey={viewerKey}
      />
    </li>
  );
}

/**
 * How many of the list's rows (its `[data-presented-row]` items, in order)
 * fit inside it whole: those before the first whose bottom edge falls below
 * the list's. Measured once the rows are laid out, again whenever the list
 * changes size (as when the now card above grows), and again when the rows
 * do, which `rows` stands for. Rows past those that fit must keep their
 * place in the layout, hidden rather than removed, so that measuring them
 * again finds them where they would be.
 *
 * Without layout (as in jsdom, which measures everything as 0) every row
 * fits.
 */
function useWholeRowsThatFit(listRef: RefObject<HTMLOListElement | null>, rows: readonly unknown[]): number {
  const [fitting, setFitting] = useState(rows.length);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const bottom = list.getBoundingClientRect().bottom;
      const items = list.querySelectorAll('[data-presented-row]');
      let count = 0;
      // Half a pixel of slack for subpixel layout.
      while (count < items.length && items[count].getBoundingClientRect().bottom <= bottom + 0.5) count++;
      setFitting(count);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [listRef, rows]);

  return Math.min(fitting, rows.length);
}
