// Faults that can be planted in the simulated server, to check that somebody in
// the meeting notices them. Each is the kind of mistake that TCQ has made, or
// could. Most do what they should and something else besides, as a fault of that
// kind is the easiest to miss. The server itself is never changed: each patches
// the running one from outside, as `serverPreload.mjs` does.

import { createRequire } from 'node:module';
import { Server as SocketIOServer } from 'socket.io';
import { error } from '../../packages/server/src/logger.ts';
import { MeetingManager } from '../../packages/server/src/meetings.ts';

/** The server's own copy of Express, as other packages may have brought another, which would be the one found from here. */
const express = createRequire(new URL('../../packages/server/src/index.ts', import.meta.url))('express');

const { prototype: manager } = MeetingManager;

/** Have `method` of the server's meetings be `make(original)`, where both take the meetings as `this`. */
function replace(method, make) {
  manager[method] = make(manager[method]);
}

/** After `method` has worked, do something to the meeting that it shouldn't. */
function afterwards(method, disturb) {
  replace(
    method,
    (original) =>
      function (meetingId, ...rest) {
        const meeting = this.meetings.get(meetingId);
        const before = meeting && structuredClone(meeting);
        const result = original.call(this, meetingId, ...rest);
        if (meeting && result) disturb({ meeting, before, result, rest, meetings: this.meetings });
        return result;
      },
  );
}

/** Do something to the Socket.IO server once it is set up, after `serverPreload.mjs` has. */
function whenBound(act) {
  const { bind } = SocketIOServer.prototype;
  SocketIOServer.prototype.bind = function (engine) {
    const result = bind.call(this, engine);
    act(this);
    return result;
  };
}

/** The server's meetings, in `found.meetings` once it has started, for a fault planted before then. */
function meetingsOnceStarted() {
  const found = {};
  replace(
    'startPeriodicSync',
    (original) =>
      function () {
        found.meetings = this;
        return original.call(this);
      },
  );
  return found;
}

/** Change what the server is told by `event`, after it has been let through. */
function tamper(event, change) {
  const found = meetingsOnceStarted();
  whenBound((server) =>
    server.use((socket, next) => {
      socket.use(([name, payload], proceed) => {
        const meeting = found.meetings.get(socket.handshake.auth.meetingId);
        if (name === event && meeting) change(payload, meeting);
        proceed();
      });
      next();
    }),
  );
}

/** Have whatever is sent to a whole room go through `send(emit, event, ...payload)`, where `emit` sends it. */
function whenBroadcast(send) {
  whenBound((server) => {
    // Socket.IO doesn't export the class of what sends to a room.
    const { prototype } = server.to('any room').constructor;
    const { emit } = prototype;
    prototype.emit = function (...args) {
      return send((...changed) => emit.apply(this, changed), ...args);
    };
  });
}

/** Never send anybody `event`. */
const silence = (event) => whenBroadcast((emit, name, ...payload) => (name === event ? true : emit(name, ...payload)));

/** The entry in the queue that isn't `id`, if there is one. */
const another = ({ queue }, id) => queue.entries[queue.orderedIds.find((one) => one !== id)];

