/**
 * Where the presented agenda (see PresentedAgenda) scrolls to as it follows
 * the meeting, so that a room sees the current item between the one before it
 * and the one after it.
 */

import type { AgendaEntry, Session } from '@tcq/shared';
import { isAgendaItem, isSession } from '@tcq/shared';

/** The entries that the list follows the current item with. Each is absent where the agenda has none. */
export interface PlaceInAgenda {
  /** The session that the current item is in. */
  sessionId?: string;
  /** The items either side of the current one, which may be in the sessions either side of its own. */
  previousId?: string;
  nextId?: string;
}

/** What surrounds the item with id `currentId`, which must be on the agenda. */
export function placeInAgenda(agenda: readonly AgendaEntry[], currentId: string): PlaceInAgenda {
  const currentIndex = agenda.findIndex((entry) => entry.id === currentId);
  const before = agenda.slice(0, currentIndex);
  return {
    sessionId: before.findLast(isSession)?.id,
    previousId: before.findLast(isAgendaItem)?.id,
    nextId: agenda.slice(currentIndex + 1).find(isAgendaItem)?.id,
  };
}

/** A row's top and bottom edges, in pixels from the top of what the list scrolls. */
export interface RowEdges {
  top: number;
  bottom: number;
}

interface FollowedRows {
  /** The header of the current item's session. */
  session?: RowEdges;
  previous?: RowEdges;
  current: RowEdges;
  next?: RowEdges;
}

/**
 * How far down to scroll a list that shows `viewHeight` pixels at a time.
 *
 * It starts at the earliest of the top of the list, the session's header, the
 * previous item, and the current item from which everything as far as the end
 * of the next item fits. So the session shows from its header until the
 * meeting is too far into it, and the previous item always shows but where
 * names are too long for all 3 items to fit.
 */
export function followScrollTop({ session, previous, current, next }: FollowedRows, viewHeight: number): number {
  const end = (next ?? current).bottom;
  const tops = [session, previous, current].flatMap((row) => (row ? [row.top] : []));
  // Sorted, as the item before a session's first comes before the header.
  const starts = [0, ...tops].sort((a, b) => a - b);
  return starts.find((start) => end - start <= viewHeight) ?? current.top;
}

/**
 * The next session to come after the item with id `currentId`, and how many
 * items it has, or undefined when there is none or no item is current.
 */
export function comingSession(
  agenda: readonly AgendaEntry[],
  currentId: string | undefined,
): { session: Session; itemCount: number } | undefined {
  if (currentId === undefined) return undefined;
  const currentIndex = agenda.findIndex((entry) => entry.id === currentId);
  const toCome = agenda.slice(currentIndex + 1);
  const start = toCome.findIndex(isSession);
  if (start === -1) return undefined;
  const [session, ...rest] = toCome.slice(start) as [Session, ...AgendaEntry[]];
  const end = rest.findIndex(isSession);
  return { session, itemCount: end === -1 ? rest.length : end };
}
