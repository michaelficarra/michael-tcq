import type { QueueEntryType } from '@tcq/shared';

/** What someone called while writing is asked to finish, by the type of their entry. */
const UNFINISHED: Record<QueueEntryType, string> = {
  'point-of-order': 'point of order',
  question: 'question',
  reply: 'reply',
  topic: 'topic',
};

/** What tells the author of an entry that it was called while they were still writing it. */
export function calledHint(type: QueueEntryType): string {
  return `You’ve been called. Finish your ${UNFINISHED[type]} here, or just start speaking.`;
}
