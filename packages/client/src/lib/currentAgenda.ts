import type { AgendaEntry, MeetingState } from '@tcq/shared';
import { isAgendaItem, isSession } from '@tcq/shared';

/**
 * The part of the agenda worth seeing beside the queue, or `null` when there
 * is nothing to show: while the agenda has no items, and once the meeting has
 * concluded.
 *
 * It runs from the current session's header to the end of the agenda. The
 * session's finished items are kept, as context for the current one, but
 * earlier sessions are left to the Agenda tab. Where there is no current
 * session to start at, it is the whole agenda: before the meeting starts, and
 * while the current item comes before any session.
 */
export function currentAgenda({ agenda, current }: Pick<MeetingState, 'agenda' | 'current'>): AgendaEntry[] | null {
  if (!agenda.some(isAgendaItem)) return null;
  if (current.agendaItemId === undefined) return current.startedAt === undefined ? agenda : null;

  const currentIndex = agenda.findIndex((entry) => entry.id === current.agendaItemId);
  const sessionIndex = agenda.findLastIndex((entry, index) => index < currentIndex && isSession(entry));
  return sessionIndex <= 0 ? agenda : agenda.slice(sessionIndex);
}
