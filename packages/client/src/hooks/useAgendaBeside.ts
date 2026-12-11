/**
 * The abbreviated agenda beside the queue, on the Queue tab: whether there is
 * one to show, and whether it is open.
 *
 * It has 2 states, open whenever there is room and closed, and every load of
 * the page starts in the first. A window too narrow for it doesn't close it,
 * so it comes back as the window is widened.
 */

import { useCallback, useMemo, useState } from 'react';
import type { AgendaEntry, MeetingState } from '@tcq/shared';
import { currentAgenda } from '../lib/currentAgenda.js';
import { useMediaQuery } from './useMediaQuery.js';

/**
 * Matches windows with room for the agenda beside the queue: 1152px at the
 * default text size, of which the panel takes 384px and leaves the queue
 * twice that.
 */
export const AGENDA_BESIDE_MEDIA_QUERY = '(width >= 72rem)';

export interface AgendaBesideState {
  /** What the panel lists (see `currentAgenda`). */
  entries: AgendaEntry[];
  open: boolean;
  toggle: () => void;
}

/**
 * The panel's state, or `null` while it can be neither opened nor closed:
 * there is nothing to list, the window is too narrow, or the page is
 * presenting.
 */
export function useAgendaBeside(meeting: MeetingState | null, presenting: boolean): AgendaBesideState | null {
  const [open, setOpen] = useState(true);
  const room = useMediaQuery(AGENDA_BESIDE_MEDIA_QUERY);
  const agenda = meeting?.agenda;
  const current = meeting?.current;
  const entries = useMemo(() => (agenda && current ? currentAgenda({ agenda, current }) : null), [agenda, current]);

  const toggle = useCallback(() => setOpen((wasOpen) => !wasOpen), []);

  return useMemo(
    () => (entries && room && !presenting ? { entries, open, toggle } : null),
    [entries, room, presenting, open, toggle],
  );
}
