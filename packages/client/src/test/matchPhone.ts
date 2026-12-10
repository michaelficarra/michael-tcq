/**
 * Test helper that makes `window.matchMedia` say whether the viewport is
 * phone-sized, for code that checks the phone layout in script (see
 * `PHONE_MEDIA_QUERY`). jsdom has no layout, and the test setup stubs
 * matchMedia to match nothing, so without this every test sees a wide
 * screen.
 *
 * Returns a function that puts the previous matchMedia back.
 */

import { PHONE_MEDIA_QUERY } from '../hooks/usePhoneLayout.js';

export function matchPhone(matches: boolean): () => void {
  const previous = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = previous(query);
    return query === PHONE_MEDIA_QUERY ? { ...list, matches } : list;
  };
  return () => {
    window.matchMedia = previous;
  };
}
