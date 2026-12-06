import type { QueueEntryType, PollOption } from './types.js';
import { QueueEntryTypeSchema } from './types.js';

/**
 * Queue entry types in priority order (highest first). Derived from
 * `QueueEntryTypeSchema.options` so the list can't drift from the schema.
 */
export const QUEUE_ENTRY_TYPES = QueueEntryTypeSchema.options;

/** Human-readable labels for each queue entry type. */
export const QUEUE_ENTRY_LABELS: Record<QueueEntryType, string> = {
  'point-of-order': 'Point of Order',
  question: 'Clarifying Question',
  reply: 'Reply',
  topic: 'New Topic',
};

/**
 * Decorative emoji for each queue entry type, chosen to read clearly on
 * neutral surfaces (the saved-topics dropdown and the priority selector in
 * Preferences, in both light and dark mode). Shared so those surfaces and the
 * entry-type buttons stay in sync. Distinct from the ♻️ glyph on the
 * saved-topics button itself, which is a meta control rather than an entry
 * type.
 *
 * Note: `question` uses the filled red ❓ rather than the outline white ❔ —
 * the white glyph vanishes on a light background. The coloured (green)
 * "Clarifying Question" entry-type button overrides this back to ❔, which
 * reads better on its dark-green fill (see ENTRY_TYPES in SpeakerControls).
 */
export const QUEUE_ENTRY_EMOJI: Record<QueueEntryType, string> = {
  'point-of-order': '🚨',
  question: '❓',
  reply: '↩️',
  topic: '💬',
};

/** Maps each queue entry type to its numeric priority (lower number = higher priority). */
export const QUEUE_ENTRY_PRIORITY: Record<QueueEntryType, number> = {
  'point-of-order': 0,
  question: 1,
  reply: 2,
  topic: 3,
};

/**
 * Default topic text for each queue entry type. Stamped by the server as
 * the initial topic on an interactive (pending) add — the entry needs a
 * well-formed topic string even though the value isn't shown while the
 * `pending` flag is true (clients render a typing-indicator instead).
 * The author's Save replaces this; Escape/Cancel removes the entry
 * entirely, so the default is never user-visible in the normal flow. It
 * remains as a defensive fallback in case a pending row leaks past the
 * usual paths.
 */
export const QUEUE_ENTRY_DEFAULT_TOPICS: Record<QueueEntryType, string> = {
  'point-of-order': 'Point of order',
  question: 'Clarifying question',
  reply: 'Reply',
  topic: 'New topic',
};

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
