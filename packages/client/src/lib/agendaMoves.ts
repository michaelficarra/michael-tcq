/**
 * Moving an agenda item or session from its ⋯ menu (see `moves`).
 */

import { isSession, type AgendaEntry } from '@tcq/shared';
import type { Containment } from './containment.js';
import { placeName, type EntryMoves, type GroupEnd, type GroupEnds } from './moves.js';

/** The id of the place at the start of the agenda. Every other goes by the id of the entry it follows. */
export const AT_START = '';

/**
 * How the entry with `id` can be moved around `agenda`, or null if it isn't
 * there. `itemNumbers` gives each item's number, as the list shows it.
 */
export function agendaMoves(
  agenda: readonly AgendaEntry[],
  itemNumbers: ReadonlyMap<string, number>,
  id: string,
): EntryMoves | null {
  const index = agenda.findIndex((entry) => entry.id === id);
  if (index === -1) return null;
  return {
    name: agenda[index].name,
    places: [
      { id: AT_START, label: 'At the start' },
      ...agenda
        .filter((entry) => entry.id !== id)
        .map((entry) => ({
          id: entry.id,
          label: isSession(entry)
            ? `After session ${placeName(entry.name)}`
            : `After ${itemNumbers.get(entry.id)}. ${placeName(entry.name)}`,
        })),
    ],
    current: index > 0 ? agenda[index - 1].id : AT_START,
  };
}

/** The entries that an agenda item moves to the top or the bottom of. */
export interface AgendaGroup {
  /** What the group is called in "To the top of …". */
  name: string;
  /** The entry that the group comes just after: its session's header, or null at the start of the agenda. */
  afterId: string | null;
  firstId: string;
  lastId: string;
}

/**
 * The group of each item of `agenda`, by the item's id: its session's run of
 * items, from `runItems` (see `computeContainment`), or the whole agenda for
 * an item above every session. Sessions have none. A header moves without
 * the items below it, so sending one to an end would leave its items to the
 * session above.
 */
export function agendaGroups(
  agenda: readonly AgendaEntry[],
  runItems: Containment['runItems'],
): ReadonlyMap<string, AgendaGroup> {
  const groups = new Map<string, AgendaGroup>();
  if (agenda.length === 0) return groups;
  let group: AgendaGroup = {
    name: 'the agenda',
    afterId: null,
    firstId: agenda[0].id,
    lastId: agenda[agenda.length - 1].id,
  };
  for (const entry of agenda) {
    if (!isSession(entry)) {
      groups.set(entry.id, group);
      continue;
    }
    const run = runItems.get(entry.id);
    if (run?.length) {
      group = { name: 'the session', afterId: entry.id, firstId: run[0].id, lastId: run[run.length - 1].id };
    }
  }
  return groups;
}

/** Whether the item with `id` can go to either end of its group. */
export function agendaGroupEnds({ name, firstId, lastId }: AgendaGroup, id: string): GroupEnds {
  const blocked = (end: GroupEnd, occupantId: string) =>
    occupantId === id ? `The item is already at the ${end} of ${name}` : null;
  return { group: name, blocked: { top: blocked('top', firstId), bottom: blocked('bottom', lastId) } };
}
