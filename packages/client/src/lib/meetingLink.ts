/**
 * Meeting links: building the link the Share dialog hands out, and reading a
 * meeting ID back out of whatever someone pastes into the home page's join
 * field. They live together so the format and its parser can't drift apart.
 */

import { canonicalMeetingId } from '@tcq/shared';

/** The ID-bearing path segment of a meeting link, up to its query or fragment. */
const MEETING_PATH = /\/meeting\/([^/?#\s]+)/i;

/** The link to a meeting's page on `origin`, by default this page's. */
export function meetingUrl(meetingId: string, origin = window.location.origin): string {
  return `${origin}/meeting/${encodeURIComponent(meetingId)}`;
}

/**
 * The meeting ID that `input` names: the ID in a meeting link, with or
 * without its scheme, host, query, or fragment, or else the whole input as a
 * bare ID. A link from any host is read, because joining checks that the ID
 * exists on this server anyway. Surrounding whitespace is ignored, and so is
 * the letter case.
 */
export function meetingIdFromInput(input: string): string {
  return canonicalMeetingId(idNamedBy(input.trim()));
}

function idNamedBy(trimmed: string): string {
  const segment = MEETING_PATH.exec(trimmed)?.[1];
  if (segment === undefined) return trimmed;
  try {
    return decodeURIComponent(segment);
  } catch {
    // A malformed escape can't be decoded, so it can't name an encoded ID;
    // keep it as typed, and joining reports that no such meeting exists.
    return segment;
  }
}
