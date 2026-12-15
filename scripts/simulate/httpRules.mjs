// What each request that can change something should do, as `room.mjs` says for
// messages. Any other request should change nothing.

import { meetingsOf } from './observe/home.mjs';
import { importEntries, isChair, keyOf, reading } from './room.mjs';

/** An outcome with the status that says so, as `room.mjs` has outcomes for messages. */
const refused = (status, reason) => ({ status, refused: reason });

const forAdmins = (rule) => (context) => (context.handler.person?.admin ? rule(context) : refused(403, /only admins/i));

const idIn = (url) => decodeURIComponent(url.split('/').at(-1));

const ONLY_CHAIRS = refused(403, /only chairs/i);
const mayImport = (person, { meeting }) => person.admin || isChair(meeting, person.key);

/** An entry of a document as its reader should be told of it. */
const asRead = ({ name, presenters = [], ...entry }) => ({ ...entry, name: reading(name), presenters });

/**
 * Reading an agenda for somebody to choose from, where `find(site, body)` gives
 * what its document should yield (see `AgendaSite`). "Nothing is added to the
 * agenda before then."
 */
const readingAgenda =
  (find) =>
  ({ handler, engine }) => {
    const { person, request, startedWith } = handler;
    if (!mayImport(person, startedWith.get(handler.url.split('/').at(-2)))) return ONLY_CHAIRS;
    const { entries, outcome } = find(engine.agendaSite, request.body);
    if (outcome) return outcome;
    return { status: 200, read: (body) => body.entries.map(asTold), says: entries.map(asRead) };
  };

/** The same entry as the server told it, where having no presenters may go without saying. */
const asTold = ({ presenters = [], ...entry }) => ({ ...entry, presenters });

/**
 * Adding what was chosen from an agenda. Whether somebody may is asked both at
 * the start and once everybody who presents has been looked up.
 */
function importChosen({ handler, meetings, room }) {
  const { person, request } = handler;
  const id = handler.url.split('/').at(-2);
  const startedWith = handler.startedWith.get(id);
  const followed = meetings.get(id);
  if (!mayImport(person, startedWith) || !mayImport(person, followed)) return ONLY_CHAIRS;
  const { entries, slotIntoSessions: slots } = request.body;
  const now = room(id);
  const { refused: reason } = importEntries(now, entries, person, { slots, startedWith: startedWith.meeting });
  if (reason) return refused(422, reason);
  meetings.set(id, {
    ...followed,
    meeting: now.meeting,
    added: [...followed.added, ...now.added],
    undo: now.undo,
  });
  const sessions = entries.filter(({ type }) => type === 'session').length;
  return { status: 200, says: { imported: entries.length - sessions, sessions } };
}

/**
 * Whether the simulation had something go wrong on purpose that the server logs
 * as an error: a save, or an agenda's site. A request that fails with status 500
 * is logged twice, and the other time says why.
 */
export const isDeliberate = ({ message, detail }) =>
  detail.includes('simulated failure of the store') ||
  (message === 'http_request' && /read-agenda.*"status":502|"status":500/.test(detail));

/** Give a meeting back the `deletedAt` that it had before `handler` began. */
const putDeletedBack =
  (idOf) =>
  ({ handler, meetings }) => {
    const id = idOf(handler.url);
    const { deletedAt } = handler.startedWith.get(id).meeting;
    const followed = meetings.get(id);
    meetings.set(id, { ...followed, meeting: { ...followed.meeting, deletedAt } });
  };

/**
 * What each request should do. `says` is what its answer should, of which `read`
 * gives what is compared. One that is `doneAtOnce` has had its effect before
 * whatever else it waits for. `takeBack` undoes what one has done to `meetings`,
 * for one whose effect doesn't last unless it can be saved.
 */
