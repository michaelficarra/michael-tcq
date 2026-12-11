/**
 * Hook that provides advancement actions (Next Speaker, Next Agenda Item).
 *
 * Emits the appropriate payload based on the event type. If the server
 * rejects (e.g. because another chair already advanced), the client will
 * receive an updated state broadcast and the user can click again.
 *
 * Includes two layers of protection against advancing past someone unseen:
 * - **Debounce** (DEBOUNCE_MS ms): rapid repeated Next Speaker calls are
 *   ignored.
 * - **Cooldown** (COOLDOWN_MS ms): the action is disabled for a moment after
 *   the floor changes in a way the chair may not have seen yet, so that a
 *   press already on its way can't act on it. See the detection effect below
 *   for which changes count for which action. For Next Agenda Item, the
 *   cooldown holds the button that opens its confirmation dialog, not the
 *   dialog's own confirmation.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AdvanceResponse, MeetingState } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import { useSocket } from '../contexts/SocketContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';

type AdvanceEvent = 'queue:next' | 'meeting:nextAgendaItem';

export const DEBOUNCE_MS = 400;
const COOLDOWN_MS = 2000;

/**
 * Optional extras the caller can attach to a `meeting:nextAgendaItem` fire.
 * Only `conclusion` is supported today; ignored for `queue:next`.
 */
export interface AdvanceExtras {
  /** Conclusion text for the outgoing agenda item (next-agenda only). */
  conclusion?: string;
}

/**
 * Returns a `fire` function that emits an advancement event with the current
 * meeting state as a precondition payload, and a `disabled` flag that is
 * `true` while the debounce or cooldown period is active. For
 * `meeting:nextAgendaItem`, `fire` accepts optional extras (e.g. the
 * chair-authored conclusion) which are forwarded into the emit payload, and
 * isn't held by the cooldown: it confirms a dialog that shows the queue as it
 * stands, and `disabled` is for the button that opens that dialog.
 *
 * `onAccepted` is called once the server accepts an advancement fired here,
 * with its response and the meeting as it was when fired. The change itself
 * arrives as a broadcast, which React may not have rendered yet.
 */
