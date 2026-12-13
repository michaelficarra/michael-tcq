import { QUEUE_ENTRY_LABELS, type QueueEntry } from '@tcq/shared';

/**
 * What to call a queue entry, or the topic it became, in markdown: what it
 * says, or its type for as long as its author is still writing that. Until
 * then, its `topic` is only a placeholder, which isn't shown anywhere else.
 */
export function entryTitle({ type, topic, pending }: Pick<QueueEntry, 'type' | 'topic' | 'pending'>): string {
  return pending ? `${QUEUE_ENTRY_LABELS[type]} (still being written)` : topic;
}
