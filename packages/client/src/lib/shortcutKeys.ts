/**
 * The keys of the meeting page's single-key shortcuts that mirror a button.
 * MeetingPage binds them, and the buttons show them as key hints (`KeyHint`)
 * or name them to assistive technology (`useKeyShortcutProps`), so both read
 * from here and can't drift apart.
 */

import type { QueueEntryType } from '@tcq/shared';

/** The key that adds a queue entry of each type, as its button does. */
export const QUEUE_ENTRY_SHORTCUT_KEYS: Record<QueueEntryType, string> = {
  topic: 'n',
  reply: 'r',
  question: 'c',
};

/** The key that raises a point of order. */
export const POINT_OF_ORDER_SHORTCUT_KEY = 'p';

/** The key that advances to the next speaker (chairs only). */
export const NEXT_SPEAKER_SHORTCUT_KEY = 's';

/** The key that undoes the last advance to the next speaker (chairs only). */
export const UNDO_NEXT_SPEAKER_SHORTCUT_KEY = 'u';

/** The key that opens and closes the agenda beside the queue. */
export const AGENDA_SHORTCUT_KEY = 'a';

/** The key that starts and stops presentation mode. */
export const PRESENT_SHORTCUT_KEY = 'f';
