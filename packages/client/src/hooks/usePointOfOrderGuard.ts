/**
 * Protection against acting on the wrong thing as points of order come and go
 * (see `useActionPause`). They are above nearly everything else on the page,
 * which all moves as one does.
 *
 * - **Debounce**: after Done or Withdraw, so that a double click on the first
 *   of several can't take down the one that moves up under the pointer.
 * - **Cooldown**: when somebody else's goes up, or one is taken down by
 *   somebody else, or their reason comes to need more or less room than it did.
 *   The caller holds everything below them meanwhile.
 *
 * A viewer doesn't need protecting from what they did themselves.
 */

import { useCallback, useLayoutEffect, useRef } from 'react';
import type { PointOfOrder } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import type { Unavailable } from '../lib/unavailable.js';
import { useActionPause } from './useActionPause.js';

/** Why anything that the cooldown holds can't be used, for whoever presses it. */
export const POINTS_OF_ORDER_CHANGED = 'Points of order just changed. Try again in a moment.';

export interface PointOfOrderGuard {
  /** Why everything that moved can't be used, during the cooldown. */
  cooldownReason: string | undefined;
  /** Why the buttons on the points of order can't be, which the debounce holds too. */
  unavailable: Unavailable;
  /** Do `action`, one of those buttons', unless they are held. */
  attempt: (action: () => void) => void;
  /** Say that this viewer is taking down the point of order `id`, so that its going starts no cooldown. */
  expectRemoval: (id: string) => void;
  /** Start the cooldown, from a layout effect, as a point of order changes height by somebody else's hand. */
  holdWhatMoved: () => void;
}

export function usePointOfOrderGuard(): PointOfOrderGuard {
  const { meeting, user } = useMeetingState();
  const me = user && userKey(user);
  const loaded = meeting !== null;
  const points = meeting?.pointsOfOrder;
  const { paused, coolingDown, attempt, coolDown } = useActionPause();

  const expectedRef = useRef(new Set<string>());
  const expectRemoval = useCallback((id: string) => void expectedRef.current.add(id), []);

  // Those that were up when the list last changed, or null until the meeting
  // has loaded, when those already up are no change.
  const previousRef = useRef<readonly PointOfOrder[] | null>(null);
  useLayoutEffect(() => {
    const previous = previousRef.current;
    const next = points ?? [];
    previousRef.current = loaded ? next : null;
    if (!previous) return;

    const isIn = (list: readonly PointOfOrder[]) => (point: PointOfOrder) => list.some(({ id }) => id === point.id);
    const arrived = next.filter((point) => point.userId !== me && !isIn(previous)(point));
    const taken = previous.filter((point) => !isIn(next)(point) && !expectedRef.current.delete(point.id));
    if (arrived.length > 0 || taken.length > 0) coolDown();
  }, [points, loaded, me, coolDown]);

  const cooldownReason = coolingDown ? POINTS_OF_ORDER_CHANGED : undefined;
  return {
    cooldownReason,
    unavailable: cooldownReason ?? (paused || undefined),
    attempt,
    expectRemoval,
    holdWhatMoved: coolDown,
  };
}
