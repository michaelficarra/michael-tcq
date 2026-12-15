import type { AgendaDocumentEntry, AgendaEntry, DirectorySuggestion } from '@tcq/shared';
import {
  agendaAsOf,
  computePastSessions,
  exceedsCapacity,
  isAgendaItem,
  isSession,
  MS_PER_MINUTE,
  passedEntries,
} from '@tcq/shared';
import { mapImportedPresenters, presentersOf } from './importAgendaEntries.js';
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
 * Add the entries of an imported agenda to a meeting, and count them. They are
 * appended after the current tail, in their source order. When
 * `slotIntoSessions` is true, though, each item is first offered to the
 * sessions that were already there, and inserted into the first of them (in
 * agenda order) that isn't over and whose run still has enough remaining
 * capacity, as its header on the Agenda tab has it, counting any time that the
 * current item has run over its estimate. Existing agenda entries are never
 * moved.
 *
 * Items with no parsed presenters are created with an empty presenter list;
 * the chair can edit one in afterwards if desired.
 */
export function applyImport(
  meetingManager: MeetingManager,
  meetingId: string,
  entries: AgendaDocumentEntry[],
  resolvedPresenters: Map<string, DirectorySuggestion>,
  slotIntoSessions = false,
): { items: number; sessions: number } {
  const added = { items: 0, sessions: 0 };
  const meeting = meetingManager.get(meetingId);
  if (!meeting) return added;

  const { agenda, current } = meeting;
  // The meeting would never reach an item placed in a session that is over.
  const past = computePastSessions(agenda, passedEntries(meeting));
  const slots = slotIntoSessions
    ? buildSessionSlotStates(agendaAsOf(agenda, current, Date.now())).filter(({ sessionId }) => !past.has(sessionId))
    : [];

  for (const entry of entries) {
    if (entry.type === 'session') {
      meetingManager.addSession(meetingId, entry.name, entry.capacity);
      added.sessions += 1;
      continue;
    }
    added.items += 1;
    const presenters = mapImportedPresenters(presentersOf(entry), resolvedPresenters);
    const slot = findSessionSlotForDuration(slots, (entry.duration ?? 0) * MS_PER_MINUTE);
    // Add the item where it belongs, rather than moving it there afterwards: an
    // item added after all the others is one for a concluded meeting to resume with.
    const created = meetingManager.addAgendaItem(
      meetingId,
      entry.name,
      presenters,
      entry.duration,
      slot?.insertAfterId,
    );
    if (!created || !slot) continue;
    slot.insertAfterId = created.id;
    slot.usedMs += created.durationMs ?? 0;
  }

  return added;
}
