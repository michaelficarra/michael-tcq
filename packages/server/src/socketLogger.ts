/**
 * Socket.IO event logging helpers.
 *
 * `denormalisePayload` swaps entity IDs (agenda entry ids, queue entry ids,
 * point of order ids, poll option ids, accounts) for the entities they
 * reference in the current meeting state. Each entry in the log is then
 * self-contained — an operator reading `agenda:reorder` sees the full item
 * being moved without having to cross-reference a separate state dump.
 *
 * `truncateForLog` bounds what a single logged payload can contribute to
 * the log, however large the client made it.
 *
 * `attributionFields` produces the nested `user` sub-struct used by
 * every log entry that names an acting user, so attribution stays
 * grouped rather than sprinkled across the top level.
 *
 * `handleEvent` and `logRefusal` record which events were refused, and
 * `logRefusedHandshakes` which connections were.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Server } from 'socket.io';
import type { MeetingState, UserKey } from '@tcq/shared';
import { info, log, warning } from './logger.js';
import type { SessionUser } from './session.js';
import { findCalledEntry, findQueueEntry } from './meetings.js';

/** Look up an agenda entry (item or session header) by id. */
function lookupAgendaEntry(meeting: MeetingState, id: unknown): unknown {
  if (typeof id !== 'string') return undefined;
  return meeting.agenda.find((e) => e.id === id);
}

/**
 * Add the handle to a `UserSelection` (chair/presenter wire ref) that names an
 * account, if the meeting has its user. The rest of their record, such as
 * their email address, isn't needed to tell who they are, so it stays out of
 * the log. A typed name is logged as it was typed: which account it refers to
 * is for the event's handler to work out.
 */
function lookupSelection(meeting: MeetingState, sel: unknown): unknown {
  if (sel && typeof sel === 'object' && 'provider' in sel && 'accountId' in sel) {
    const key = `${(sel as { provider: string }).provider}:${(sel as { accountId: string }).accountId}` as UserKey;
    const user = meeting.users[key];
    return user ? { provider: user.provider, accountId: user.accountId, handle: user.handle } : sel;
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
    event === 'agenda:setSavedQueue' ||
    event === 'agenda:delete' ||
    event === 'agenda:reorder' ||
    event === 'session:edit' ||
    event === 'session:delete'
  ) {
    if ('id' in p) p.id = lookupAgendaEntry(meeting, p.id) ?? p.id;
    if ('afterId' in p && p.afterId != null) p.afterId = lookupAgendaEntry(meeting, p.afterId) ?? p.afterId;
  }

  // Queue entry edits, removes, reorders, and +1s — id/afterId reference
  // entries in meeting.queue.entries. One that is edited or given up on can
  // also have been called, and is then the current turn.
  const mayBeCalled = event === 'queue:edit' || event === 'queue:abandon';
  if (mayBeCalled || event === 'queue:remove' || event === 'queue:reorder' || event === 'queue:support') {
    const called = mayBeCalled && typeof p.id === 'string' ? findCalledEntry(meeting, p.id) : undefined;
    if (typeof p.id === 'string') p.id = findQueueEntry(meeting, p.id) ?? called ?? p.id;
    if (typeof p.afterId === 'string') p.afterId = findQueueEntry(meeting, p.afterId) ?? p.afterId;
  }

  // A point of order's reason, +1s, and end — id references one that is up.
  if (['pointOfOrder:edit', 'pointOfOrder:support', 'pointOfOrder:remove', 'pointOfOrder:abandon'].includes(event)) {
    p.id = meeting.pointsOfOrder?.find((point) => point.id === p.id) ?? p.id;
  }

  // queue:add — currentTopicSpeakerId references the CurrentTopic the
  // client saw at emit time.
  if (event === 'queue:add' && 'currentTopicSpeakerId' in p && p.currentTopicSpeakerId) {
    if (meeting.current.topic?.speakerId === p.currentTopicSpeakerId) {
      p.currentTopicSpeakerId = meeting.current.topic;
    }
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

  // meeting:nextAgendaItem, and agenda:reorder to come next —
  // currentAgendaItemId is the precondition agenda item id (null while there is
  // no current item, as on meeting start).
  if ((event === 'meeting:nextAgendaItem' || event === 'agenda:reorder') && p.currentAgendaItemId) {
    p.currentAgendaItemId = lookupAgendaEntry(meeting, p.currentAgendaItemId) ?? p.currentAgendaItemId;
  }

  // meeting:nextAgendaItem — nextItemId is the item to come next, if one was
  // chosen, and the continuation's afterId, if one is asked for, is the entry it
  // goes after.
  if (event === 'meeting:nextAgendaItem') {
    if (p.nextItemId) p.nextItemId = lookupAgendaEntry(meeting, p.nextItemId) ?? p.nextItemId;
    if (p.continuation && typeof p.continuation === 'object' && 'afterId' in p.continuation) {
      const { afterId } = p.continuation;
      p.continuation = { ...p.continuation, afterId: lookupAgendaEntry(meeting, afterId) ?? afterId };
    }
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

  // meeting:addChair — user is a UserSelection.
  if (event === 'meeting:addChair') p.user = lookupSelection(meeting, p.user);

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

/** Which event is being handled, in the fields that every entry about it has. */
interface EventFields {
  event: string;
  socketId: string;
  user: ReturnType<typeof attributionFields>['user'];
  meetingId?: string;
}

/** The event being handled, for as long as its handler runs, however long that waits for anything. */
const currentEvent = new AsyncLocalStorage<EventFields>();

/** Call `next`, which goes on to handle an event, so that `logRefusal` can name the event. */
export function handleEvent(fields: EventFields, next: () => void): void {
  currentEvent.run(fields, next);
}

/**
 * Log that the event being handled was refused, and why. Its `socket_event`
 * entry is written before its handler runs, so can't say. Most refusals are of
 * honest mistakes, such as acting on what another chair has just deleted.
 */
export function logRefusal(reason: string, severity: 'INFO' | 'WARNING' = 'INFO'): void {
  log(severity, 'socket_event_refused', { ...currentEvent.getStore(), reason });
}

/** What Socket.IO says of a connection that it wouldn't open. */
interface ConnectionError {
  req?: { headers: Record<string, string | string[] | undefined> };
  message: string;
  context?: { name?: string };
}

/**
 * Log the connections that Socket.IO refuses to open, such as those from pages
 * of other sites. It answers them itself, so they never reach the access log.
 */
export function logRefusedHandshakes(io: Server): void {
  io.engine.on('connection_error', ({ req, message, context }: ConnectionError) => {
    // `onHandshake` has already logged what went wrong, which isn't passed on to here.
    if (context?.name === 'MIDDLEWARE_FAILURE') return;
    // A page that was connected before the server restarted, and will connect again.
    const write = message === 'Session ID unknown' ? info : warning;
    write('socket_handshake_refused', {
      reason: message,
      origin: truncateForLog(req?.headers.origin),
      userAgent: truncateForLog(req?.headers['user-agent']),
    });
  });
}
