import type { MeetingState } from '@tcq/shared';
import { isAgendaItem, meetingConcluded } from '@tcq/shared';

/**
 * Where a meeting stands while no agenda item is current:
 *
 * - `no-agenda`: it can't start until its agenda has an item to start on;
 * - `not-started`: it is ready for a chair to start it;
 * - `paused`: a session has ended, or an item has been added since the last one
 *   ended, and a chair has yet to resume it;
 * - `concluded`: a chair has advanced past the last item.
 */
export type IdleStatus = 'no-agenda' | 'not-started' | 'paused' | 'concluded';

/** What the now card, and on a phone's Queue tab the now strip, says of each status. */
export const IDLE_STATUS_HEADINGS: Record<IdleStatus, string> = {
  'no-agenda': 'No agenda yet',
  'not-started': 'This meeting hasn’t started',
  paused: 'This meeting is paused',
  concluded: 'This meeting has concluded',
};

/** Where the meeting stands, or `null` while an agenda item is current. */
export function idleStatus({ agenda, current }: Pick<MeetingState, 'agenda' | 'current'>): IdleStatus | null {
  if (current.agendaItemId !== undefined) return null;
  // Both checked before the agenda, whose items may all have been deleted since.
  if (current.paused) return 'paused';
  if (meetingConcluded(current)) return 'concluded';
  return agenda.some(isAgendaItem) ? 'not-started' : 'no-agenda';
}
