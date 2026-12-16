/**
 * A queue entry as the Queue tab draws it: its position number, then its
 * topic, with its EOM label, over its author and any +1s. It sits on the
 * list's alternating backgrounds, with the viewer's own entries marked by a
 * teal edge and a premium author's by a glow.
 *
 * The Queue tab's sortable list adds the drag handle, the actions menu, and
 * the +1 toggle. Presentation mode draws each entry on a single line instead
 * (see PresentedQueue), in the same colours (see `queueRowColours`).
 */

import type { ReactNode } from 'react';
import type { QueueEntry, User, UserKey } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS } from '@tcq/shared';
import { liftedRow, queueRowColours, rowLine } from '../lib/rowStyles.js';
import { spacing } from '../lib/spacing.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { TypingDots } from './TypingDots.js';
import { UserBadge } from './UserBadge.js';

interface QueueEntryRowProps {
  entry: QueueEntry;
  /** The entry's place in the queue, from 0. */
  index: number;
  /** The meeting's user records, to draw the entry's author and its +1s. */
  users: Record<UserKey, User>;
  /** Whether the viewer wrote the entry, which marks it out. */
  isOwnEntry: boolean;
  /** The viewer, whose own +1 leads the supporters' avatars; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** Give or withdraw the viewer's +1; without it, the +1s are only a record. */
  onToggleSupport?: (supported: boolean) => void;
  /** The topic as plain text, for the +1 toggle's label. */
  plainTopic?: string;
  /** Whether the meeting holds as many +1s as it can (see `EomSupport`). */
  atSupportLimit?: boolean;
  /** Raise the row above the list, as while it is dragged. */
  lifted?: boolean;
  /** Before the number: the drag handle. */
  leading?: ReactNode;
  /** At the end of the row: the actions menu, and the type a dragged entry would take. */
  trailing?: ReactNode;
  /** In place of the topic and author: the editor, while the entry is edited. */
  children?: ReactNode;
}

export function QueueEntryRow({
  entry,
  index,
  users,
  isOwnEntry,
  viewerKey,
  onToggleSupport,
  plainTopic,
  atSupportLimit = false,
  lifted = false,
  leading,
  trailing,
  children,
}: QueueEntryRowProps) {
  const author = users[entry.userId];

  // The flag is server-stamped on the user record at broadcast time (omitted
  // when false), so its absence means a regular user.
  const isPremium = !!author?.isPremium;

  return (
    // The glow's frame, which is there for every author, as React would otherwise
    // draw the row afresh when they are given premium, or lose it, and so close a
    // menu that is open in it.
    <div className={isPremium ? 'premium-border my-1' : ''}>
      <div
        className={`flex items-center gap-2 pb-2 pt-1 px-2 rounded-control ${
          lifted
            ? `bg-white dark:bg-stone-800 ${liftedRow}`
            : `${queueRowColours(index)} ${rowLine} contrast-more:rounded-none`
        } ${isOwnEntry ? 'left-edge-own pl-2.75' : ''}`}
      >
        {leading}

        <span className="text-lg font-semibold text-body tabular-nums min-w-6 text-center select-none">
          {index + 1}
        </span>

        {children ?? (
          <div className="flex-1 min-w-0">
            {/* Sighted users read the type from the group's header, which is
                hidden from assistive technology; this reads it out instead. */}
            <span className="sr-only">{QUEUE_ENTRY_LABELS[entry.type]}: </span>
            {entry.pending ? (
              <TypingDots disconnected={entry.disconnected} />
            ) : (
              <>
                {entry.eom && <EomPill className="mr-1.5" />}
                <InlineMarkdown className="text-title">{entry.topic}</InlineMarkdown>
              </>
            )}

            <div className="text-sm text-body">
              <UserBadge user={author} size={spacing(4)} />
              {entry.eom && !entry.pending && (
                <EomSupport
                  className="ml-1.5"
                  supporters={entry.supporters}
                  users={users}
                  viewerKey={viewerKey}
                  onToggle={onToggleSupport}
                  topic={plainTopic}
                  atSupportLimit={atSupportLimit}
                  avatarSize={spacing(4.5)}
                />
              )}
            </div>
          </div>
        )}

        {trailing}
      </div>
    </div>
  );
}
