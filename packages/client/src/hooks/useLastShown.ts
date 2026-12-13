import { useState } from 'react';

/**
 * `item`, or while that is null, the last it was before: what a dialog for an
 * item was last about, for it to go on saying through its closing animation.
 * Null until there has been an item.
 */
export function useLastShown<T>(item: T | null): T | null {
  // Adjusted while rendering.
  const [last, setLast] = useState(item);
  if (item !== null && item !== last) setLast(item);
  return item ?? last;
}
