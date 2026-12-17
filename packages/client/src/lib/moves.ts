/**
 * Moving an entry of the agenda or the queue from its ⋯ menu rather than by
 * dragging it: what the 2 lists tell the Move dialog (MoveEntryDialog) and
 * the menus' move items (`moveMenuEntries`), which they share. Each list
 * works these out for itself, in `agendaMoves` and `queueMoves`.
 */

import { isolate } from '@tcq/shared';
import { plainDisplayText } from './zonedDateTime.js';

/** A place that an entry could be moved to, as the Move dialog lists it. */
export interface MovePlace {
  /** Tells the place from the entry's others, and stays the same while its list changes around it. */
  id: string;
  label: string;
  /** The heading the place is listed under. Places under the same one are listed together. */
  group?: string;
  /** What else moving there would do, which the dialog shows while the place is chosen, in the classes given. */
  note?: { text: string; className: string };
}

/** How one entry can be moved. */
export interface EntryMoves {
  /** The entry's name or topic, in markdown. */
  name: string;
  /** Every place it could go, where it is now among them, in order. There is always at least one. */
  places: readonly MovePlace[];
  /** The id of the place where it is now. */
  current: string;
  /**
   * Where it would come next in the meeting, for an agenda item that can be
   * brought forward to there. The Move dialog offers that first, above the list
   * of places.
   */
  next?: NextPlace;
}

/** The place that makes an agenda item the next to be discussed. */
export interface NextPlace {
  /** Which of the entry's places it is. */
  placeId: string;
  /** Where that is, and what makes it next. */
  label: string;
}

/** An end of the group that an entry belongs to. */
export type GroupEnd = 'top' | 'bottom';

/** Whether an entry can go straight to either end of its group. */
export interface GroupEnds {
  /** What the group is called in "To the top of …". */
  group: string;
  /** Why the entry can't go to each end, or null if it can. */
  blocked: Readonly<Record<GroupEnd, string | null>>;
}

/** The longest name a place gives before shortening it. */
const MAX_PLACE_NAME_LENGTH = 80;

/** The markdown `name` as plain text, shortened to fit in the name of a place, and isolated from the rest of it. */
export function placeName(name: string): string {
  const plain = plainDisplayText(name);
  return isolate(plain.length > MAX_PLACE_NAME_LENGTH ? `${plain.slice(0, MAX_PLACE_NAME_LENGTH - 1)}…` : plain);
}
