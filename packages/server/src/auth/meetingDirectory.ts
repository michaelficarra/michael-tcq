/**
 * The user directory of a provider that offers TCQ none to search: the
 * provider's users whom the meeting already knows. ORCID, whose registry can
 * be searched, suggests these ahead of what it finds there.
 */

import type { DirectorySuggestion, MeetingState } from '@tcq/shared';
import { normaliseForMatch } from '../matchText.js';
import type { DirectoryCapability } from './provider.js';

/**
 * The first `limit` of the meeting's users from `provider` with `query` in their
 * name, organisation, handle, or account ID, whatever its case, spacing, and
 * accents. An empty query matches everyone.
 *
 * Unlike GitHub's directory, it never matches letters that are apart. Nobody
 * picks from what an import finds, and "Ray" isn't Brittany.
 */
export function matchMeetingUsers(
  provider: string,
  meeting: MeetingState | undefined,
  query: string,
  limit: number,
): DirectorySuggestion[] {
  const wanted = normaliseForMatch(query);
  const matches: DirectorySuggestion[] = [];
  for (const user of Object.values(meeting?.users ?? {})) {
    if (matches.length >= limit) break;
    if (user.provider !== provider) continue;
    const fields = [user.name, user.organisation, user.handle ?? '', user.accountId];
    if (fields.some((field) => normaliseForMatch(field).includes(wanted))) matches.push({ user, badge: 'meeting' });
  }
  return matches;
}

/** The directory that `matchMeetingUsers` makes for `provider`. */
export function meetingDirectory(provider: string): DirectoryCapability {
  return {
    async searchUsers(_searcher, query, meeting, limit) {
      return matchMeetingUsers(provider, meeting, query, limit);
    },

    searchUsersLocal(_searcher, query, meeting, limit) {
      return matchMeetingUsers(provider, meeting, query, limit);
    },

    resolvePresenterFromDirectory(_searcher, query, meeting) {
      const matches = matchMeetingUsers(provider, meeting, query, 2);
      return matches.length === 1 ? matches[0] : null;
    },

    async warmDirectory() {
      // Nothing to fetch.
    },
  };
}
