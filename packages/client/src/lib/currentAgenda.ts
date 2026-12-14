import type { AgendaEntry, MeetingState } from '@tcq/shared';
import { isAgendaItem, isSession, meetingConcluded, nextAgendaItem } from '@tcq/shared';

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
 *
 * While the meeting is paused, it runs from the session that it will resume
 * with, or if there is nothing left to resume with, from the last one.
 */
export function currentAgenda({ agenda, current }: Pick<MeetingState, 'agenda' | 'current'>): AgendaEntry[] | null {
  if (!agenda.some(isAgendaItem)) return null;
  if (meetingConcluded(current)) return null;
  if (current.agendaItemId === undefined && !current.paused) return agenda;

  const itemId = current.agendaItemId ?? nextAgendaItem({ agenda, current })?.id;
  const itemIndex = itemId === undefined ? agenda.length : agenda.findIndex((entry) => entry.id === itemId);
  const sessionIndex = agenda.findLastIndex((entry, index) => index < itemIndex && isSession(entry));
  return sessionIndex <= 0 ? agenda : agenda.slice(sessionIndex);
}