export const HTTP_RULES = [
  {
    method: 'GET',
    path: /^\/api\/my-meetings$/,
    expect: ({ handler, engine }) => ({ status: 200, says: meetingsOf(handler.person.key, engine.connected) }),
  },
  {
    method: 'GET',
    path: /^\/api\/admin\/meetings$/,
    expect: forAdmins(({ engine }) => ({
      status: 200,
      read: (rows) => Object.fromEntries(rows.map(({ id, ...row }) => [id, row])),
      says: Object.fromEntries(
        engine.connected.map(({ meeting, connections }) => [
          meeting.id,
          {
            createdAt: meeting.createdAt,
            participantUsernames: meeting.participantIds.map((key) => {
              const { handle, name } = meeting.users[key];
              return handle ?? name;
            }),
            currentConnections: connections,
            lastConnection: connections > 0 ? 'now' : meeting.operational.lastConnectionTime,
            lastActivity: meeting.operational.lastActivityTime,
            deletedAt: meeting.deletedAt ?? null,
          },
        ]),
      ),
    })),
  },
  {
    method: 'GET',
    path: /^\/api\/admin\/diagnostics$/,
    expect: forAdmins(({ engine }) => ({
      status: 200,
      read: ({ meetings, sockets, errors }) => ({
        ...meetings,
        resyncs: sockets.stateResyncs,
        errors: errors.recent.filter((error) => !isDeliberate(error)),
      }),
      says: {
        totalActive: engine.connected.length,
        totalParticipants: engine.connected.reduce((sum, { meeting }) => sum + meeting.participantIds.length, 0),
        totalConnections: engine.connected.reduce((sum, { connections }) => sum + connections, 0),
        resyncs: 0,
        errors: [],
      },
    })),
  },
  {
    method: 'GET',
    path: /^\/api\/admin\/premium-users$/,
    expect: forAdmins(({ engine }) => ({
      status: 200,
      read: ({ users }) => users.map(({ ref }) => engine.directory.keyByReference(ref)).sort(),
      says: [...engine.premium].sort(),
    })),
  },
  {
    method: 'GET',
    path: /^\/api\/meetings\/[^/]+\/log$/,
    expect({ handler, after }) {
      const followed = after.get(handler.url.split('/').at(-2));
      if (!followed || followed.meeting.deletedAt !== undefined) return refused(404, /not found/i);
      return { status: 200, says: followed.log };
    },
  },
  {
    method: 'POST',
    path: /^\/api\/meetings\/[^/]+\/read-agenda$/,
    expect: readingAgenda((site, { url }) => site.page(url)),
  },
  {
    method: 'POST',
    path: /^\/api\/meetings\/[^/]+\/read-agenda-file$/,
    expect: readingAgenda((site, { source }) => site.file(source)),
  },
  {
    method: 'POST',
    path: /^\/api\/meetings\/[^/]+\/import-agenda$/,
    expect: importChosen,
  },
  {
    method: 'POST',
    path: /^\/api\/meetings$/,
    expect({ handler, meetings, after, engine }) {
      const { title, chairs } = handler.request.body;
      const id = [...after.keys()].find((known) => !meetings.has(known)) ?? '(new meeting, which isn’t there)';
      const { provider } = handler.person;
      const chairIds = chairs.map((chair) =>
        'accountId' in chair ? keyOf(chair) : engine.directory.keyByHandle(provider, chair.handle, { users: {} }),
      );
      const meeting = {
        id,
        createdAt: new Date(engine.now).toISOString(),
        title: title?.trim() || id,
        participantIds: [],
        chairIds: [...new Set(chairIds)],
        agenda: [],
        queue: { entries: {}, orderedIds: [], closed: true },
        current: { topicSpeakers: [] },
      };
      meetings.set(id, { meeting, log: [], added: [], undo: null });
      return { status: 201 };
    },
  },
  {
    method: 'DELETE',
    path: /^\/api\/admin\/meetings\/[^/]+$/,
    takeBack: putDeletedBack(idIn),
    expect: forAdmins(({ handler, meetings, engine }) => {
      const followed = meetings.get(idIn(handler.url));
      if (!followed || followed.meeting.deletedAt !== undefined) return refused(404, /not found/i);
      const deletedAt = new Date(engine.now).toISOString();
      meetings.set(followed.meeting.id, { ...followed, meeting: { ...followed.meeting, deletedAt } });
      return { status: 200 };
    }),
  },
  {
    method: 'POST',
    path: /^\/api\/admin\/meetings\/[^/]+\/restore$/,
    takeBack: putDeletedBack((url) => url.split('/').at(-2)),
    expect: forAdmins(({ handler, meetings }) => {
      const followed = meetings.get(handler.url.split('/').at(-2));
      if (!followed || followed.meeting.deletedAt === undefined) return refused(404, /not found/i);
      const { deletedAt: _, ...meeting } = followed.meeting;
      meetings.set(meeting.id, { ...followed, meeting });
      return { status: 200 };
    }),
  },
  {
    method: 'POST',
    path: /^\/api\/admin\/premium-users$/,
    doneAtOnce: true,
    expect: forAdmins(({ handler, engine }) => {
      engine.premium.add(engine.directory.keyByReference(handler.request.body.username));
      return { status: 200 };
    }),
  },
  {
    method: 'DELETE',
    path: /^\/api\/admin\/premium-users\/[^/]+$/,
    doneAtOnce: true,
    expect: forAdmins(({ handler, engine }) => {
      engine.premium.delete(engine.directory.keyByReference(idIn(handler.url)));
      return { status: 200 };
    }),
  },
];
