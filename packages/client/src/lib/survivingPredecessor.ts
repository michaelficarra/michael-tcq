import type { AgendaEntry } from '@tcq/shared';

/**
 * The id of the nearest entry before `id` in `previous` that is still in
 * `current`, or null when there is none. Once another chair deletes `id`,
 * this is the entry that marks the same place in the agenda, for a form or
 * dialog that was to put something after `id`.
 */
export function survivingPredecessor(
  previous: readonly AgendaEntry[],
  current: readonly AgendaEntry[],
  id: string,
): string | null {
  const currentIds = new Set(current.map((e) => e.id));
  for (let i = previous.findIndex((e) => e.id === id) - 1; i >= 0; i--) {
    if (currentIds.has(previous[i].id)) return previous[i].id;
  }
  return null;
}
