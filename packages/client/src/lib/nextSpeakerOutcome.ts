import type { MeetingState, QueueEntry } from '@tcq/shared';

/**
 * What Next Speaker would do, which the chair dock previews and
 * `useNextSpeaker` checks before advancing.
 *
 * The floor belongs to the current item's presenters, whether or not a turn
 * of theirs is under way, except while someone called from the queue speaks.
 * So with nobody queued, Next Speaker can only end such a turn, handing the
 * floor back to the presenters, and has nothing to do while they have it.
 */
export type NextSpeakerOutcome =
  /** Call `entry`, at the head of the queue. */
  | { kind: 'call'; entry: QueueEntry }
  /** End the turn of the speaker called from the queue, handing the floor back to the presenters. */
  | { kind: 'end-turn' }
  /** Nothing: nobody is queued, and the presenters have the floor. */
  | { kind: 'none' };

/** What Next Speaker would do, given the meeting's queue and current speaker. */
export function nextSpeakerOutcome({ queue, current }: Pick<MeetingState, 'queue' | 'current'>): NextSpeakerOutcome {
  const headId = queue.orderedIds[0];
  const head = headId === undefined ? undefined : queue.entries[headId];
  if (head) return { kind: 'call', entry: head };
  if (current.speaker?.source === 'queue') return { kind: 'end-turn' };
  return { kind: 'none' };
}
