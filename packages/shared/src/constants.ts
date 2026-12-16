import type { QueueEntryType, PollOption } from './types.js';
import { QueueEntryTypeSchema } from './types.js';

/**
 * Queue entry types in priority order (highest first). Derived from
 * `QueueEntryTypeSchema.options` so the list can't drift from the schema.
 */
export const QUEUE_ENTRY_TYPES = QueueEntryTypeSchema.options;

/** Human-readable labels for each queue entry type. */
export const QUEUE_ENTRY_LABELS: Record<QueueEntryType, string> = {
  question: 'Clarifying Question',
  reply: 'Reply',
  topic: 'New Topic',
};

/**
 * Decorative emoji for each queue entry type, for the saved-topics menu and
 * the priority selector in Preferences, which lists each saved topic's type
 * in a native `<select>`, whose options can hold text but not icons. The
 * menu uses the same emoji, so a saved topic's type looks the same in both
 * places. Elsewhere the types are drawn with the client's icons (see
 * `ENTRY_TYPE_STYLES`).
 *
 * `question` uses the filled red ❓ rather than the outline white ❔, which
 * vanishes on a light background.
 */
export const QUEUE_ENTRY_EMOJI: Record<QueueEntryType, string> = {
  question: '❓',
  reply: '↩️',
  topic: '💬',
};

/** Maps each queue entry type to its numeric priority (lower number = higher priority). */
export const QUEUE_ENTRY_PRIORITY: Record<QueueEntryType, number> = {
  question: 0,
  reply: 1,
  topic: 2,
};

/**
 * Default topic text for each queue entry type. Stamped by the server as
 * the initial topic on an interactive (pending) add — the entry needs a
 * well-formed topic string even though the value isn't shown while the
 * `pending` flag is true (clients render a typing-indicator instead).
 * The author's Save replaces this, and Escape/Cancel removes the entry
 * entirely. It is shown only for an entry that leaves the queue without a
 * topic, once its author, called before they saved, gives up. The log says
 * instead that the topic wasn't written down.
 */
export const QUEUE_ENTRY_DEFAULT_TOPICS: Record<QueueEntryType, string> = {
  question: 'Clarifying Question',
  reply: 'Reply',
  topic: 'New Topic',
};

/** What a point of order is called wherever one is raised or shown. */
export const POINT_OF_ORDER_LABEL = 'Point of Order';

/**
 * A point of order's reason until its raiser writes one. They can settle for
 * it, as what is wrong may be plain to everyone, or quicker said aloud.
 */
export const DEFAULT_POINT_OF_ORDER_REASON = POINT_OF_ORDER_LABEL;

/**
 * Options the poll setup form is pre-filled with. Whoever fills in the
 * form can edit them before submitting, and the server assigns each
 * option its ID when the poll starts, so these carry no IDs of their own.
 *
 * The set is a deliberately broad superset: removing an option that
 * doesn't apply takes one click, whereas adding one means choosing an
 * emoji and typing a label. It opens with a symmetric support/opposition
 * scale centred on "Indifferent", followed by non-committal responses, so
 * either block can be trimmed as a run.
 */
export const DEFAULT_POLL_OPTIONS: readonly Omit<PollOption, 'id'>[] = [
  { emoji: '❤️', label: 'Strongly support' },
  { emoji: '👍', label: 'Support' },
  { emoji: '😐', label: 'Indifferent' },
  { emoji: '👎', label: 'Oppose' },
  { emoji: '🚫', label: 'Strongly oppose' },
  { emoji: '🤔', label: 'Undecided' },
  { emoji: '😕', label: 'Confused' },
];

/** How many days the server keeps a meeting after the last change to it (see `OperationalState.lastActivityTime`). */
export const MEETING_EXPIRY_DAYS = 90;

/** The same, in ms. */
export const MEETING_EXPIRY_MS = MEETING_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

/**
 * The `error` event's message when a client joins a meeting that doesn't
 * exist, or that an admin has deleted. The meeting page compares against it
 * to offer a way on from a mistyped link, rather than showing the message as
 * it does for any other failure to join.
 */
export const MEETING_NOT_FOUND_ERROR = 'Meeting not found';