export const FAULTS = {
  // --- Failures to do the job ---
  'a new entry is not broadcast': () => silence('queue:added'),
  'a new entry joins at the end, whatever its type': () =>
    afterwards('addQueueEntry', ({ meeting: { queue }, result: { id } }) => {
      queue.orderedIds = [...queue.orderedIds.filter((one) => one !== id), id];
    }),
  'a conclusion is lost': () =>
    replace(
      'nextAgendaItem',
      (original) =>
        function (meetingId, chairId) {
          return original.call(this, meetingId, chairId);
        },
    ),
  'a vote is counted twice': () =>
    afterwards('setReaction', ({ meeting: { poll }, rest: [, , reacted] }) => {
      if (reacted) poll.reactions.push({ ...poll.reactions.at(-1) });
    }),
  'an import loses its last row': () => {
    const lengths = new Map();
    replace(
      'recordActivity',
      (original) =>
        function (meetingId) {
          const { agenda } = this.meetings.get(meetingId);
          // Nothing else adds 2 rows or more at a time.
          if (agenda.length > (lengths.get(meetingId) ?? agenda.length) + 1) agenda.pop();
          lengths.set(meetingId, agenda.length);
          return original.call(this, meetingId);
        },
    );
  },
  'an agenda that is read leaves out its last row': () => {
    const { json } = express.response;
    express.response.json = function (body) {
      if (this.req.originalUrl.includes('/read-agenda')) body.entries?.pop();
      return json.call(this, body);
    };
  },
  'whatever is chosen to come next, the agenda decides': () =>
    replace(
      'nextAgendaItem',
      (original) =>
        function (meetingId, chairId, conclusion, continuation) {
          return original.call(this, meetingId, chairId, conclusion, continuation);
        },
    ),
  'presenters cannot correct conclusions': () =>
    replace(
      'mayEditConclusion',
      () =>
        function (meetingId, _, user) {
          return this.isChair(meetingId, user);
        },
    ),
  'an edit is never answered': () =>
    whenBound((server) =>
      server.use((socket, next) => {
        socket.use((message, proceed) => {
          if (message[0] === 'queue:edit') message[2] = () => {};
          proceed();
        });
        next();
      }),
    ),
  'nobody is told that an author has lost their connection': () =>
    replace(
      'setAuthorConnected',
      (original) =>
        function (meetingId, author, connected) {
          const changed = original.call(this, meetingId, author, connected);
          return connected ? changed : { queued: [], called: false };
        },
    ),
  'a poll goes on once its item has ended': () =>
    afterwards('nextAgendaItem', ({ meeting, before }) => {
      meeting.poll = before.poll;
    }),
  'a correction does not reach the agenda': () =>
    afterwards('editConclusion', ({ meeting, before }) => {
      meeting.agenda = before.agenda;
    }),
  'polls do not count as using the meeting': () =>
    replace(
      'recordActivity',
      (original) =>
        function (meetingId) {
          if (!this.meetings.get(meetingId)?.poll) original.call(this, meetingId);
        },
    ),
  'a wrong time is given to a finished item': () =>
    afterwards('nextAgendaItem', ({ result: { finished } }) => {
      if (finished?.durationMs) finished.durationMs += 60_000;
    }),
  'the next session starts as soon as one has ended': () =>
    replace(
      'nextAgendaItem',
      (original) =>
        function (meetingId, chairId, ...rest) {
          const result = original.call(this, meetingId, chairId, ...rest);
          if (result.kind !== 'paused') return result;
          const resumed = original.call(this, meetingId, chairId);
          return { ...result, ...resumed, finished: result.finished, logged: [...result.logged, ...resumed.logged] };
        },
    ),
  'what is left of the queue is not put off with its item': () =>
    afterwards('nextAgendaItem', ({ result: { continuation } }) => {
      delete continuation?.savedQueue;
    }),

  'a topic finished once its author has been called does not reach the log': () =>
    afterwards('editCalledEntry', ({ meeting, before }) => {
      meeting.current.topicSpeakers = before.current.topicSpeakers;
    }),

  // --- Side effects ---
  'an entry is added twice': () =>
    afterwards('addQueueEntry', ({ meeting: { queue }, result }) => {
      if (result.pending) return;
      const id = `${result.id.slice(0, -4)}ffff`;
      queue.entries[id] = { ...result, id };
      queue.orderedIds.push(id);
    }),
  'an edit changes somebody else’s topic': () =>
    afterwards('editQueueEntry', ({ meeting, rest: [id, { topic }] }) => {
      const other = another(meeting, id);
      if (topic && other && !other.pending) other.topic = topic;
    }),
  'an undo loses the +1s': () =>
    afterwards('undoNextSpeaker', ({ meeting: { queue } }) => {
      for (const entry of Object.values(queue.entries)) delete entry.supporters;
    }),
  'a saved queue comes back without its +1s': () =>
    afterwards('nextAgendaItem', ({ meeting: { queue } }) => {
      for (const entry of Object.values(queue.entries)) delete entry.supporters;
    }),
  'a saved queue stays with its item once that has started': () =>
    afterwards('nextAgendaItem', ({ before, result: { item } }) => {
      const saved = before.agenda.find(({ id }) => id === item?.id)?.savedQueue;
      if (saved) item.savedQueue = saved;
    }),
  'a paused meeting loses its place as the agenda is rearranged': () =>
    afterwards('reorderAgendaItem', ({ meeting: { current } }) => {
      if (current.paused) current.paused.afterId = null;
    }),
  'a concluded meeting that is given another item pauses from then': () =>
    afterwards('addAgendaItem', ({ meeting: { current }, before }) => {
      if (current.paused && !before.current.paused) current.paused.since = new Date().toISOString();
    }),
  'a +1 reopens the queue': () =>
    afterwards('setQueueEntrySupport', ({ meeting: { queue } }) => {
      queue.closed = false;
    }),
  'the queue stays closed after the agenda moves on': () =>
    afterwards('nextAgendaItem', ({ meeting, before }) => {
      if (before.queue.closed && before.current.agendaItemId) meeting.queue.closed = true;
    }),
  'editing an agenda item forgets its conclusion': () =>
    afterwards('editAgendaItem', ({ meeting: { agenda }, rest: [id] }) => {
      delete agenda.find((item) => item.id === id).conclusion;
    }),
  'points of order are taken down as the agenda moves on': () =>
    afterwards('nextAgendaItem', ({ meeting }) => {
      delete meeting.pointsOfOrder;
    }),
  'a new reason keeps the +1s of the old one': () =>
    afterwards('editPointOfOrder', ({ before, result, rest: [id] }) => {
      const { supporters } = before.pointsOfOrder.find((point) => point.id === id);
      if (supporters) result.supporters = supporters;
    }),
  'a correction changes the conclusion of another item': () =>
    afterwards('editConclusion', ({ meeting: { agenda }, result: { item } }) => {
      const other = agenda.find(({ id, conclusion }) => conclusion && id !== item?.id);
      if (other && item) other.conclusion = item.conclusion;
    }),
  'moving an agenda item renames the one after it': () =>
    afterwards('reorderAgendaItem', ({ meeting: { agenda }, rest: [id] }) => {
      const next = agenda[agenda.findIndex((item) => item.id === id) + 1];
      if (next) next.name += ' ';
    }),
  'a new chair loses their place in the queue': () =>
    afterwards('addChair', ({ meeting: { queue, chairIds } }) => {
      for (const { id, userId } of Object.values(queue.entries)) {
        if (userId !== chairIds.at(-1)) continue;
        delete queue.entries[id];
        queue.orderedIds = queue.orderedIds.filter((one) => one !== id);
      }
    }),
  'a poll ending withdraws the poll requests': () =>
    afterwards('stopPoll', ({ meeting }) => {
      delete meeting.pollRequests;
    }),
  'a vote closes the queue of another meeting': () =>
    afterwards('setReaction', ({ meeting, meetings }) => {
      for (const other of meetings.values()) if (other !== meeting) other.queue.closed = true;
    }),
  'the log says something else to those who are there': () =>
    whenBroadcast((emit, name, payload) => {
      if (name !== 'log:appended') return emit(name, payload);
      const entries = payload.entries.map((entry) => ({ ...entry, timestamp: new Date(0).toISOString() }));
      return emit(name, { ...payload, entries });
    }),
  'everybody is told of a refusal': () =>
    whenBound((server) =>
      server.use((socket, next) => {
        const { emit } = socket;
        socket.emit = function (name, ...rest) {
          if (name !== 'error') return emit.call(this, name, ...rest);
          for (const anybody of server.sockets.sockets.values()) emit.call(anybody, name, ...rest);
          return true;
        };
        next();
      }),
    ),
  'moving an agenda item logs an error': () =>
    afterwards('reorderAgendaItem', () => error('agenda_reorder_failed', { reason: 'planted' })),
  'anybody can correct a conclusion': () => replace('mayEditConclusion', () => () => true),
  'a poll request is shown to everybody': () => {
    // Each person who may see a request is sent the same object.
    const shown = new WeakSet();
    whenBound((server) =>
      server.use((socket, next) => {
        const { emit } = socket;
        socket.emit = function (name, payload, ...rest) {
          if (name !== 'poll:requested') return emit.call(this, name, payload, ...rest);
          if (shown.has(payload)) return true;
          shown.add(payload);
          for (const anybody of server.sockets.sockets.values()) emit.call(anybody, name, payload);
          return true;
        };
        next();
      }),
    );
  },

  'points of order are shown to everybody once the meeting has concluded': () => {
    const found = meetingsOnceStarted();
    whenBound((server) =>
      server.use((socket, next) => {
        const { emit } = socket;
        socket.emit = function (name, payload, ...rest) {
          if (name !== 'pointsOfOrder:visible') return emit.call(this, name, payload, ...rest);
          const { pointsOfOrder = [] } = found.meetings.get(socket.handshake.auth.meetingId) ?? {};
          return emit.call(this, name, { ...payload, pointsOfOrder }, ...rest);
        };
        next();
      }),
    );
  },

  // --- Races ---
  'Next speaker does not check who was speaking': () =>
    tamper('queue:next', (payload, { current }) => {
      payload.currentSpeakerEntryId = current.speaker?.id ?? null;
    }),
  'Next agenda item does not check which item was current': () =>
    tamper('meeting:nextAgendaItem', (payload, { current }) => {
      payload.currentAgendaItemId = current.agendaItemId ?? null;
    }),
  'a chair’s rights are never checked again': () => {
    const chairs = new Set();
    replace(
      'isChair',
      (original) =>
        function (meetingId, user) {
          const person = `${meetingId} ${user.provider}:${user.accountId}`;
          if (original.call(this, meetingId, user)) chairs.add(person);
          return chairs.has(person);
        },
    );
  },

  // --- Waits ---
  'a queue is saved with an item that has started meanwhile': () =>
    replace(
      'setSavedQueue',
      (original) =>
        function (meetingId, itemId, entries) {
          const { current } = this.meetings.get(meetingId);
          const { agendaItemId } = current;
          if (agendaItemId === itemId) current.agendaItemId = undefined;
          const item = original.call(this, meetingId, itemId, entries);
          current.agendaItemId = agendaItemId;
          return item;
        },
    ),
  'an import forgets what was done while it waited': () => {
    const agendas = new Map();
    replace(
      'capacityError',
      (original) =>
        function (meetingId, change) {
          const meeting = this.meetings.get(meetingId);
          // The 1st is before it looks its presenters up, and the 2nd after.
          if (change.agendaEntries && meeting) agendas.set(meetingId, structuredClone(meeting.agenda));
          if (change.users !== undefined && agendas.has(meetingId)) {
            meeting.agenda.splice(0, Infinity, ...agendas.get(meetingId));
          }
          return original.call(this, meetingId, change);
        },
    );
  },
  'a save does not wait for an earlier one': () =>
    replace(
      'syncOne',
      () =>
        function (meetingId) {
          return this.startSave(meetingId);
        },
    ),

  // --- The server itself ---
  'the server never starts again': () =>
    replace(
      'restore',
      (original) =>
        async function () {
          await original.call(this);
          if (this.meetings.size > 0) throw new Error('This server never starts again');
        },
    ),
};

/** Plant one of the `FAULTS`, by name. */
export function plantFault(name) {
  if (!Object.hasOwn(FAULTS, name)) throw new Error(`There is no fault called “${name}”`);
  FAULTS[name]();
}
