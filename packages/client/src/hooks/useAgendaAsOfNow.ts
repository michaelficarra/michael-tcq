/**
 * The meeting's agenda, or part of it, as it stands now: with the time that
 * the current item has run over its estimate counted in its duration (see
 * `agendaAsOf`). It is for adding up the time that sessions take, on the
 * Agenda tab and beside the queue. What an item says of itself comes from the
 * agenda as stored, whose estimate this replaces.
 */

import { useMemo } from 'react';
import { agendaAsOf, type AgendaEntry } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useCoarseNow } from '../lib/clock.js';

/**
 * `entries` as they stand now, kept up to date every 15 seconds, as the times
 * worked out from them are shown in minutes. Returns `entries` itself until
 * the current item is over its estimate.
 */
export function useAgendaAsOfNow(entries: AgendaEntry[]): AgendaEntry[] {
  const { meeting } = useMeetingState();
  const now = useCoarseNow();
  const agendaItemId = meeting?.current.agendaItemId;
  const agendaItemStartTime = meeting?.current.agendaItemStartTime;
  return useMemo(
    () => agendaAsOf(entries, { agendaItemId, agendaItemStartTime }, now),
    [entries, agendaItemId, agendaItemStartTime, now],
  );
}
