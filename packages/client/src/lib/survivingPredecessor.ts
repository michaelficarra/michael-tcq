/**
 * The id of the nearest entry before `id` in `previous` that is still in
 * `current`, or null when there is none. Once someone else removes `id`, this
 * is the entry that marks the same place in the list, for a form that was to
 * put something after `id`, or a dialog in which it was chosen.
 */
export function survivingPredecessor(
  previous: readonly { id: string }[],
  current: readonly { id: string }[],
  id: string,
): string | null {
  const currentIds = new Set(current.map((e) => e.id));
  for (let i = previous.findIndex((e) => e.id === id) - 1; i >= 0; i--) {
    if (currentIds.has(previous[i].id)) return previous[i].id;
  }
  return null;
}
