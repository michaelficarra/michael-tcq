/**
 * Whether `active` is true, or was until a moment ago (DEBOUNCE_MS).
 *
 * For what is under something that a press puts away: the second tap of a
 * double tap lands there, so it should ignore presses for as long as this holds.
 */

import { useEffect, useState } from 'react';
import { DEBOUNCE_MS } from './useActionPause.js';

export function useLingering(active: boolean): boolean {
  const [lingering, setLingering] = useState(active);
  // Adjusted while rendering, so that it holds from the first render in which
  // `active` no longer does.
  if (active && !lingering) setLingering(true);
  useEffect(() => {
    if (active || !lingering) return;
    const timer = setTimeout(() => setLingering(false), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, lingering]);
  return lingering;
}
