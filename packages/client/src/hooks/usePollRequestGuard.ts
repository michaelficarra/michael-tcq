/**
 * Protection against acting on the wrong thing when the Poll Requests
 * section changes under the user (see `useActionPause`):
 *
 * - **Debounce**: rapid repeated poll-request actions (Approve, Dismiss,
 *   Withdraw) are ignored, and `disabled` is true for the window so the
 *   buttons visibly grey out.
 * - **Cooldown**: when the visible pending-request list changes by someone
 *   *else's* hand — a request added, revised (a new id from the same
 *   requester), or removed by a chair or an agenda advance — `coolingDown` is
 *   true for a beat. The Poll Requests section sits above
 *   the queue, so any change to it shifts every queue entry's Edit/Delete
 *   down or up the page. The caller disables those controls (and the
 *   poll-request actions themselves) while cooling down, so a chair can't
 *   hit the wrong Delete because a request just came in.
 *
 *   Changes we caused ourselves don't cool down: a dismiss/approve/
 *   withdraw we fired through `guard`, our own new or revised request,
 *   and requests cleared by an agenda advance we triggered.
 */

import { useCallback, useLayoutEffect, useRef } from 'react';
import { userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useActionPause } from './useActionPause.js';

/** Why anything that the cooldown holds can't be used, for whoever presses it. */
export const POLL_REQUEST_COOLDOWN_REASON = 'Poll requests just changed. Try again in a moment.';

export interface PollRequestGuard {
  /** True while the debounce or cooldown window is active. */
  disabled: boolean;
  /**
   * True during the cooldown after someone else changed the visible list.
   * Callers disable layout-sensitive controls below the list while set.
   */
  coolingDown: boolean;
  /** Run `fn` for request `id` unless the guard is active. */
  guard: (id: string, fn: () => void) => void;
}

export function usePollRequestGuard(): PollRequestGuard {
  const { meeting, user } = useMeetingState();
  const pollRequests = meeting?.pollRequests;
  const me = user ? userKey(user) : null;
  const agendaItemId = meeting?.current.agendaItemId;
  const lastAdvancementBy = meeting?.operational.lastAdvancementBy;

  const { paused, coolingDown, attempt, coolDown } = useActionPause();

  // Ids whose removal we initiated (dismiss/approve). Their disappearance
  // is expected and must not pause us.
  const ownRemovalsRef = useRef<Set<string>>(new Set());

  // Previous snapshot of the list: id → requesterId. `undefined` until the
  // first state is seen so the initial load never triggers a cooldown.
  const prevRef = useRef<Map<string, string> | undefined>(undefined);
  const prevAgendaItemRef = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const prev = prevRef.current;
    const prevAgendaItem = prevAgendaItemRef.current;
    const next = new Map((pollRequests ?? []).map((r) => [r.id, r.requesterId] as const));
    prevRef.current = next;
    prevAgendaItemRef.current = agendaItemId;
    if (prev === undefined) return;

    const added = [...next].filter(([id]) => !prev.has(id));
    const removed = [...prev].filter(([id]) => !next.has(id));
    // We replaced our own request if one of ours left and one of ours arrived.
    const ownReplacement = added.some(([, r]) => r === me) && removed.some(([, r]) => r === me);
    // Requests cleared as part of an agenda advance we triggered.
    const selfAdvanced = agendaItemId !== prevAgendaItem && me !== null && lastAdvancementBy === me;

    let foreignChange = added.some(([, requesterId]) => requesterId !== me);
    for (const [id, requesterId] of removed) {
      if (ownRemovalsRef.current.delete(id)) continue; // we dismissed/approved/withdrew it
      if (requesterId === me && ownReplacement) continue; // we revised it
      if (selfAdvanced) continue;
      foreignChange = true;
    }
    if (foreignChange) coolDown();
  }, [pollRequests, me, agendaItemId, lastAdvancementBy, coolDown]);

  const guard = useCallback(
    (id: string, fn: () => void) =>
      attempt(() => {
        ownRemovalsRef.current.add(id);
        fn();
      }),
    [attempt],
  );

  return { disabled: paused, coolingDown, guard };
}
