/**
 * Test helper that says whether the viewport is phone-sized, for code that
 * checks the phone layout in script (see `PHONE_MEDIA_QUERY`). Without it
 * every test sees a wider screen.
 *
 * Returns a function that puts the previous matchMedia back.
 */

import { PHONE_MEDIA_QUERY } from '../hooks/usePhoneLayout.js';
import { matchMediaQuery } from './matchMediaQuery.js';

export function matchPhone(matches: boolean): () => void {
  return matchMediaQuery(PHONE_MEDIA_QUERY, matches);
}
