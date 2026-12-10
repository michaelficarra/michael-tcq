/**
 * The keys of the meeting page's single-key shortcuts that mirror a button
 * in the meeting's footer. MeetingPage binds them and the buttons show them
 * as key hints (`KeyHint`), so both read from here and can't drift apart.
 */

import type { QueueEntryType } from '@tcq/shared';

/** The key that adds a queue entry of each type, as its button does. */
export const QUEUE_ENTRY_SHORTCUT_KEYS: Record<QueueEntryType, string> = {
  topic: 'n',
  reply: 'r',
  question: 'c',
  'point-of-order': 'p',
};

/** The key that advances to the next speaker (chairs only). */
export const NEXT_SPEAKER_SHORTCUT_KEY = 's';
