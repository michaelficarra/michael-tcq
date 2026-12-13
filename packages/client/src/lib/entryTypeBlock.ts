import {
  QUEUE_ENTRY_LABELS,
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
 * can't be joined (see `queueBlockReason`), every type needs room in the queue,
 * and a Reply needs an active topic.
 *
 * The reason that Reply needs a topic names the types to add instead, so it
 * comes last, when those can be added. Give `shownLabels` where their buttons
 * have shorter labels than usual, for it to call them by those.
 */
export function entryTypeBlockReason(
  type: QueueEntryType,
  meeting: MeetingState,
  user: User | null,
  isChair: boolean,
  shownLabels: Partial<Record<QueueEntryType, string>> = {},
): string | undefined {
  const blocked = queueBlockReason(meeting, isChair);
  if (blocked && type !== 'point-of-order') return blocked;
  const full = queueCapacityReason(meeting.queue, 1, user && !isChair ? userKey(user) : undefined);
  if (full) return full;
  if (type !== 'reply' || meeting.current.topic) return undefined;
  const { topic, question } = { ...QUEUE_ENTRY_LABELS, ...shownLabels };
  return (
    `You can reply once someone has raised a ${QUEUE_ENTRY_LABELS.topic}. ` +
    `For now, add a ${topic} or ask a ${question}.`
  );
}
