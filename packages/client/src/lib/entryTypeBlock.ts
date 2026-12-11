import {
  queueBlockReason,
  queueCapacityReason,
  userKey,
  type MeetingState,
  type QueueEntryType,
  type User,
} from '@tcq/shared';

/**
 * Why `user` can't add an entry of `type` to the queue right now, or
 * `undefined` when they can. Only a Point of Order can be added while the queue
 * can't be joined (see `queueBlockReason`), a Reply needs an active topic, and
 * every type needs room in the queue.
 */
export function entryTypeBlockReason(
  type: QueueEntryType,
  meeting: MeetingState,
  user: User | null,
  isChair: boolean,
): string | undefined {
  const blocked = queueBlockReason(meeting, isChair);
  if (blocked && type !== 'point-of-order') return blocked;
  if (type === 'reply' && !meeting.current.topic) return 'No active topic to reply to';
  return queueCapacityReason(meeting.queue, 1, user && !isChair ? userKey(user) : undefined);
}
