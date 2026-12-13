/**
 * How each queue entry type looks wherever it appears: the entry buttons
 * (SpeakerControls), the queue's group headers, the type choices in an
 * entry's menu, the cue on a dragged entry, the chips on the now card
 * (NowCard), and the rows of the presented queue (PresentedQueue). Colour and
 * icon are hints, and every use also names the type, except that a presented
 * row has room for the icon alone, and names it only to screen readers.
 */

import type { ComponentType } from 'react';
import type { QueueEntryType } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS } from '@tcq/shared';
import { ArrowUturnLeftIcon, FlagIcon, PlusIcon, QuestionMarkCircleIcon } from './icons.js';

interface EntryTypeStyle {
  Icon: ComponentType<{ className?: string }>;
  /** Text colour for the type's name and icon. */
  text: string;
  /** Tinted background for the tile behind the icon on an entry button. */
  tile: string;
  /** The type's name for a group of entries, as a header shows it. */
  plural: string;
}

// eslint-disable-next-line react-refresh/only-export-components
export const ENTRY_TYPE_STYLES: Record<QueueEntryType, EntryTypeStyle> = {
  'point-of-order': {
    Icon: FlagIcon,
    text: 'text-red-700 dark:text-red-400',
    tile: 'bg-red-50 dark:bg-red-950',
    plural: 'Points of Order',
  },
  question: {
    Icon: QuestionMarkCircleIcon,
    text: 'text-green-700 dark:text-green-400',
    tile: 'bg-green-50 dark:bg-green-950',
    plural: 'Clarifying Questions',
  },
  reply: {
    Icon: ArrowUturnLeftIcon,
    text: 'text-cyan-700 dark:text-cyan-400',
    tile: 'bg-cyan-50 dark:bg-cyan-950',
    plural: 'Replies',
  },
  topic: {
    Icon: PlusIcon,
    text: 'text-blue-700 dark:text-blue-400',
    tile: 'bg-blue-50 dark:bg-blue-950',
    plural: 'New Topics',
  },
};

/** The type's icon in its colour, hidden from assistive technology. */
export function EntryTypeIcon({ type, className = 'w-4 h-4' }: { type: QueueEntryType; className?: string }) {
  const { Icon, text } = ENTRY_TYPE_STYLES[type];
  return (
    <span aria-hidden="true" className={`inline-flex shrink-0 ${text}`}>
      <Icon className={className} />
    </span>
  );
}

/**
 * What heads a group of queue entries of one type: the type's icon, its
 * plural name, and how many entries the group holds ("Replies · 2"), then a
 * rule to the edge of the list, all in the type's colour.
 */
export function QueueGroupLabel({ type, count }: { type: QueueEntryType; count: number }) {
  const { Icon, text, plural } = ENTRY_TYPE_STYLES[type];
  return (
    <div className={`flex items-center gap-1.5 pt-3 pb-1 px-2 text-sm font-semibold select-none ${text}`}>
      <Icon className="h-4 w-4 shrink-0" />
      <span className="tabular-nums">
        {plural} · {count}
      </span>
      <span className="h-px flex-1 bg-current opacity-25" />
    </div>
  );
}

/**
 * What chips have in common, whether they name the role a speaker's turn
 * plays, such as its entry type, or mark the current agenda item (`NowChip`).
 * A chip labels what is beside it rather than being content of its own, so
 * its text can't be selected, and the cursor over it is the regular arrow.
 * Callers add the colours.
 */
export const CHIP_CLASSES =
  'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold cursor-default select-none';

/** A chip naming an entry type, with its icon, tinted in the type's colour. */
export function EntryTypeChip({ type, className = '' }: { type: QueueEntryType; className?: string }) {
  const { text, tile } = ENTRY_TYPE_STYLES[type];
  return (
    <span className={`${CHIP_CLASSES} ${tile} ${text} ${className}`}>
      <EntryTypeIcon type={type} className="h-3.5 w-3.5" />
      {QUEUE_ENTRY_LABELS[type]}
    </span>
  );
}
