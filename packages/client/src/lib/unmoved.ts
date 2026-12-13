/**
 * The items of `before` that are still in `after` without having moved past
 * one another: the most that keep the order they had. What is left out has
 * gone or been moved. When one item moves, that is the item, however far it
 * went, except when it only swapped with its neighbour, as then either of the
 * two could be the one that moved.
 */
export function unmoved<T>(before: readonly T[], after: readonly T[]): Set<T> {
  const indexBefore = new Map(before.map((item, index) => [item, index]));
  const kept = after.filter((item) => indexBefore.has(item));

  // The longest increasing run of old indices, by patience sorting. `ends[n]`
  // is where in `kept` the best run of n + 1 items ends so far: the one whose
  // last item came earliest. `previous` links each item back along its run.
  const ends: number[] = [];
  const previous: (number | undefined)[] = [];
  const oldIndex = (position: number) => indexBefore.get(kept[position])!;
  for (let position = 0; position < kept.length; position++) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (oldIndex(ends[middle]) < oldIndex(position)) low = middle + 1;
      else high = middle;
    }
    previous.push(low > 0 ? ends[low - 1] : undefined);
    ends[low] = position;
  }

  const items = new Set<T>();
  for (let position = ends.at(-1); position !== undefined; position = previous[position]) items.add(kept[position]);
  return items;
}
