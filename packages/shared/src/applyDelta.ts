/**
 * Pure transformation: take a `MeetingState` and a typed delta action,
 * return the new `MeetingState`. Used both by the client reducer (which
 * wraps it with React state-management plumbing) and by the test
 * harness that verifies the client and server stay in sync byte-for-byte.
 *
 * Keeping this in `@tcq/shared` ensures there is exactly one
 * implementation of "how a delta updates state" and that it can be
 * exercised against the server's authoritative state without depending
 * on React or any DOM environment.
 */

import type {
  AgendaAddedDelta,
  AgendaAdvancedDelta,
  AgendaDeletedDelta,
  AgendaEditedDelta,
  AgendaEpilogueSetDelta,
  AgendaPrologueSetDelta,
  AgendaReorderedDelta,
  ChairsUpdatedDelta,
  MeetingTitleSetDelta,
  PollReactedDelta,
  PollRequestRemovedEvent,
  PollRequestedEvent,
  PollStartedDelta,
  PollStoppedDelta,
  QueueAddedDelta,
  QueueClosedChangedDelta,
  QueueEditedDelta,
  QueueRemovedDelta,
  QueueReorderedDelta,
  QueueSupportedDelta,
  SpeakerAdvancedDelta,
} from './messages.js';
import type { AgendaEntry, MeetingState, PollRequest, QueueEntry, User, UserKey } from './types.js';

/**
 * Discriminated union of all delta-shaped actions. The `type` matches
 * the corresponding `ServerToClientEvents` event name 1:1, which makes
 * dispatching from a socket listener a no-op rename.
 */
export type MeetingDeltaAction =
  | { type: 'chairs:updated'; delta: ChairsUpdatedDelta }
  | { type: 'meeting:titleSet'; delta: MeetingTitleSetDelta }
  | { type: 'agenda:added'; delta: AgendaAddedDelta }
  | { type: 'agenda:edited'; delta: AgendaEditedDelta }
  | { type: 'agenda:deleted'; delta: AgendaDeletedDelta }
  | { type: 'agenda:reordered'; delta: AgendaReorderedDelta }
  | { type: 'agenda:prologueSet'; delta: AgendaPrologueSetDelta }
  | { type: 'agenda:epilogueSet'; delta: AgendaEpilogueSetDelta }
  | { type: 'queue:added'; delta: QueueAddedDelta }
  | { type: 'queue:edited'; delta: QueueEditedDelta }
  | { type: 'queue:removed'; delta: QueueRemovedDelta }
  | { type: 'queue:supported'; delta: QueueSupportedDelta }
  | { type: 'queue:reordered'; delta: QueueReorderedDelta }
  | { type: 'queue:closedChanged'; delta: QueueClosedChangedDelta }
  | { type: 'speaker:advanced'; delta: SpeakerAdvancedDelta }
  | { type: 'agenda:advanced'; delta: AgendaAdvancedDelta }
  | { type: 'poll:started'; delta: PollStartedDelta }
  | { type: 'poll:stopped'; delta: PollStoppedDelta }
  | { type: 'poll:reacted'; delta: PollReactedDelta };

/** Whether 2 records of a user say the same. Every field of a user is a primitive. */
function isSameUserRecord(a: User, b: User): boolean {
  const fields = Object.keys({ ...a, ...b }) as (keyof User)[];
  return fields.every((field) => a[field] === b[field]);
}

/**
 * Merge the user records carried by a delta into the meeting's local `users`
 * cache, where each replaces any older record of the same user.
 *
 * Most deltas repeat records the meeting already has. What hasn't changed,
 * up to the whole cache, is returned as the same object, so that the client
 * doesn't render everything that shows a user again.
 */
function mergeUsers(current: Record<UserKey, User>, added: Record<UserKey, User> | undefined): Record<UserKey, User> {
  const changed = (Object.entries(added ?? {}) as [UserKey, User][]).filter(
    ([key, user]) => !(key in current) || !isSameUserRecord(current[key], user),
  );
  return changed.length === 0 ? current : { ...current, ...Object.fromEntries(changed) };
}

/**
 * Return `agenda` with `entry` placed as `agenda:added` says: appended
 * when `afterId` is absent, first when it is null, and just after the
 * entry it names otherwise. Deltas apply in version order, so the named
 * entry is always present; if it somehow isn't, appending keeps the new
 * entry rather than dropping it.
 */
function insertAfter(agenda: AgendaEntry[], entry: AgendaEntry, afterId: string | null | undefined): AgendaEntry[] {
  if (afterId === null) return [entry, ...agenda];
  const index = afterId === undefined ? -1 : agenda.findIndex((e) => e.id === afterId);
  if (index === -1) return [...agenda, entry];
  return [...agenda.slice(0, index + 1), entry, ...agenda.slice(index + 1)];
}

