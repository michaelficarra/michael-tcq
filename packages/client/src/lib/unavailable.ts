/**
 * Why a control can't be used at the moment, for `ActionButton` and
 * `useReasonHint` to tell whoever presses it:
 *
 * - a string is the reason, written to whoever wants to use it. When there are
 *   several, it is the one that will last longest, so that nobody waits out
 *   one reason only to be given another.
 * - `true` is for a control that is only ignoring presses for an instant after
 *   its user's last one, so that a double press acts once. Pressing it again
 *   then says nothing, as whoever does so has just used it.
 * - `undefined` means that it can be used.
 */
export type Unavailable = string | true | undefined;

/** Why there is nobody to call, and nothing to copy. */
export const QUEUE_EMPTY = 'The queue is empty';

/**
 * Why a control that acts on the queue is held for a moment after a change to
 * it that its user may not have seen yet (see `useFloorChanges`).
 */
export const QUEUE_JUST_CHANGED = 'The queue just changed. Try again in a moment.';
