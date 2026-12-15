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

import type { DeltaEventName, MeetingDeltas, PollRequestRemovedEvent, PollRequestedEvent } from './messages.js';
import { isSession } from './helpers.js';
import type { AgendaEntry, MeetingState, PointOfOrder, PollRequest, QueueEntry, User, UserKey } from './types.js';

/** A change to a meeting, as `applyDelta` takes it: the name of its event, and what that carried. */
export type MeetingDeltaAction = { [E in DeltaEventName]: { type: E; delta: MeetingDeltas[E] } }[DeltaEventName];

/** Whether 2 records of a user say the same. Every field of a user is a primitive. */
export function isSameUserRecord(a: User, b: User): boolean {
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
 * Return `agenda` with `entry` placed as `agenda:added` and `agenda:advanced`
 * say: appended when `afterId` is absent, first when it is null, and just after the
 * entry it names otherwise. Deltas apply in version order, so the named
 * entry is always present; if it somehow isn't, appending keeps the new
 * entry rather than dropping it.
 */
export function insertAfter(
  agenda: AgendaEntry[],
  entry: AgendaEntry,
  afterId: string | null | undefined,
): AgendaEntry[] {
  if (afterId === null) return [entry, ...agenda];
  const index = afterId === undefined ? -1 : agenda.findIndex((e) => e.id === afterId);
  if (index === -1) return [...agenda, entry];
  return [...agenda.slice(0, index + 1), entry, ...agenda.slice(index + 1)];
}

/**
 * Return `agenda` with the entry `id` moved to just after the entry `afterId`,
 * or unchanged if it has no entry `id`.
 */
export function moveAfter(agenda: AgendaEntry[], id: string, afterId: string): AgendaEntry[] {
  const entry = agenda.find((e) => e.id === id);
  if (!entry) return agenda;
  return insertAfter(
    agenda.filter((e) => e !== entry),
    entry,
    afterId,
  );
}

/**
 * Return `agenda` without the queue saved with the item `id`, which has become
 * the meeting's queue as that item became current.
 */
function withSavedQueueRestored(agenda: AgendaEntry[], id: string | undefined): AgendaEntry[] {
  const item = agenda.find((entry) => entry.id === id);
  if (!item || isSession(item) || item.savedQueue === undefined) return agenda;
  const started = { ...item };
  delete started.savedQueue;
  return agenda.map((entry) => (entry === item ? started : entry));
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
 * Return `meeting` with its `pointsOfOrder` replaced by `points`, which, like
 * its `pollRequests`, are absent rather than empty.
 */
function withPointsOfOrder(meeting: MeetingState, points: PointOfOrder[]): MeetingState {
  const next = { ...meeting };
  if (points.length === 0) {
    delete next.pointsOfOrder;
  } else {
    next.pointsOfOrder = points;
  }
  return next;
}

/**
 * How each change is applied: what `meeting` becomes, given what the change's
 * event carried. `applyDelta` sees to what every event can carry, its version
 * and its users.
 */
const REDUCERS: { [E in DeltaEventName]: (meeting: MeetingState, delta: MeetingDeltas[E]) => MeetingState } = {
  'participant:joined'(meeting, delta) {
    if (meeting.participantIds.includes(delta.userId)) return meeting;
    return { ...meeting, participantIds: [...meeting.participantIds, delta.userId] };
  },

  'chairs:updated'(meeting, delta) {
    return {
      ...meeting,
      chairIds: delta.chairIds,
    };
  },

  'meeting:titleSet'(meeting, delta) {
    return { ...meeting, title: delta.value };
  },

  'agenda:added'(meeting, delta) {
    // The server auto-activates a newly-added agenda item when the
    // meeting is in the past-final state. In that case the delta also
    // carries fresh `current`/`queue` snapshots, which we apply
    // atomically so the client never observes a torn state where the
    // new item exists but isn't yet current.
    const hasAutoActivation = delta.current !== undefined;
    return {
      ...meeting,
      agenda: insertAfter(meeting.agenda, delta.entry, delta.afterId),
      current: hasAutoActivation ? delta.current! : meeting.current,
      queue: hasAutoActivation && delta.queue ? delta.queue : meeting.queue,
      operational: hasAutoActivation
        ? { ...meeting.operational, lastAdvancementBy: delta.lastAdvancementBy }
        : meeting.operational,
    };
  },

  'agenda:edited'(meeting, delta) {
    return {
      ...meeting,
      agenda: meeting.agenda.map((e) => (e.id === delta.id ? delta.entry : e)),
    };
  },

  'agenda:deleted'(meeting, delta) {
    return {
      ...meeting,
      agenda: meeting.agenda.filter((e) => e.id !== delta.id),
      current: delta.current ?? meeting.current,
    };
  },

  'agenda:reordered'(meeting, delta) {
    const byId = new Map(meeting.agenda.map((e) => [e.id, e] as const));
    const reordered = delta.orderedIds
      .map((id) => byId.get(id))
      .filter((e): e is NonNullable<typeof e> => e !== undefined);
    return { ...meeting, agenda: reordered, current: delta.current ?? meeting.current };
  },

  'agenda:prologueSet'(meeting, delta) {
    // Clearing: drop the key entirely (don't leave a stored empty
    // string) so the Firestore round-trip stays tidy and the client
    // empty-vs-unset check is a single `meeting.prologue === undefined`.
    const next = { ...meeting };
    if (delta.value === undefined || delta.value === '') {
      delete next.prologue;
    } else {
      next.prologue = delta.value;
    }
    return next;
  },

  'agenda:epilogueSet'(meeting, delta) {
    const next = { ...meeting };
    if (delta.value === undefined || delta.value === '') {
      delete next.epilogue;
    } else {
      next.epilogue = delta.value;
    }
    return next;
  },

  'queue:added'(meeting, delta) {
    const orderedIds = [...meeting.queue.orderedIds];
    orderedIds.splice(delta.position, 0, delta.entry.id);
    return {
      ...meeting,
      queue: {
        ...meeting.queue,
        entries: { ...meeting.queue.entries, [delta.entry.id]: delta.entry },
        orderedIds,
      },
    };
  },

  'queue:edited'(meeting, delta) {
    return {
      ...meeting,
      queue: {
        ...meeting.queue,
        entries: { ...meeting.queue.entries, [delta.id]: delta.entry },
      },
    };
  },

  'queue:removed'(meeting, delta) {
    // Construct a fresh entries map without the removed id rather than
    // using destructuring rest (the rest binding triggers an unused-var
    // lint warning when the dropped key isn't referenced).
    const remaining: typeof meeting.queue.entries = {};
    for (const [id, entry] of Object.entries(meeting.queue.entries)) {
      if (id !== delta.id) remaining[id] = entry;
    }
    return {
      ...meeting,
      queue: {
        ...meeting.queue,
        entries: remaining,
        orderedIds: meeting.queue.orderedIds.filter((id) => id !== delta.id),
      },
    };
  },

  'queue:supported'(meeting, delta) {
    const existing = meeting.queue.entries[delta.id];
    if (!existing) return meeting;
    // Leave the key out rather than storing an empty list, matching how
    // the server keeps `supporters` set only when non-empty.
    const entry: QueueEntry = { ...existing };
    if (delta.supporters.length > 0) {
      entry.supporters = delta.supporters;
    } else {
      delete entry.supporters;
    }
    return {
      ...meeting,
      queue: { ...meeting.queue, entries: { ...meeting.queue.entries, [delta.id]: entry } },
    };
  },

  'queue:reordered'(meeting, delta) {
    // Replace any entries whose type changed with the move, then
    // re-order according to the canonical orderedIds.
    let entries = meeting.queue.entries;
    if (delta.updatedEntries) {
      entries = { ...entries };
      for (const [id, entry] of Object.entries(delta.updatedEntries)) {
        if (entries[id]) entries[id] = entry;
      }
    }
    return {
      ...meeting,
      queue: { ...meeting.queue, entries, orderedIds: delta.orderedIds },
    };
  },

  'queue:closedChanged'(meeting, delta) {
    return { ...meeting, queue: { ...meeting.queue, closed: delta.closed } };
  },

  'speaker:advanced'(meeting, delta) {
    return {
      ...meeting,
      current: delta.current,
      queue: delta.queue,
      operational: { ...meeting.operational, lastAdvancementBy: delta.lastAdvancementBy },
    };
  },

  'speaker:edited'(meeting, delta) {
    return { ...meeting, current: delta.current };
  },

  'agenda:advanced'(meeting, delta) {
    const { finished, nextItemId, continuation } = delta;
    let agenda = finished ? meeting.agenda.map((e) => (e.id === finished.id ? finished : e)) : meeting.agenda;
    // Before the continuation goes in, as it may go just after this item.
    if (finished && nextItemId !== undefined) agenda = moveAfter(agenda, nextItemId, finished.id);
    if (continuation) agenda = insertAfter(agenda, continuation.entry, continuation.afterId);
    // Polls are temperature checks on the outgoing item, so advancing the
    // agenda closes the running one and discards any pending requests (the
    // server does the same in `nextAgendaItem`).
    return withPollRequests(
      {
        ...meeting,
        agenda: withSavedQueueRestored(agenda, delta.current.agendaItemId),
        current: delta.current,
        queue: delta.queue,
        poll: undefined,
        operational: { ...meeting.operational, lastAdvancementBy: delta.lastAdvancementBy },
      },
      [],
    );
  },

  'conclusion:edited'(meeting, { entry }) {
    // Without an item, only the log has changed, and it has its own event.
    if (!entry) return meeting;
    return { ...meeting, agenda: meeting.agenda.map((e) => (e.id === entry.id ? entry : e)) };
  },

  'pointOfOrder:raised'(meeting, delta) {
    return withPointsOfOrder(meeting, [...(meeting.pointsOfOrder ?? []), delta.pointOfOrder]);
  },

  'pointOfOrder:edited'(meeting, { pointOfOrder }) {
    return withPointsOfOrder(
      meeting,
      (meeting.pointsOfOrder ?? []).map((point) => (point.id === pointOfOrder.id ? pointOfOrder : point)),
    );
  },

  'pointOfOrder:supported'(meeting, delta) {
    return withPointsOfOrder(
      meeting,
      (meeting.pointsOfOrder ?? []).map((existing) => {
        if (existing.id !== delta.id) return existing;
        // As for a queue entry's, an empty list is left out.
        const point: PointOfOrder = { ...existing };
        if (delta.supporters.length > 0) {
          point.supporters = delta.supporters;
        } else {
          delete point.supporters;
        }
        return point;
      }),
    );
  },

  'pointOfOrder:removed'(meeting, delta) {
    return withPointsOfOrder(
      meeting,
      (meeting.pointsOfOrder ?? []).filter((point) => point.id !== delta.id),
    );
  },

  'pointsOfOrder:visible'(meeting, { pointsOfOrder }) {
    return withPointsOfOrder(meeting, pointsOfOrder);
  },

  'poll:started'(meeting, delta) {
    const next = { ...meeting, poll: delta.poll };
    // Approving a request consumes it.
    const requestId = delta.requestId;
    return requestId === undefined
      ? next
      : withPollRequests(
          next,
          (meeting.pollRequests ?? []).filter((r) => r.id !== requestId),
        );
  },

  'poll:stopped'(meeting) {
    return { ...meeting, poll: undefined };
  },

  'poll:reacted'(meeting, delta) {
    if (!meeting.poll) return meeting;
    const poll = { ...meeting.poll, reactions: delta.reactions };
    return { ...meeting, poll };
  },
};

/** The names of the events that carry changes to a meeting. */
export const DELTA_EVENTS = Object.keys(REDUCERS) as readonly DeltaEventName[];

/**
 * Apply a versioned delta on top of an existing `MeetingState`. It must be
 * the next one, which `followMeeting` makes sure of: this function does no
 * version checking itself.
 *
 * Every result also has its `operational.version` advanced to the
 * delta's `version` so the local state's `version` field stays in
 * lockstep with the server's authoritative counter — this is what the
 * reducer/server-equivalence test asserts on every mutation. So does
 * `operational.lastActivityTime`, unless the delta doesn't count as activity.
 */
export function applyDelta(meeting: MeetingState, { type, delta }: MeetingDeltaAction): MeetingState {
  // TypeScript can't tell that the delta is the one that this reducer takes.
  const next = (REDUCERS[type] as (meeting: MeetingState, delta: unknown) => MeetingState)(meeting, delta);
  const { version, lastActivityTime = next.operational.lastActivityTime } = delta;
  return {
    ...next,
    users: mergeUsers(next.users, delta.users),
    operational: { ...next.operational, version, lastActivityTime },
  };
}

/**
 * Apply an (unversioned) `poll:requested` event: one pending request per
 * requester, so a newer request replaces that user's earlier one. Mirrors
 * `MeetingManager.requestPoll`.
 */
export function applyPollRequested(meeting: MeetingState, event: PollRequestedEvent): MeetingState {
  const others = (meeting.pollRequests ?? []).filter((r) => r.requesterId !== event.request.requesterId);
  return withPollRequests(meeting, [...others, event.request]);
}

/** Apply an (unversioned) `poll:requestRemoved` event. */
export function applyPollRequestRemoved(meeting: MeetingState, event: PollRequestRemovedEvent): MeetingState {
  return withPollRequests(
    meeting,
    (meeting.pollRequests ?? []).filter((r) => r.id !== event.id),
  );
}