/**
 * Return `meeting` with its `pollRequests` replaced by `requests`. An
 * empty list drops the key entirely — `pollRequests` is "absent, never
 * empty" (see `MeetingState`), and the server applies the same rule so
 * client and server states stay byte-equal.
 */
function withPollRequests(meeting: MeetingState, requests: PollRequest[]): MeetingState {
  const next = { ...meeting };
  if (requests.length === 0) {
    delete next.pollRequests;
  } else {
    next.pollRequests = requests;
  }
  return next;
}

/**
 * Apply a versioned delta on top of an existing `MeetingState`. The

 * gap-detection check on the socket listener is what guarantees the
 * delta is the next-expected one — this function does no version
 * checking itself.
 *
 * Every result also has its `operational.version` advanced to the
 * delta's `version` so the local state's `version` field stays in
 * lockstep with the server's authoritative counter — this is what the
 * reducer/server-equivalence test asserts on every mutation.
 */
export function applyDelta(meeting: MeetingState, action: MeetingDeltaAction): MeetingState {
  const next = applyDeltaInner(meeting, action);
  return next.operational.version === action.delta.version
    ? next
    : { ...next, operational: { ...next.operational, version: action.delta.version } };
}

function applyDeltaInner(meeting: MeetingState, action: MeetingDeltaAction): MeetingState {
  switch (action.type) {
    case 'chairs:updated':
      return {
        ...meeting,
        chairIds: action.delta.chairIds,
        users: mergeUsers(meeting.users, action.delta.users),
      };
    case 'meeting:titleSet':
      return { ...meeting, title: action.delta.value };
    case 'agenda:added': {
      // The server auto-activates a newly-added agenda item when the
      // meeting is in the past-final state. In that case the delta also
      // carries fresh `current`/`queue` snapshots, which we apply
      // atomically so the client never observes a torn state where the
      // new item exists but isn't yet current.
      const hasAutoActivation = action.delta.current !== undefined;
      return {
        ...meeting,
        agenda: insertAfter(meeting.agenda, action.delta.entry, action.delta.afterId),
        current: hasAutoActivation ? action.delta.current! : meeting.current,
        queue: hasAutoActivation && action.delta.queue ? action.delta.queue : meeting.queue,
        operational: hasAutoActivation
          ? { ...meeting.operational, lastAdvancementBy: action.delta.lastAdvancementBy }
          : meeting.operational,
        users: mergeUsers(meeting.users, action.delta.users),
      };
    }
    case 'agenda:edited':
      return {
        ...meeting,
        agenda: meeting.agenda.map((e) => (e.id === action.delta.id ? action.delta.entry : e)),
        users: mergeUsers(meeting.users, action.delta.users),
      };
    case 'agenda:deleted':
      return {
        ...meeting,
        agenda: meeting.agenda.filter((e) => e.id !== action.delta.id),
        current: action.delta.currentCleared ? { ...meeting.current, agendaItemId: undefined } : meeting.current,
      };
    case 'agenda:reordered': {
      const byId = new Map(meeting.agenda.map((e) => [e.id, e] as const));
      const reordered = action.delta.orderedIds
        .map((id) => byId.get(id))
        .filter((e): e is NonNullable<typeof e> => e !== undefined);
      return { ...meeting, agenda: reordered };
    }
    case 'agenda:prologueSet': {
      // Clearing: drop the key entirely (don't leave a stored empty
      // string) so the Firestore round-trip stays tidy and the client
      // empty-vs-unset check is a single `meeting.prologue === undefined`.
      const next = { ...meeting };
      if (action.delta.value === undefined || action.delta.value === '') {
        delete next.prologue;
      } else {
        next.prologue = action.delta.value;
      }
      return next;
    }
    case 'agenda:epilogueSet': {
      const next = { ...meeting };
      if (action.delta.value === undefined || action.delta.value === '') {
        delete next.epilogue;
      } else {
        next.epilogue = action.delta.value;
      }
      return next;
    }
    case 'queue:added': {
      const orderedIds = [...meeting.queue.orderedIds];
      orderedIds.splice(action.delta.position, 0, action.delta.entry.id);
      return {
        ...meeting,
        queue: {
          ...meeting.queue,
          entries: { ...meeting.queue.entries, [action.delta.entry.id]: action.delta.entry },
          orderedIds,
        },
        users: mergeUsers(meeting.users, action.delta.users),
      };
    }
    case 'queue:edited':
      return {
        ...meeting,
        queue: {
          ...meeting.queue,
          entries: { ...meeting.queue.entries, [action.delta.id]: action.delta.entry },
        },
      };
    case 'queue:removed': {
      // Construct a fresh entries map without the removed id rather than
      // using destructuring rest (the rest binding triggers an unused-var
      // lint warning when the dropped key isn't referenced).
      const remaining: typeof meeting.queue.entries = {};
      for (const [id, entry] of Object.entries(meeting.queue.entries)) {
        if (id !== action.delta.id) remaining[id] = entry;
      }
      return {
        ...meeting,
        queue: {
          ...meeting.queue,
          entries: remaining,
          orderedIds: meeting.queue.orderedIds.filter((id) => id !== action.delta.id),
        },
      };
    }
    case 'queue:supported': {
      const users = mergeUsers(meeting.users, action.delta.users);
      const existing = meeting.queue.entries[action.delta.id];
      if (!existing) return { ...meeting, users };
      // Leave the key out rather than storing an empty list, matching how
      // the server keeps `supporters` set only when non-empty.
      const entry: QueueEntry = { ...existing };
      if (action.delta.supporters.length > 0) {
        entry.supporters = action.delta.supporters;
      } else {
        delete entry.supporters;
      }
      return {
        ...meeting,
        queue: { ...meeting.queue, entries: { ...meeting.queue.entries, [action.delta.id]: entry } },
        users,
      };
    }
    case 'queue:reordered': {
      // Replace any entries whose type changed with the move, then
      // re-order according to the canonical orderedIds.
      let entries = meeting.queue.entries;
      if (action.delta.updatedEntries) {
        entries = { ...entries };
        for (const [id, entry] of Object.entries(action.delta.updatedEntries)) {
          if (entries[id]) entries[id] = entry;
        }
      }
      return {
        ...meeting,
        queue: { ...meeting.queue, entries, orderedIds: action.delta.orderedIds },
      };
    }
    case 'queue:closedChanged':
      return { ...meeting, queue: { ...meeting.queue, closed: action.delta.closed } };
    case 'speaker:advanced':
      return {
        ...meeting,
        current: action.delta.current,
        queue: action.delta.queue,
        operational: { ...meeting.operational, lastAdvancementBy: action.delta.lastAdvancementBy },
      };
    case 'agenda:advanced': {
      const agenda = action.delta.agendaUpdates
        ? meeting.agenda.map((e) => {
            const update = action.delta.agendaUpdates?.[e.id];
            return update ? ({ ...e, ...update } as typeof e) : e;
          })
        : meeting.agenda;
      // Pending poll requests are temperature checks on the outgoing
      // item, so advancing the agenda discards them (the server does the
      // same in `nextAgendaItem`).
      return withPollRequests(
        {
          ...meeting,
          agenda,
          current: action.delta.current,
          queue: action.delta.queue,
          operational: { ...meeting.operational, lastAdvancementBy: action.delta.lastAdvancementBy },
          users: mergeUsers(meeting.users, action.delta.users),
        },
        [],
      );
    }
    case 'poll:started': {
      const next = { ...meeting, poll: action.delta.poll, users: mergeUsers(meeting.users, action.delta.users) };
      // Approving a request consumes it.
      const requestId = action.delta.requestId;
      return requestId === undefined
        ? next
        : withPollRequests(
            next,
            (meeting.pollRequests ?? []).filter((r) => r.id !== requestId),
          );
    }
    case 'poll:stopped':
      return { ...meeting, poll: undefined };
    case 'poll:reacted': {
      if (!meeting.poll) return meeting;
      const poll = { ...meeting.poll, reactions: action.delta.reactions };
      return { ...meeting, poll, users: mergeUsers(meeting.users, action.delta.users) };
    }
  }
}

/**
 * Apply an (unversioned) `poll:requested` event: one pending request per
 * requester, so a newer request replaces that user's earlier one. Mirrors
 * `MeetingManager.requestPoll`.
 */
export function applyPollRequested(meeting: MeetingState, event: PollRequestedEvent): MeetingState {
  const others = (meeting.pollRequests ?? []).filter((r) => r.requesterId !== event.request.requesterId);
  return withPollRequests({ ...meeting, users: mergeUsers(meeting.users, event.users) }, [...others, event.request]);
}

/** Apply an (unversioned) `poll:requestRemoved` event. */
export function applyPollRequestRemoved(meeting: MeetingState, event: PollRequestRemovedEvent): MeetingState {
  return withPollRequests(
    meeting,
    (meeting.pollRequests ?? []).filter((r) => r.id !== event.id),
  );
}
