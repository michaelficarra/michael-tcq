import {
  pointOfOrderBlockReason,
  QUEUE_ENTRY_LABELS,
  queueBlockReason,
  queueCapacityReason,
  userKey,
  type MeetingState,
  type QueueEntryType,
  type User,
} from '@tcq/shared';
import type { AddableType } from './addable.js';

/**
 * Why `user` can't add an entry of `type` to the queue, or raise a point of
 * order, right now, or `undefined` when they can. An entry needs a queue that
 * can be joined (see `queueBlockReason`) and has room, and a Reply needs an
 * active topic. A point of order needs none of those, only that the user
 * doesn't have one up already (see `pointOfOrderBlockReason`).
 *
 * The reason that Reply needs a topic names the types to add instead, so it
 * comes last, when those can be added. Give `shownLabels` where their buttons
 * have shorter labels than usual, for it to call them by those.
 */
export function entryTypeBlockReason(
  type: AddableType,
  meeting: MeetingState,
  user: User | null,
  isChair: boolean,
  shownLabels: Partial<Record<QueueEntryType, string>> = {},
): string | undefined {
  if (type === 'point-of-order') return user ? pointOfOrderBlockReason(meeting, userKey(user)) : undefined;
  const blocked = queueBlockReason(meeting, isChair);
  if (blocked) return blocked;
  const full = queueCapacityReason(meeting.queue, 1, user && !isChair ? userKey(user) : undefined);
  if (full) return full;
  if (type !== 'reply' || meeting.current.topic) return undefined;
  const { topic, question } = { ...QUEUE_ENTRY_LABELS, ...shownLabels };
  return (
    `You can reply once someone has raised a ${QUEUE_ENTRY_LABELS.topic}. ` +
    `For now, add a ${topic} or ask a ${question}.`
  );
}
