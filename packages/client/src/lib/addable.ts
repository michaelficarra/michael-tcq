/**
 * What a participant can add to a meeting with the entry buttons, their
 * shortcuts, or a saved topic: a queue entry of any type, or a point of order,
 * which isn't in the queue but is offered beside it.
 */

import {
  POINT_OF_ORDER_LABEL,
  QUEUE_ENTRY_EMOJI,
  QUEUE_ENTRY_LABELS,
  QUEUE_ENTRY_TYPES,
  type QueueEntryType,
} from '@tcq/shared';

export type AddableType = QueueEntryType | 'point-of-order';

/** Every type, from the least urgent to the most, as listed for someone to choose from. */
export const ADDABLE_TYPES: readonly AddableType[] = [...[...QUEUE_ENTRY_TYPES].reverse(), 'point-of-order'];

export const ADDABLE_LABELS: Record<AddableType, string> = {
  ...QUEUE_ENTRY_LABELS,
  'point-of-order': POINT_OF_ORDER_LABEL,
};

/** An emoji for each type, for saved topics (see `QUEUE_ENTRY_EMOJI`). */
export const ADDABLE_EMOJI: Record<AddableType, string> = { ...QUEUE_ENTRY_EMOJI, 'point-of-order': '🚨' };

export function isAddableType(value: unknown): value is AddableType {
  return ADDABLE_TYPES.some((type) => type === value);
}
