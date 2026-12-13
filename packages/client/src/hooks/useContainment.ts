/**
 * What the sessions of the meeting's agenda, or of part of it, contain as it
 * stands now: with the time that the current item has run over its estimate
 * counted in its duration (see `agendaAsOf`). It is for adding up the time
 * that sessions take, on the Agenda tab, in presentation mode, and beside the
 * queue. What an item says of itself comes from the agenda as stored, whose
 * estimate this replaces.
 */

import { useMemo } from 'react';
import { agendaAsOf, type AgendaEntry } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useCoarseNow } from '../lib/clock.js';
import { computeContainment, type Containment } from '../lib/containment.js';

/**
 * The containment of `entries`, kept up to date every 15 seconds, as the times
 * worked out from them are shown in minutes. `sessionItems` is its `runItems`
 * as stored, for what depends only on which items those are, as it stays the
 * same until the agenda changes.
 *
 * Once the current item is over its estimate, the containment changes each
 * time. Every session's run is still the same array unless it has that item in
 * it, so that the others' memoised headers aren't drawn again for nothing.
 */
export function useContainment(entries: AgendaEntry[]): {
  containment: Containment;
  sessionItems: Containment['runItems'];
} {
  const { meeting } = useMeetingState();
  const now = useCoarseNow();
  const agendaItemId = meeting?.current.agendaItemId;
  const agendaItemStartTime = meeting?.current.agendaItemStartTime;
  const stored = useMemo(() => computeContainment(entries), [entries]);
  const containment = useMemo(() => {
    const asOfNow = agendaAsOf(entries, { agendaItemId, agendaItemStartTime }, now);
    if (asOfNow === entries) return stored;
    const { runItems, ...rest } = computeContainment(asOfNow);
    for (const [sessionId, storedItems] of stored.runItems) {
      const changed = storedItems.some((item) => item.id === agendaItemId);
      if (!changed) runItems.set(sessionId, storedItems);
    }
    return { ...rest, runItems };
  }, [entries, stored, agendaItemId, agendaItemStartTime, now]);
  return { containment, sessionItems: stored.runItems };
}
