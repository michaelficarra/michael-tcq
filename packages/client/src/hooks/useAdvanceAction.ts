/**
 * Hooks for the chair's advancing controls, and for what else an advance
 * interrupts. `useAdvanceAction` provides the Next Speaker action. If another
 * chair advanced first, the server turns it down, and the page, which has
 * already been sent that advance, shows the chair what happened, so they can
 * click again. If it refuses it for another reason, the reason is shown in a
 * toast. `useAgendaStepHold` says when to hold the button that opens the
 * agenda step's dialog, and `useQueueMoveHold` when to hold the Move button
 * of the queue's Move dialog, which participants use too.
 *
 * Each control is held for a moment (see `useActionPause`) after the floor
 * changes in a way its user may not have seen yet, so that a press already on
 * its way can't act on it. See `useFloorChanges` for which changes count for
 * which control. For the agenda step, the cooldown holds the button that opens
 * its confirmation dialog, not the dialog's own confirmation. Next Speaker is
 * also debounced, so that a double press advances once.
 */

import { useCallback, useLayoutEffect, useRef } from 'react';
import type { AdvanceResponse, MeetingState } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import { useSocket } from '../contexts/SocketContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { ask } from '../lib/ask.js';
import { useActionPause } from './useActionPause.js';

/** A control that a cooldown holds, each after its own changes to the floor. */
type HeldControl = 'next-speaker' | 'agenda-step' | 'queue-move';

/**
 * Call `onChange` whenever the floor changes in a way that should hold
 * `control`. It is called from a layout effect, as `useActionPause`'s
 * `coolDown` must be.
 */
function useFloorChanges(control: HeldControl, onChange: () => void): void {
  const { meeting, user } = useMeetingState();

  // Track previous values so we can detect changes between renders.
  // `undefined` means we haven't seen any state yet (initial render).
  const prevSpeakerRef = useRef<string | null | undefined>(undefined);
  const prevHeadRef = useRef<string | null | undefined>(undefined);
  const prevPausedRef = useRef<boolean | undefined>(undefined);

  // Extract values for the effect's dep array. The eslint react-hooks rule
  // can't reason through nested optional chaining, so we lift what the
  // effect observes.
  const loaded = meeting !== null;
  const currentSpeakerId = meeting?.current.speaker?.id ?? null;
  const queueTurn = meeting?.current.speaker?.source === 'queue';
  const queueHeadId = meeting?.queue.orderedIds[0] ?? null;
  const paused = meeting?.current.paused !== undefined;
  const lastAdvancementBy = meeting?.operational.lastAdvancementBy;

  // Detect, from incoming server state, the changes that should hold the
  // control, each of which a press already on its way would otherwise act on:
  //  1. Next Speaker and the agenda step: a different entry is now at the
  //     head of the queue, however it got there: inserted ahead, reordered,
  //     retyped, the old head deleted, or the old head called by any chair,
  //     this one included. Next Speaker would call someone the chair may not
  //     have seen was next, and the agenda step would set about ending the
  //     item before the chair had seen who had come to the front. An empty
  //     queue gaining its first entry isn't a change of head, since there was
  //     nobody else to call; case 3 says when it matters to Next Speaker.
  //  2. Next Speaker only: the current speaker changed by someone else's hand
  //     (another chair advanced, or a reconnect resync), which the chair needs
  //     a moment to see.
  //  3. Next Speaker only: with the speaker unchanged, the queue's only entry
  //     was deleted, or an entry was added to an empty queue while someone
  //     called from it is speaking. During that turn, either change switches
  //     a press between calling the head and handing the floor back to the
  //     presenters. While the presenters have the floor, a deletion leaves
  //     nothing to do, but the cooldown still holds the action if someone
  //     joins straight afterwards, so a press meant for the withdrawn entry
  //     can't call them. Changes that come with a new speaker are case 2's.
  //  4. A move in the queue only: the current speaker changed, by anyone's
  //     hand, as the queue advanced or an advance was undone. Every place in
  //     the queue is renumbered, and the one chosen may have gone.
  //  5. The agenda step only: the meeting paused, by any chair's hand. Resume
  //     Meeting then stands where Next Speaker did, or, if the meeting had
  //     concluded, where the Point of Order button did on a phone, so a press
  //     meant for that would end the pause as it began, with no way to undo it.
  useLayoutEffect(() => {
    // Until the meeting loads there is no speaker to compare with. Recording
    // "nobody" would make whoever is speaking when it does look newly called.
    if (!loaded) return;

    const prevSpeaker = prevSpeakerRef.current;
    const prevHead = prevHeadRef.current;
    const prevPaused = prevPausedRef.current;

    prevSpeakerRef.current = currentSpeakerId;
    prevHeadRef.current = queueHeadId;
    prevPausedRef.current = paused;

    // First state seen — record only, don't trigger cooldown.
    if (prevSpeaker === undefined || prevHead === undefined) return;

    const headReplaced = prevHead !== null && queueHeadId !== null && queueHeadId !== prevHead;
    const speakerChanged = currentSpeakerId !== prevSpeaker;
    let shouldCooldown = control === 'queue-move' ? speakerChanged : headReplaced;
    if (control === 'next-speaker') {
      // The chair's own advances are left to the debounce, unless they
      // replace the head (case 1).
      const selfInitiated = user != null && lastAdvancementBy === userKey(user);
      const onlyEntryDeleted = prevHead !== null && queueHeadId === null;
      const firstEntryDuringQueueTurn = prevHead === null && queueHeadId !== null && queueTurn;
      shouldCooldown ||= speakerChanged ? !selfInitiated : onlyEntryDeleted || firstEntryDuringQueueTurn;
    }

    if (control === 'agenda-step') shouldCooldown ||= paused && prevPaused === false;

    if (shouldCooldown) onChange();
  }, [currentSpeakerId, queueTurn, queueHeadId, paused, loaded, control, user, lastAdvancementBy, onChange]);
}

