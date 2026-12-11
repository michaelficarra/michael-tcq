/**
 * Socket.IO event logging helpers.
 *
 * `denormalisePayload` swaps entity IDs (agenda entry ids, queue entry ids,
 * poll option ids, usernames) for the entities they reference in the
 * current meeting state. Each entry in the log is then self-contained —
 * an operator reading `agenda:reorder` sees the full item being moved
 * without having to cross-reference a separate state dump.
 *
 * `truncateForLog` bounds what a single logged payload can contribute to
 * the log, however large the client made it.
 *
 * `attributionFields` produces the nested `user` sub-struct used by
 * every log entry that names an acting user, so attribution stays
 * grouped rather than sprinkled across the top level.
 */

import type { MeetingState, UserKey } from '@tcq/shared';
import type { SessionUser } from './session.js';
import { findQueueEntry } from './meetings.js';
import { findUserByHandle } from './auth/githubUser.js';

/** Look up an agenda entry (item or session header) by id. */
function lookupAgendaEntry(meeting: MeetingState, id: unknown): unknown {
  if (typeof id !== 'string') return undefined;
  return meeting.agenda.find((e) => e.id === id);
}

/** Look up a user by handle (case-insensitive), returning the stored User if known. */
function lookupUser(meeting: MeetingState, username: unknown): unknown {
  if (typeof username !== 'string') return undefined;
  return findUserByHandle(meeting, username);
}

/**
 * Resolve a `UserSelection` (chair/presenter wire ref) to its stored User for
 * readable logging — `{provider,accountId}` via the meeting's users map,
 * `{handle}` via a handle scan. Falls back to the raw selection when unknown.
 */
function lookupSelection(meeting: MeetingState, sel: unknown): unknown {
  if (sel && typeof sel === 'object') {
    if ('handle' in sel && typeof sel.handle === 'string') {
      return findUserByHandle(meeting, sel.handle) ?? sel;
    }
    if ('provider' in sel && 'accountId' in sel) {
      const key = `${(sel as { provider: string }).provider}:${(sel as { accountId: string }).accountId}` as UserKey;
      return meeting.users[key] ?? sel;
    }
  }
  return sel;
}

/**
 * Replace entity IDs in an event payload with the entities they reference
 * in the given meeting state. Returns a shallow clone — the original is
 * left untouched so the downstream handler sees the raw payload it
 * expects. If the referenced entity can't be found (unknown id, meeting
 * not joined, etc.) the original scalar is preserved so the log entry
 * still shows something useful.
 */
