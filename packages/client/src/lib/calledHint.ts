import { QUEUE_ENTRY_LABELS, type QueueEntryType } from '@tcq/shared';

/** What tells the author of an entry that it was called while they were still writing it. */
export function calledHint(type: QueueEntryType): string {
  return `You’ve been called. Finish your ${QUEUE_ENTRY_LABELS[type]} here, or just start speaking.`;
}