export function useAdvanceAction(
  event: AdvanceEvent,
  onAccepted?: (response: AdvanceResponse, before: MeetingState) => void,
): { fire: (extras?: AdvanceExtras) => void; disabled: boolean } {
  const socket = useSocket();
  const { meeting, user } = useMeetingState();

  const lastFireRef = useRef<number>(0);

  // Epoch-ms deadline until which the action is in cooldown; 0 means no
  // cooldown is active. Held in state so the UI re-renders on both edges.
  const [cooldownUntil, setCooldownUntil] = useState(0);

  const [debounceActive, setDebounceActive] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Track previous values so we can detect changes between renders.
  // `undefined` means we haven't seen any state yet (initial render).
  const prevSpeakerRef = useRef<string | null | undefined>(undefined);
  const prevHeadRef = useRef<string | null | undefined>(undefined);

  // Every deferred timer this hook schedules, so they can all be cleared on
  // unmount — otherwise their callbacks leak across tests (fake timers) and
  // could fire `setState` after the component is gone.
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  // Extract values for the effect's dep array. The eslint react-hooks rule
  // can't reason through nested optional chaining, so we lift what the
  // effect observes.
  const loaded = meeting !== null;
  const currentSpeakerId = meeting?.current.speaker?.id ?? null;
  const queueTurn = meeting?.current.speaker?.source === 'queue';
  const queueHeadId = meeting?.queue.orderedIds[0] ?? null;
  const lastAdvancementBy = meeting?.operational.lastAdvancementBy;

  // Detect, from incoming server state, the changes that should pause the
  // action, each of which a press already on its way would otherwise act on:
  //  1. A different entry is now at the head of the queue, however it got
  //     there: inserted ahead, reordered, retyped, the old head deleted, or
  //     the old head called by any chair, this one included. Next Speaker
  //     would call someone the chair may not have seen was next, and Next
  //     Agenda Item would set about ending the item before the chair had seen
  //     who had come to the front. An empty queue gaining its first
  //     entry isn't a change of head, since there was nobody else to call;
  //     case 3 says when it matters to Next Speaker.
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
  useEffect(() => {
    // Until the meeting loads there is no speaker to compare with. Recording
    // "nobody" would make whoever is speaking when it does look newly called.
    if (!loaded) return;

    const prevSpeaker = prevSpeakerRef.current;
    const prevHead = prevHeadRef.current;

    prevSpeakerRef.current = currentSpeakerId;
    prevHeadRef.current = queueHeadId;

    // First state seen — record only, don't trigger cooldown.
    if (prevSpeaker === undefined || prevHead === undefined) return;

    const headReplaced = prevHead !== null && queueHeadId !== null && queueHeadId !== prevHead;
    let shouldCooldown = headReplaced;
    if (event === 'queue:next') {
      const speakerChanged = currentSpeakerId !== prevSpeaker;
      // The chair's own advances are left to the debounce, unless they
      // replace the head (case 1).
      const selfInitiated = user != null && lastAdvancementBy === userKey(user);
      const onlyEntryDeleted = prevHead !== null && queueHeadId === null;
      const firstEntryDuringQueueTurn = prevHead === null && queueHeadId !== null && queueTurn;
      shouldCooldown ||= speakerChanged ? !selfInitiated : onlyEntryDeleted || firstEntryDuringQueueTurn;
    }

    if (!shouldCooldown) return;

    // Defer the `setState` out of the effect body (the lint rule against
    // cascading renders). This timer is intentionally not cancelled when
    // the effect re-runs — a burst of deltas must not be able to drop a
    // cooldown that was legitimately triggered — only on unmount.
    const deadline = Date.now() + COOLDOWN_MS;
    const timer = setTimeout(() => {
      pendingTimersRef.current.delete(timer);
      setCooldownUntil((prev) => Math.max(prev, deadline));
    }, 0);
    pendingTimersRef.current.add(timer);
  }, [currentSpeakerId, queueTurn, queueHeadId, loaded, event, user, lastAdvancementBy]);

  // Single timer that ends the cooldown when the deadline passes. Keyed on
  // `cooldownUntil` so it reschedules when the window is extended and is
  // left untouched by unrelated re-renders — a per-render timer could be
  // cleared before it fired, stranding the button permanently disabled.
  useEffect(() => {
    if (cooldownUntil === 0) return;
    const pending = pendingTimersRef.current;
    const timer = setTimeout(
      () => {
        pending.delete(timer);
        setCooldownUntil(0);
      },
      Math.max(cooldownUntil - Date.now(), 0),
    );
    pending.add(timer);
    return () => {
      clearTimeout(timer);
      pending.delete(timer);
    };
  }, [cooldownUntil]);

  // Clear every outstanding timer on unmount so callbacks don't fire
  // `setState` on a gone component (happens in tests that unmount before a
  // debounce or cooldown elapses).
  useEffect(() => {
    const pending = pendingTimersRef.current;
    return () => {
      clearTimeout(debounceTimerRef.current);
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const fire = useCallback(
    (extras?: AdvanceExtras) => {
      if (!socket || !meeting) return;
      if (event === 'queue:next' && Date.now() < cooldownUntil) return;

      // Debounce only applies to speaker advancement — agenda advancement
      // has its own confirmation dialog and doesn't need rapid-click protection.
      if (event === 'queue:next') {
        const now = Date.now();
        if (now - lastFireRef.current < DEBOUNCE_MS) return;
        lastFireRef.current = now;
      }

      const handleResponse = (response: AdvanceResponse) => {
        if (response.ok) onAccepted?.(response, meeting);
        else if (response.error) console.warn(`[useAdvanceAction] ${event} rejected:`, response.error);
      };
      if (event === 'queue:next') {
        socket.emit(event, { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, handleResponse);
      } else {
        socket.emit(
          event,
          {
            currentAgendaItemId: meeting.current.agendaItemId ?? null,
            ...(extras?.conclusion !== undefined ? { conclusion: extras.conclusion } : {}),
          },
          handleResponse,
        );
      }

      // Disable the button for the debounce period so the user gets
      // visual feedback that rapid clicks are being ignored.
      if (event === 'queue:next') {
        setDebounceActive(true);
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = setTimeout(() => setDebounceActive(false), DEBOUNCE_MS);
      }
    },
    [socket, meeting, event, cooldownUntil, onAccepted],
  );

  return { fire, disabled: cooldownUntil > 0 || debounceActive };
}
