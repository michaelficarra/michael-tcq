/**
 * Whether a CSS media query matches, kept up to date as the window changes.
 * For what renders where; how a thing looks at a given width belongs in CSS.
 */

import { useCallback, useSyncExternalStore } from 'react';

// `matchMedia` is looked up on each call rather than once at load, so that
// tests can replace it.
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
