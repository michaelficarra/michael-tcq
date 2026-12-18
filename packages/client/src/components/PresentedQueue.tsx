/**
 * The speaker queue as presentation mode shows it, below the now card on the
 * presentation stage (see MeetingBody): the head of the queue, as many
 * entries as there is room for, with nothing to act on.
 *
 * Each entry takes a single line, so that as many fit as can, and starts with
 * its author's name, as people look here to see when they speak. Its type is
 * an icon, in place of the Queue tab's group headers. A line below the list
 * says how many entries aren't shown ("+ 2 more").
 *
 * While no agenda item is current, the now card says where the meeting
 * stands, so an empty queue goes unmentioned, as it does on the Queue tab.
 *
 * An entry is shown whole or not at all. The now card above takes as much
 * height as its content needs (a topic line, a topic over 2 lines), and
 * screens differ in shape, so the entries are laid out and measured to see
 * which fit. The rest are hidden, and counted among those not shown.
 */

import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { QueueEntry, User, UserKey } from '@tcq/shared';
import { meetingNotRunningReason, QUEUE_ENTRY_LABELS, userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { queuedEntries } from '../lib/queueLayout.js';
import { queueRowColours, rowLine } from '../lib/rowStyles.js';
import { spacing } from '../lib/spacing.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { EntryTypeIcon } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { PresentedBottomLine } from './PresentedStage.js';
import { TypingDots } from './TypingDots.js';
import { UserAvatar, UserName } from './UserBadge.js';
import { emptyText } from './ui/textStyles.js';

interface PresentedQueueProps {
  /** Draw the entries for a phone's width. */
  phone?: boolean;
}

export function PresentedQueue({ phone = false }: PresentedQueueProps) {
  const { meeting, user } = useMeetingState();
  const listRef = useRef<HTMLOListElement>(null);
  const viewerKey = user ? userKey(user) : null;

  const queue = meeting?.queue;
  const entries = useMemo(() => (queue ? queuedEntries(queue) : []), [queue]);
  const fitting = useWholeRowsThatFit(listRef, entries);
  const notShown = entries.length - fitting;

  const bottomLine = <PresentedBottomLine>{notShown > 0 && `+ ${notShown} more`}</PresentedBottomLine>;

  if (entries.length === 0 && meeting && meetingNotRunningReason(meeting.current)) {
    return <div className="flex min-h-0 flex-1 flex-col justify-end">{bottomLine}</div>;
  }

  return (
    <section aria-labelledby="queue-heading" className="flex min-h-0 flex-1 flex-col">
      <h2 id="queue-heading" className="sr-only">
        Speaker queue
      </h2>
      {entries.length === 0 ? (
        <p className={`flex-1 ${emptyText}`}>The queue is empty.</p>
      ) : (
        <ol ref={listRef} aria-label="Queued speakers" className="min-h-0 flex-1 overflow-hidden">
          {entries.map((entry, index) => (
            <PresentedRow
              key={entry.id}
              entry={entry}
              index={index}
              hidden={index >= fitting}
              users={meeting?.users ?? {}}
              viewerKey={viewerKey}
              phone={phone}
            />
          ))}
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
  phone: boolean;
}

/**
 * A queue entry on a single line: its position number, the icon of its type,
 * its author's avatar and name, and its topic, with its EOM label and any +1s,
 * which are only a record here. The row is as tall whatever it holds, and the
 * topics of every row start at the same place. A name or topic that is too
 * long for its place is cut short, and the author's organisation is left out.
 * A phone has less room for the name, and counts the +1s rather than drawing
 * who gave them, so that they leave some of it to the topic.
 *
 * Coloured and marked as the same entry is on the Queue tab (see
 * QueueEntryRow).
 */
function PresentedRow({ entry, index, hidden, users, viewerKey, phone }: PresentedRowProps) {
  // Typed as always present, but a meeting may lack somebody it refers to.
  const author: User | undefined = users[entry.userId];
  const isPremium = !!author?.isPremium;
  const isOwnEntry = viewerKey !== null && entry.userId === viewerKey;

  return (
    <li
      data-presented-row
      // Kept in the layout, so that measuring which rows fit still finds it
      // where it would be.
      aria-hidden={hidden || undefined}
      className={`${hidden ? 'invisible' : ''} ${isPremium ? 'premium-border' : ''}`}
    >
      <div
        className={`flex h-9 items-center gap-3 max-sm:gap-2 rounded-control contrast-more:rounded-none px-2 ${rowLine} ${queueRowColours(index)} ${
          isOwnEntry ? 'left-edge-own' : ''
        }`}
      >
        <span className="min-w-6 text-center font-semibold text-body tabular-nums select-none">{index + 1}</span>
        <EntryTypeIcon type={entry.type} className="h-4 w-4" />
        <span className="sr-only">{QUEUE_ENTRY_LABELS[entry.type]}: </span>

        <div className="flex w-56 shrink-0 items-center gap-2 max-sm:w-40">
          <UserAvatar user={author} size={spacing(5)} />
          <UserName
            user={author}
            markSize={spacing(5)}
            showOrganisation={false}
            cutShort
            className="font-semibold text-strong"
          />
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-title">
          {entry.pending ? (
            <TypingDots disconnected={entry.disconnected} />
          ) : (
            <>
              {entry.eom && <EomPill />}
              <InlineMarkdown className="truncate">{entry.topic}</InlineMarkdown>
              {entry.eom && (
                <EomSupport
                  countOnly={phone}
                  // The count has padding of its own, for the button that it is elsewhere.
                  className={phone ? '-mx-1.5 shrink-0' : 'shrink-0'}
                  supporters={entry.supporters}
                  users={users}
                  viewerKey={viewerKey}
                  avatarSize={spacing(4.5)}
                  pressable={false}
                />
              )}
            </>
          )}
        </div>
      </div>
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