/**
 * Whether to hold the button that opens the agenda step's dialog: for a moment
 * whenever a different entry comes to the front of the queue, so that a press
 * already on its way doesn't set about ending the item before the chair has
 * seen who it is. The dialog itself isn't held: it shows the queue as it
 * stands.
 *
 * Resume Meeting, the agenda step of a paused meeting, is held for a moment as
 * the meeting pauses, in case of a press meant for Next Speaker.
 */
export function useAgendaStepHold(): boolean {
  const { coolingDown, coolDown } = useActionPause();
  useFloorChanges('agenda-step', coolDown);
  return coolingDown;
}

/**
 * Whether to hold the Move button of the queue's Move dialog: for a moment
 * whenever the queue advances, or an advance is undone, so that a press
 * already on its way doesn't send the entry somewhere other than where its
 * user last saw.
 */
export function useQueueMoveHold(): boolean {
  const { coolingDown, coolDown } = useActionPause();
  useFloorChanges('queue-move', coolDown);
  return coolingDown;
}

/**
 * Returns a `fire` function that advances to the next speaker, sending the
 * current one as a precondition, a `disabled` flag that is `true` while the
 * debounce or cooldown period is active, and `coolingDown`, which is `true`
 * only for the cooldown.
 *
 * `onSent` is called with the meeting as it was when an advancement is sent,
 * and what it returns with the server's answer (see `ask`). The change itself
 * arrives as a broadcast, which React may not have rendered by then.
 */
export function useAdvanceAction(onSent?: (before: MeetingState) => (response: AdvanceResponse) => void): {
  fire: () => void;
  disabled: boolean;
  coolingDown: boolean;
} {
  const socket = useSocket();
  const { meeting } = useMeetingState();
  const { showToast } = useToast();

  const { paused, coolingDown, attempt, coolDown } = useActionPause();
  useFloorChanges('next-speaker', coolDown);

  const fire = useCallback(() => {
    if (!socket || !meeting) return;
    attempt(() => {
      const onAnswer = onSent?.(meeting);
      ask(socket, 'queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, (response) => {
        if (response.error) showToast({ message: response.error });
        onAnswer?.(response);
      });
    });
  }, [socket, meeting, attempt, onSent, showToast]);

  return { fire, disabled: paused, coolingDown };
}