export function denormalisePayload(event: string, payload: unknown, meeting: MeetingState | undefined): unknown {
  if (!meeting || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  const p: Record<string, unknown> = { ...(payload as Record<string, unknown>) };

  // Agenda item/session adds, edits, deletes, and reorders — id and
  // afterId reference entries in meeting.agenda (items and sessions share
  // the same id-space).
  if (
    event === 'agenda:add' ||
    event === 'session:add' ||
    event === 'agenda:edit' ||
    event === 'agenda:delete' ||
    event === 'agenda:reorder' ||
    event === 'session:edit' ||
    event === 'session:delete'
  ) {
    if ('id' in p) p.id = lookupAgendaEntry(meeting, p.id) ?? p.id;
    if ('afterId' in p && p.afterId != null) p.afterId = lookupAgendaEntry(meeting, p.afterId) ?? p.afterId;
  }

  // Queue entry edits, removes, reorders, and +1s — id/afterId reference
  // entries in meeting.queue.entries.
  if (event === 'queue:edit' || event === 'queue:remove' || event === 'queue:reorder' || event === 'queue:support') {
    if (typeof p.id === 'string') p.id = findQueueEntry(meeting, p.id) ?? p.id;
    if (typeof p.afterId === 'string') p.afterId = findQueueEntry(meeting, p.afterId) ?? p.afterId;
  }

  // queue:add — currentTopicSpeakerId references the CurrentTopic the
  // client saw at emit time.
  if (event === 'queue:add' && 'currentTopicSpeakerId' in p && p.currentTopicSpeakerId) {
    if (meeting.current.topic?.speakerId === p.currentTopicSpeakerId) {
      p.currentTopicSpeakerId = meeting.current.topic;
    }
  }

  // queue:restore — each entry's asUsername names its author.
  if (event === 'queue:restore' && Array.isArray(p.entries)) {
    p.entries = p.entries.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !('asUsername' in entry)) return entry;
      return { ...entry, asUsername: lookupUser(meeting, entry.asUsername) ?? entry.asUsername };
    });
  }

  // queue:next and queue:undoNext — currentSpeakerEntryId is the speaker id
  // the client last saw (precondition for idempotent advancement).
  if (
    (event === 'queue:next' || event === 'queue:undoNext') &&
    'currentSpeakerEntryId' in p &&
    p.currentSpeakerEntryId
  ) {
    if (meeting.current.speaker?.id === p.currentSpeakerEntryId) {
      p.currentSpeakerEntryId = meeting.current.speaker;
    }
  }

  // meeting:nextAgendaItem — currentAgendaItemId is the precondition
  // agenda item id (may be null on meeting start).
  if (event === 'meeting:nextAgendaItem' && 'currentAgendaItemId' in p && p.currentAgendaItemId) {
    p.currentAgendaItemId = lookupAgendaEntry(meeting, p.currentAgendaItemId) ?? p.currentAgendaItemId;
  }

  // poll:react — optionId references one of the active poll's options.
  if (event === 'poll:react' && 'optionId' in p && meeting.poll) {
    const opt = meeting.poll.options.find((o) => o.id === p.optionId);
    if (opt) p.optionId = opt;
  }

  // poll:approveRequest / poll:dismissRequest — id references a pending
  // poll request.
  if ((event === 'poll:approveRequest' || event === 'poll:dismissRequest') && 'id' in p) {
    const req = meeting.pollRequests?.find((r) => r.id === p.id);
    if (req) p.id = req;
  }

  // meeting:updateChairs — chairs is an array of UserSelections.
  if (event === 'meeting:updateChairs' && Array.isArray(p.chairs)) {
    p.chairs = p.chairs.map((sel) => lookupSelection(meeting, sel));
  }

  // agenda:add / agenda:edit — presenters is an array of UserSelections.
  if ((event === 'agenda:add' || event === 'agenda:edit') && Array.isArray(p.presenters)) {
    p.presenters = p.presenters.map((sel) => lookupSelection(meeting, sel));
  }

  return p;
}

/** The most characters of a string `truncateForLog` keeps. */
const MAX_LOGGED_STRING_LENGTH = 500;

/** The most elements of an array `truncateForLog` keeps. */
const MAX_LOGGED_ARRAY_LENGTH = 50;

/** How many levels of nesting `truncateForLog` descends before giving up. */
const MAX_LOGGED_DEPTH = 10;

/**
 * A copy of `value` small enough to log: strings longer than
 * `MAX_LOGGED_STRING_LENGTH` characters and arrays longer than
 * `MAX_LOGGED_ARRAY_LENGTH` elements are cut short, with a marker saying
 * how much was dropped, and anything nested deeper than `MAX_LOGGED_DEPTH`
 * is replaced with a marker. Applied to every logged event payload, since
 * the log line is written before the payload is validated.
 */
export function truncateForLog(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.length <= MAX_LOGGED_STRING_LENGTH) return value;
    const dropped = value.length - MAX_LOGGED_STRING_LENGTH;
    return `${value.slice(0, MAX_LOGGED_STRING_LENGTH)}… [${dropped} more characters]`;
  }
  if (!value || typeof value !== 'object') return value;
  if (depth >= MAX_LOGGED_DEPTH) return '[nested too deeply]';
  if (Array.isArray(value)) {
    const kept = value.slice(0, MAX_LOGGED_ARRAY_LENGTH).map((v) => truncateForLog(v, depth + 1));
    if (value.length > MAX_LOGGED_ARRAY_LENGTH) {
      kept.push(`… [${value.length - MAX_LOGGED_ARRAY_LENGTH} more elements]`);
    }
    return kept;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncateForLog(v, depth + 1)]));
}

/**
 * Produce the nested attribution sub-struct for an authenticated log
 * entry. Keyed under `user` so provider/accountId/handle/isAdmin never
 * float free at the top level alongside other unrelated fields.
 */
export function attributionFields(user: SessionUser): {
  user: { provider: string; accountId: string; handle?: string; isAdmin: boolean };
} {
  return {
    user: {
      provider: user.provider,
      accountId: user.accountId,
      handle: user.handle,
      isAdmin: user.isAdmin,
    },
  };
}
