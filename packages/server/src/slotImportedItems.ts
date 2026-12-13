import type { AgendaEntry, DirectorySuggestion } from '@tcq/shared';
import {
  agendaAsOf,
  computePastSessions,
  exceedsCapacity,
  isAgendaItem,
  isSession,
  MS_PER_MINUTE,
  passedEntries,
} from '@tcq/shared';
import { mapImportedPresenters } from './importAgendaEntries.js';
import type { ParsedAgendaItem } from './parseAgenda.js';
import type { MeetingManager } from './meetings.js';

/** Mutable placement state for one session header's contiguous run. */
export interface SessionSlotState {
  sessionId: string;
  /** The session's capacity, in whole minutes. */
  capacity: number;
  /** Exact milliseconds taken up by the items in this session's run so far. */
  usedMs: number;
  /** Agenda entry id after which the next slotted item should be inserted. */
  insertAfterId: string;
}

/**
 * Derive per-session placement state from the current agenda order. Each
 * session's `usedMs` is the exact run total of the items that follow it up to
 * the next session header (or end). Items without a duration count as 0,
 * matching containment.
 */
export function buildSessionSlotStates(agenda: AgendaEntry[]): SessionSlotState[] {
  const slots: SessionSlotState[] = [];
  let current: SessionSlotState | null = null;

  for (const entry of agenda) {
    if (isSession(entry)) {
      current = {
        sessionId: entry.id,
        capacity: entry.capacity,
        usedMs: 0,
        insertAfterId: entry.id,
      };
      slots.push(current);
    } else if (isAgendaItem(entry) && current) {
      current.usedMs += entry.durationMs ?? 0;
      current.insertAfterId = entry.id;
    }
  }

  return slots;
}

/**
 * First session in agenda order that an item of `durationMs` fits into
 * without overflowing, if any. Uses the same overflow rule as the client's
 * containment display (`exceedsCapacity`), so a slotted item is also shown
 * as fitting in its session.
 */
export function findSessionSlotForDuration(slots: SessionSlotState[], durationMs: number): SessionSlotState | null {
  for (const slot of slots) {
    if (!exceedsCapacity(slot.usedMs + durationMs, slot.capacity)) return slot;
  }
  return null;
}

/**
 * Add URL-parsed agenda items to a meeting. When `slotIntoSessions` is true,
 * each imported item is inserted into the first session (in agenda order)
 * that isn't over and whose run still has enough remaining capacity, as its
 * header on the Agenda tab has it, counting any time that the current item has
 * run over its estimate; otherwise it is appended after the current tail.
 * Imported items keep their source order and existing agenda entries are never
 * moved.
 *
 * Items with no parsed presenters are created with an empty presenter list;
 * the chair can edit one in afterwards if desired.
 */
export function applyUrlImport(
  meetingManager: MeetingManager,
  meetingId: string,
  items: ParsedAgendaItem[],
  resolvedPresenters: Map<string, DirectorySuggestion>,
  slotIntoSessions = false,
): number {
  const meeting = meetingManager.get(meetingId);
  if (!meeting) return 0;

  const { agenda, current } = meeting;
  // The meeting would never reach an item placed in a session that is over.
  const past = computePastSessions(agenda, passedEntries(meeting));
  const slots = slotIntoSessions
    ? buildSessionSlotStates(agendaAsOf(agenda, current, Date.now())).filter(({ sessionId }) => !past.has(sessionId))
    : [];

  for (const item of items) {
    const presenters = mapImportedPresenters(item.presenters, resolvedPresenters);
    const slot = findSessionSlotForDuration(slots, (item.duration ?? 0) * MS_PER_MINUTE);
    // Add the item where it belongs, rather than moving it there afterwards: an
    // item added after all the others resumes a concluded meeting.
    const created = meetingManager.addAgendaItem(meetingId, item.name, presenters, item.duration, slot?.insertAfterId);
    if (!created || !slot) continue;
    slot.insertAfterId = created.id;
    slot.usedMs += created.durationMs ?? 0;
  }

  return items.length;
}
