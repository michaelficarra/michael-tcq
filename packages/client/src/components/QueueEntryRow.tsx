/**
 * A queue entry as the Queue tab draws it: its position number, then its
 * topic, with its EOM label, over its author and any +1s. It sits on the
 * list's alternating backgrounds, a Point of Order's tinted and bordered in
 * red, with the viewer's own entries marked by a teal edge and a premium
 * author's by a gradient border.
 *
 * Shared by the Queue tab's sortable list, which adds the drag handle, the
 * actions menu, and the +1 toggle, and by presentation mode's list
 * (PresentedQueue), which draws the entries with nothing to act on. Its
 * avatars are sized on the spacing scale, so on the presentation stage the
 * whole row grows with the screen (see `.tcq-stage` in index.css).
 */

import type { ReactNode } from 'react';
import type { QueueEntry, User, UserKey } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS } from '@tcq/shared';
import { liftedRow } from '../lib/rowStyles.js';
import { spacing } from '../lib/spacing.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { InlineMarkdown } from './InlineMarkdown.js';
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

  // A premium author's entry has an animated gradient border, drawn by a
  // wrapper <div> around the row's <div>, which keeps the visual classes
  // (background, borders, padding), so that the gradient on the wrapper's
  // pseudo-elements peeks out through its padding instead of being masked by
  // the row's own background. For this to work the row's background must be
  // fully opaque, so the Point of Order tint is solid in dark mode for
  // premium entries (the zebra striping is opaque anyway). The flag is
  // server-stamped on the user record at broadcast time (omitted when
  // false), so its absence means a regular user.
  const isPremium = !!author?.isPremium;
  const pointOfOrderBg = isPremium ? 'bg-red-50 dark:bg-red-900' : 'bg-red-50 dark:bg-red-900/30';

  const row = (
    <div
      className={`flex items-center gap-2 pb-2 pt-1 px-2 rounded-sm ${
        lifted
          ? `bg-white dark:bg-stone-800 ${liftedRow}`
          : entry.type === 'point-of-order'
            ? `${pointOfOrderBg} border border-red-300 dark:border-red-700 mb-2`
            : `border-b border-stone-100 dark:border-stone-700 ${index % 2 === 0 ? 'bg-white dark:bg-stone-900' : 'bg-stone-100 dark:bg-stone-800'}`
      } ${entry.type !== 'point-of-order' && isOwnEntry ? 'border-l-3 border-l-teal-600 dark:border-l-teal-500' : ''}`}
    >
      {leading}

      <span className="text-lg font-semibold text-stone-600 dark:text-stone-300 tabular-nums min-w-6 text-center select-none">
        {index + 1}
      </span>

      {children ?? (
        <div className="flex-1 min-w-0">
          {/* Sighted users read the type from the group's header, which is
              hidden from assistive technology; this reads it out instead. */}
          <span className="sr-only">{QUEUE_ENTRY_LABELS[entry.type]}: </span>
          {entry.pending ? (
            <span
              className="tcq-typing-dots text-stone-500 dark:text-stone-400 align-middle"
              role="status"
              aria-label="Composing topic"
            >
              <span />
              <span />
              <span />
            </span>
          ) : (
            <>
              {entry.eom && <EomPill className="mr-1.5" />}
              <InlineMarkdown className="text-stone-800 dark:text-stone-200">{entry.topic}</InlineMarkdown>
            </>
          )}

          <div className="text-sm text-stone-600 dark:text-stone-300">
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
  );

  return isPremium ? <div className="premium-border my-1">{row}</div> : row;
}
