import type { AgendaItem } from '@tcq/shared';

/**
 * What to call the step that ends the current agenda item, on the chair dock's
 * button and in the dialog it opens.
 *
 * @param next The item that comes next, if there is one (see `nextAgendaItem`).
 * @param pauses Whether the meeting pauses before it (see `endsSession`).
 */
export function agendaStepLabel(next: AgendaItem | undefined, pauses: boolean): string {
  if (!next) return 'Conclude meeting';
  return pauses ? 'Conclude session' : 'Next Agenda Item';
}
