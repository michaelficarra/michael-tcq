import { MAX_AGENDA_ENTRIES } from '@tcq/shared';

/**
 * Why a control can't be used at the moment, for `ActionButton` and
 * `useReasonHint` to tell whoever presses it:
 *
 * - a string is the reason, written to whoever wants to use it. When there are
 *   several, it is the one that will last longest, so that nobody waits out
 *   one reason only to be given another. A lost connection comes before them
 *   all, as they are worked out from a meeting that may have changed since.
 * - `true` is for a control that is only ignoring presses for an instant after
 *   its user's last one, so that a double press acts once. Pressing it again
 *   then says nothing, as whoever does so has just used it.
 * - `undefined` means that it can be used.
 */
export type Unavailable = string | true | undefined;

/** Why nothing more can be added to the agenda. */
export const AGENDA_FULL = `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`;

/**
 * Why a control that changes the meeting can't be used while the connection is
 * down (see `useDisconnectedReason`).
 *
 * @param action What its user can do once the connection is back.
 */
export function disconnectedReason(action = 'do this'): string {
  return `You’re disconnected. You can ${action} once the connection is back.`;
}

/** Why there is nobody to call, and nothing to copy. */
export const QUEUE_EMPTY = 'The queue is empty.';

/**
 * Why a control that acts on the queue is held for a moment after a change to
 * it that its user may not have seen yet (see `useFloorChanges`).
 */
export const QUEUE_JUST_CHANGED = 'The queue just changed. Try again in a moment.';

/** Why Resume meeting is held for a moment as the meeting pauses (see `useFloorChanges`). */
export const MEETING_JUST_PAUSED = 'The meeting has just paused. Try again in a moment.';
