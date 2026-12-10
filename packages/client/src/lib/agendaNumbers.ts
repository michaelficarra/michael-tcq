import type { AgendaEntry } from '@tcq/shared';
import { isAgendaItem } from '@tcq/shared';

/**
 * Each agenda item's number, keyed by its id: its 1-based position among
 * the agenda's items. Sessions aren't counted, so grouping items into
 * sessions leaves no gaps in the numbering. The Agenda tab, the now card,
 * and the Log tab all number items this way, so a number means the same
 * item wherever it appears.
 */
export function agendaItemNumbers(agenda: readonly AgendaEntry[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const entry of agenda) {
    if (isAgendaItem(entry)) numbers.set(entry.id, numbers.size + 1);
  }
  return numbers;
}
