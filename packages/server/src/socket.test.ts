import { describe, it, expect, expectTypeOf, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import express from 'express';
import session from 'express-session';
import { createServer, type Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type {
  AdvanceResponse,
  AgendaAddedDelta,
  AgendaAdvancedDelta,
  AgendaEntry,
  AgendaItem,
  ClientToServerEvents,
  ConclusionEditedDelta,
  LogEntry,
  MeetingState,
  NextAgendaItemPayload,
  MeetingTitleSetDelta,
  NextSpeakerPayload,
  PollRequestedEvent,
  PollRequestRemovedEvent,
  QueueEditedDelta,
  QueueEntryType,
  QueueReorderedDelta,
  QueueSupportedDelta,
  ServerToClientEvents,
  SpeakerAdvancedDelta,
  User,
  VisiblePointsOfOrderDelta,
} from '@tcq/shared';
import {
  currentAgendaItem,
  isAgendaItem,
  meetingConcluded,
  MS_PER_MINUTE,
  userKey,
  MAX_AGENDA_ENTRIES,
  MAX_CHAIRS,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_ENTRIES_PER_USER,
  MAX_MARKDOWN_DEPTH,
  MAX_QUEUE_TOPIC_LENGTH,
  eventCost,
  MAX_SUPPORTERS,
} from '@tcq/shared';
import { MeetingManager, ensureUser, MAX_MEETING_USERS, MEETING_SIZE_BUDGET_BYTES } from './meetings.js';
import { MeetingLookups } from './meetingLookups.js';
import { RATE_LIMITS } from './rateLimit.js';
import { githubProvider } from './auth/github.js';
import { githubUser } from './auth/githubUser.js';
import { googleUser } from './auth/googleUser.js';
import { emitFullState, getActiveConnectionCount, registerSocketHandlers, MAX_SOCKETS_PER_USER } from './socket.js';
import { resetKnownUsersForTesting } from './knownUsers.js';
import { toSessionUser } from './session.js';
import { captureLog } from './test/captureLog.js';
import { InMemoryStore } from './test/inMemoryStore.js';
import { createClientSurrogate } from './test/clientSurrogate.js';
import { emitInParallel } from './test/concurrency.js';
import { AppSettingsManager } from './appSettingsManager.js';
import { InMemoryAppSettingsStore } from './test/inMemoryAppSettingsStore.js';

// --- Helpers ---

/** Narrow an entry we expect to be an agenda item — fails if it's not. */
function asItem(entry: AgendaEntry | undefined): AgendaItem {
  if (!entry || !isAgendaItem(entry)) throw new Error('expected an AgendaItem');
  return entry;
}

/** Typed client socket matching our event interfaces (reversed: client receives ServerToClient). */
type TypedClientSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

interface TestContext {
  httpServer: HttpServer;
  io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
  meetingManager: MeetingManager;
  appSettings: AppSettingsManager;
  meetingLookups: MeetingLookups;
  baseUrl: string;
}

/** Advance a meeting past its current agenda item with `conclusion`, and return the ID of the log entry that ends it. */
function finishCurrentItem(manager: MeetingManager, meetingId: string, conclusion?: string): string {
  manager.nextAgendaItem(meetingId, CHAIR, conclusion);
  return manager
    .getLog(meetingId)
    .filter((entry) => entry.type === 'agenda-item-finished')
    .at(-1)!.id;
}

/** The default test user — used by most socket tests as the session identity. */
const TEST_USER: User = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
const CHAIR = userKey(TEST_USER);

/**
 * Middleware that signs in `user`, or whoever `connectClient` names for the
 * connection, with `accessToken` as their provider's credential if given.
 */
function sessionAs(user: User, accessToken?: string): express.RequestHandler {
  return (req, _res, next) => {
    if (!req.session.user) {
      const as = new URL(req.url, 'http://localhost').searchParams.get('as');
      req.session.user = toSessionUser(as === null ? user : (JSON.parse(as) as User));
      if (accessToken !== undefined) req.session.accessToken = accessToken;
    }
    next();
  };
}

/** Spin up a test server with Express session + a specific session user. */
function createTestServer(user: User = TEST_USER, accessToken?: string): TestContext {
  const app = express();
  const httpServer = createServer(app);

  const sessionMiddleware = session({
    secret: 'test-secret',
    resave: false,
    saveUninitialized: false,
  });

  const authMiddleware = sessionAs(user, accessToken);

  app.use(sessionMiddleware);
  app.use(authMiddleware);

  const meetingManager = new MeetingManager(new InMemoryStore());
  const appSettings = new AppSettingsManager(new InMemoryAppSettingsStore());
  const meetingLookups = new MeetingLookups(meetingManager);

  // Match the production parser choice (see packages/server/src/index.ts)
  // so the existing handler tests double as integration coverage for the
  // wire format — anything that's stringly JSON-clean but breaks under
  // msgpack (e.g. an explicit `undefined` value sneaking into a payload)
  // shows up here instead of in production.
  const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: { origin: '*', credentials: true },
    parser: msgpackParser,
  });

  // Share session with Socket.IO (same as production setup)
  io.engine.use(sessionMiddleware);
  io.engine.use(authMiddleware);

  registerSocketHandlers(io, meetingManager, appSettings, meetingLookups);

  return { httpServer, io, meetingManager, appSettings, meetingLookups, baseUrl: '' };
}

/** Start the test server on a random port. */
function listen(ctx: TestContext): Promise<string> {
  return new Promise((resolve) => {
    ctx.httpServer.listen(0, () => {
      const addr = ctx.httpServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      ctx.baseUrl = `http://localhost:${port}`;
      resolve(ctx.baseUrl);
    });
  });
}

/**
 * Create a client socket connected to the test server. `auth` is sent in the
 * handshake, as the app's client sends the meeting it is joining. `as` signs
 * the connection in as somebody other than the server's default user.
 */
function connectClient(baseUrl: string, auth?: { meetingId: string }, as?: User): TypedClientSocket {
  return ioClient(baseUrl, {
    // Disable reconnection in tests so disconnects are clean
    reconnection: false,
    transports: ['websocket'],
    // Must match the server-side parser configured above.
    parser: msgpackParser,
    auth,
    query: as && { as: JSON.stringify(as) },
  });
}

/** Wait for a socket event and return the payload. */
function waitForEvent<T>(socket: TypedClientSocket, event: string): Promise<T> {
  return new Promise((resolve) => {
    socket.once(event as any, (data: T) => resolve(data));
  });
}

/**
 * Wait for `client` to hear of the next change to its meeting, then give the
 * meeting as the server has it. Throws if the server sends an error instead,
 * as it does when it refuses something.
 *
 * `log:appended`, `activeConnections`, and `server:revision` are ignored: they
 * don't report a change to the meeting, and one that arrives late (such as the
 * `server:revision` just before the first `state`) could otherwise pass for the
 * change before the server has even heard of it.
 */
const IGNORED_EVENTS_FOR_WAIT = new Set(['log:appended', 'activeConnections', 'server:revision']);
function waitForChange(client: TypedClientSocket, mgr: MeetingManager, meetingId: string): Promise<MeetingState> {
  return new Promise<MeetingState>((resolve, reject) => {
    client.onAny(function handler(event: string, payload: unknown) {
      if (IGNORED_EVENTS_FOR_WAIT.has(event)) return;
      client.offAny(handler);
      const meeting = mgr.get(meetingId);
      if (event === 'error') reject(new Error(`The server sent an error: ${String(payload)}`));
      else if (meeting) resolve(meeting);
      else reject(new Error(`Meeting ${meetingId} no longer exists`));
    });
  });
}

// --- Tests ---

// Checked when the tests are type-checked, not when they run.
describe('what the server may send a client', () => {
  type Sent<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];

  it('is a meeting, a poll request, or a list of points of order only once it is made for that client', () => {
    // Some poll requests are for chairs and their requester alone.
    expectTypeOf<MeetingState>().not.toExtend<Sent<'state'>>();
    expectTypeOf<PollRequestedEvent>().not.toExtend<Sent<'poll:requested'>>();
    expectTypeOf<PollRequestRemovedEvent>().not.toExtend<Sent<'poll:requestRemoved'>>();
    // So are points of order, once the meeting has concluded.
    expectTypeOf<VisiblePointsOfOrderDelta>().not.toExtend<Sent<'pointsOfOrder:visible'>>();
  });

  it('is to the client what it was', () => {
    expectTypeOf<Sent<'state'>>().toExtend<MeetingState>();
    expectTypeOf<Sent<'poll:requested'>>().toExtend<PollRequestedEvent>();
    expectTypeOf<Sent<'poll:requestRemoved'>>().toExtend<PollRequestRemovedEvent>();
    expectTypeOf<Sent<'pointsOfOrder:visible'>>().toExtend<VisiblePointsOfOrderDelta>();
  });
});

describe('Socket.IO integration', () => {
  let ctx: TestContext;
  let clients: TypedClientSocket[];

  beforeEach(async () => {
    ctx = createTestServer();
    await listen(ctx);
    clients = [];
  });

  afterEach(async () => {
    // Disconnect all clients
    for (const client of clients) {
      client.disconnect();
    }
    // Close the server
    ctx.io.close();
    await new Promise<void>((resolve) => ctx.httpServer.close(() => resolve()));
  });

  /** Helper to create and track a client socket. */
  function makeClient(auth?: { meetingId: string }, as?: User): TypedClientSocket {
    const client = connectClient(ctx.baseUrl, auth, as);
    clients.push(client);
    return client;
  }

  it('receives full meeting state after joining', async () => {
    // Create a meeting via the manager
    const meeting = ctx.meetingManager.create([
      githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
    ]);

    // Connect a client and join the meeting
    const client = makeClient({ meetingId: meeting.id });
    const state = await waitForChange(client, ctx.meetingManager, meeting.id);
    expect(state.id).toBe(meeting.id);
    expect(state.chairIds).toHaveLength(1);
    expect(state.users[state.chairIds[0]].handle).toBe('testuser');
    expect(state.agenda).toEqual([]);
    expect(state.queue.orderedIds).toEqual([]);
  });

  it('two clients in the same meeting both receive state', async () => {
    const meeting = ctx.meetingManager.create([
      githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
    ]);

    // Both join the same meeting
    const client1 = makeClient({ meetingId: meeting.id });
    const client2 = makeClient({ meetingId: meeting.id });
    const state1Promise = waitForEvent<MeetingState>(client1, 'state');
    const state2Promise = waitForEvent<MeetingState>(client2, 'state');

    const [state1, state2] = await Promise.all([state1Promise, state2Promise]);

    expect(state1.id).toBe(meeting.id);
    expect(state2.id).toBe(meeting.id);
  });

  it('records the joining user in meeting.users even when they are not otherwise referenced', async () => {
    // The meeting is created with a different chair (not TEST_USER), so
    // the joining socket's user starts out absent from meeting.users.
    // After the socket joins, the join handler must surface them in
    // `users` so the username-autocomplete tier-1 (people in this
    // meeting) includes passive observers.
    const chairUser: User = githubUser({ id: 998, login: 'chair', name: 'Chair', organisation: '' });
    const meeting = ctx.meetingManager.create([chairUser]);
    expect(Object.keys(meeting.users)).toEqual([userKey(chairUser)]);

    const client = makeClient({ meetingId: meeting.id });
    await waitForChange(client, ctx.meetingManager, meeting.id);

    const updated = ctx.meetingManager.get(meeting.id)!;
    expect(updated.users[userKey(TEST_USER)]).toMatchObject({
      provider: TEST_USER.provider,
      accountId: TEST_USER.accountId,
      handle: TEST_USER.handle,
      name: TEST_USER.name,
      organisation: TEST_USER.organisation,
    });
  });

  it('does not receive state when joining a non-existent meeting', async () => {
    // Join a meeting that doesn't exist
    const client = makeClient({ meetingId: 'no-such-meeting' });
    const stateArrived = waitForEvent<MeetingState>(client, 'state').then(() => true);

    // Wait a short time — no `state` event should arrive (the server
    // emits `error` for an unknown meeting, but that's a different event
    // and isn't what this test is asserting against).
    const received = await Promise.race([
      stateArrived,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ]);

    expect(received).toBe(false);
  });

  it('rejects join on a soft-deleted meeting (no state, emits error)', async () => {
    // Soft-deleted meetings look exactly like non-existent meetings to
    // the join handler — error event is fired, no state is sent.
    const meeting = ctx.meetingManager.create([TEST_USER]);
    await ctx.meetingManager.softDelete(meeting.id);

    const client = makeClient({ meetingId: meeting.id });
    const errorPromise = waitForEvent<string>(client, 'error');
    const statePromise = waitForEvent<MeetingState>(client, 'state').then(() => true);

    expect(await errorPromise).toBe('Meeting not found');

    const stateArrived = await Promise.race([
      statePromise,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ]);
    expect(stateArrived).toBe(false);
  });

  it('never sends, stores, or logs the access token of a signed-in user', async () => {
    const tokenCtx = createTestServer(TEST_USER, 'secret-token');
    await listen(tokenCtx);
    const otherChair = githubUser({ id: 7, login: 'other-chair', name: 'Other', organisation: '' });
    const meeting = tokenCtx.meetingManager.create([TEST_USER, otherChair]);
    tokenCtx.meetingManager.addAgendaItem(meeting.id, 'First', [TEST_USER]);
    const statement = tokenCtx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Agreed (EOM)', otherChair)!;
    const logged = vi.spyOn(console, 'log');
    // The observer joins first, so that it hears of the actor joining.
    const observer = connectClient(tokenCtx.baseUrl, { meetingId: meeting.id });
    clients.push(observer);
    const received: unknown[] = [];
    observer.onAny((event, ...args) => received.push([event, ...args]));
    try {
      await waitForEvent<MeetingState>(observer, 'state');
      const actor = connectClient(tokenCtx.baseUrl, { meetingId: meeting.id });
      clients.push(actor);
      await waitForEvent<MeetingState>(actor, 'state');

      // Every event whose broadcast carries the acting user's record, or
      // whose logged payload is expanded to include it.
      const broadcasts = [
        'agenda:added',
        'agenda:advanced',
        'queue:added',
        'queue:supported',
        'speaker:advanced',
        'poll:started',
        'chairs:updated',
      ].map((event) => waitForEvent(observer, event));
      const self = { provider: TEST_USER.provider, accountId: TEST_USER.accountId };
      actor.emit('queue:support', { id: statement.id, supported: true });
      actor.emit('agenda:add', { name: 'Second', presenters: [self] });
      await new Promise<AdvanceResponse>((resolve) =>
        actor.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, resolve),
      );
      await new Promise<AdvanceResponse>((resolve) =>
        actor.emit('queue:add', { type: 'topic', topic: 'A topic' }, resolve),
      );
      const speaker = tokenCtx.meetingManager.get(meeting.id)!.current.speaker;
      actor.emit('queue:next', { currentSpeakerEntryId: speaker?.id ?? null }, () => {});
      actor.emit('poll:start', { options: samplePollOptions });
      actor.emit('meeting:removeChair', { provider: otherChair.provider, accountId: otherChair.accountId });
      await Promise.all(broadcasts);

      // These need the poll started above.
      const pollBroadcasts = ['poll:reacted', 'poll:requested'].map((event) => waitForEvent(observer, event));
      const { poll } = tokenCtx.meetingManager.get(meeting.id)!;
      actor.emit('poll:react', { optionId: poll!.options[0].id, reacted: true });
      actor.emit('poll:request', { options: samplePollOptions, topic: 'Another?' });
      await Promise.all(pollBroadcasts);

      expect(JSON.stringify(received)).not.toContain('secret-token');
      expect(JSON.stringify(tokenCtx.meetingManager.get(meeting.id))).not.toContain('secret-token');
      expect(JSON.stringify(logged.mock.calls)).not.toContain('secret-token');
    } finally {
      logged.mockRestore();
      observer.disconnect();
      tokenCtx.io.close();
    }
  });

  describe('joining the meeting named in the handshake', () => {
    it('stays in that meeting, though asked to join another as it once could be', async () => {
      const own = ctx.meetingManager.create([TEST_USER]);
      const other = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(own.id);

      (client as unknown as { emit: (event: string, ...args: unknown[]) => void }).emit('join', other.id);
      const resynced = waitForEvent<MeetingState>(client, 'state');
      client.emit('state:resync');
      expect((await resynced).id).toBe(own.id);
      expect(getActiveConnectionCount(other.id)).toBe(0);
    });

    it('handles events emitted before the socket connected', async () => {
      // Socket.IO buffers whatever a client emits while it is connecting or
      // reconnecting, and sends it the moment it connects. By then the socket
      // must already be in its meeting, or the buffered events are dropped.
      const meeting = createRunningMeeting([TEST_USER]);
      const client = makeClient({ meetingId: meeting.id });

      const response = await client.timeout(2000).emitWithAck('queue:add', { type: 'topic', topic: 'Sent early' });
      expect(response.ok).toBe(true);
      const { queue } = ctx.meetingManager.get(meeting.id)!;
      expect(queue.orderedIds.map((id) => queue.entries[id].topic)).toEqual(['Sent early']);
    });

    it('joins the same meeting whatever letter case its ID is in', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const other = await joinMeeting(meeting.id);
      const client = makeClient({ meetingId: meeting.id.toUpperCase() });
      await waitForEvent(client, 'state');

      const heard = waitForEvent(other, 'queue:closedChanged');
      client.emit('queue:setClosed', { closed: true });
      await expect(heard).resolves.toMatchObject({ closed: true });
      expect(getActiveConnectionCount(meeting.id)).toBe(2);
    });

    it('reports a meeting that does not exist', async () => {
      const client = makeClient({ meetingId: 'no-such-meeting' });

      expect(await waitForEvent<string>(client, 'error')).toBe('Meeting not found');
    });

    it('refuses to join any meeting once a user has looked up too many that don’t exist, closing the connection', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      // With its log out of memory, reading it would make the refusal slower
      // than one for a meeting that doesn't exist.
      await ctx.meetingManager.flush();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
      ctx.meetingManager.unloadIdleLogs();
      clock.mockRestore();
      // The budget is shared with the routes that look meetings up, so most of
      // it can be spent here.
      const user = toSessionUser(TEST_USER);
      for (let i = 1; i < RATE_LIMITS.meetingLookupMisses.limit; i++) ctx.meetingLookups.find(`guess-${i}`, user);
      expect(await waitForEvent<string>(makeClient({ meetingId: 'guess-0' }), 'error')).toBe('Meeting not found');

      const client = makeClient({ meetingId: meeting.id });
      const closed = waitForEvent(client, 'disconnect');
      expect(await waitForEvent<string>(client, 'error')).toMatch(
        /^You’ve looked up too many meetings that don’t exist\. Try again in /,
      );
      // So that the page tries again later.
      await closed;
      expect(ctx.meetingManager.isLogLoaded(meeting.id)).toBe(false);
    });
  });

  // -- Agenda events --

  /** Helper: connect a client, as `TEST_USER` unless told otherwise, join a meeting, and wait for initial state. */
  async function joinMeeting(meetingId: string, as?: User): Promise<TypedClientSocket> {
    const client = makeClient({ meetingId }, as);
    await waitForChange(client, ctx.meetingManager, meetingId);
    return client;
  }

  /**
   * Helper: a page that has a meeting open, as the app would. Anything else
   * has to be listening before the page joins to hear of its first `state`.
   */
  async function joinWithSurrogate(meetingId: string, as?: User) {
    const socket = makeClient({ meetingId }, as);
    const surrogate = createClientSurrogate(socket);
    await surrogate.waitForVersion(0);
    return { socket, surrogate };
  }

  /**
   * Helper: a meeting's state without what its clients may be behind on.
   * `lastAdvancementBy` is cleared on the server after each advance, and the
   * others are kept for admins, and change without clients being told.
   */
  function normalise(state: MeetingState | null | undefined) {
    if (!state) return state;
    const {
      lastAdvancementBy: _by,
      lastConnectionTime: _connected,
      maxConcurrent: _concurrent,
      ...operational
    } = state.operational;
    return { ...state, operational };
  }

  /**
   * Helper: say that the chairs of `meeting` have opened it before. Their
   * joining it is then no change to it, so a test's own first change is
   * version 1.
   */
  function openedBefore(meeting: MeetingState): MeetingState {
    meeting.participantIds.push(...meeting.chairIds);
    return meeting;
  }

  /**
   * Helper: create a meeting that is already under way — a first agenda item
   * exists and is current. That's the precondition for adding anything to the
   * queue, so queue tests that are exercising queue behaviour (rather than the
   * meeting lifecycle) start from here.
   *
   * The item deliberately has no presenters, so `current.speaker` stays unset
   * and the resulting state differs from a freshly-created meeting only in
   * having an agenda item current.
   */
  function createRunningMeeting(chairs: Parameters<MeetingManager['create']>[0]) {
    const meeting = ctx.meetingManager.create(chairs);
    ctx.meetingManager.addAgendaItem(meeting.id, 'Queue test item', []);
    ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
    return meeting;
  }

  it('sends everyone what each change adds to the log, so that nobody has to fetch it', async () => {
    const meeting = ctx.meetingManager.create([TEST_USER]);
    for (const name of ['First', 'Second']) ctx.meetingManager.addAgendaItem(meeting.id, name, [TEST_USER]);
    const client = await joinMeeting(meeting.id);
    const observer = await joinMeeting(
      meeting.id,
      githubUser({ id: 2, login: 'observer', name: '', organisation: '' }),
    );
    const received: LogEntry[] = [];
    observer.on('log:appended', ({ afterId, entries }) => {
      expect(afterId).toBe(received.at(-1)?.id ?? null);
      received.push(...entries);
    });
    // The log comes first, so that a topic that has just ended, or an undone
    // turn, never goes missing from the Log tab until it catches up.
    const order: string[] = [];
    observer.onAny((event: string) => order.push(event));
    const advanceAgenda = () =>
      client.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null });
    const turn = () => ({ currentSpeakerEntryId: meeting.current.speaker?.id ?? null });

    await advanceAgenda();
    ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A topic', TEST_USER);
    await client.emitWithAck('queue:next', turn());
    await client.emitWithAck('queue:undoNext', turn());
    const options = ['Yes', 'No'].map((label) => ({ emoji: '👍', label }));
    await client.emitWithAck('poll:start', { options, multiSelect: false });
    client.emit('poll:stop');
    await advanceAgenda();
    await advanceAgenda();
    await client.emitWithAck('agenda:add', { name: 'One more thing', presenters: [] });
    await advanceAgenda();

    const log = ctx.meetingManager.getLog(meeting.id);
    await vi.waitFor(() => expect(order.slice(-3)).toEqual(['agenda:added', 'log:appended', 'agenda:advanced']));
    expect(received).toEqual(JSON.parse(JSON.stringify(log)));
    expect(new Set(received.map((e) => e.type)).size).toBe(6);
    expect(order).toEqual([
      ...['log:appended', 'agenda:advanced'],
      ...['log:appended', 'speaker:advanced'],
      ...['log:appended', 'speaker:advanced'],
      'poll:started',
      ...['log:appended', 'poll:stopped'],
      ...['log:appended', 'agenda:advanced'],
      ...['log:appended', 'agenda:advanced'],
      'agenda:added',
      ...['log:appended', 'agenda:advanced'],
    ]);
  });

  describe('opening a meeting whose log isn’t in memory', () => {
    /** Run `unloadIdleLogs` as if an hour had passed. */
    function unloadIdleLogs() {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
      ctx.meetingManager.unloadIdleLogs();
      clock.mockRestore();
    }

    /** A meeting under way that nobody has had open for a while. */
    async function idleMeeting() {
      const meeting = createRunningMeeting([TEST_USER]);
      await ctx.meetingManager.flush();
      unloadIdleLogs();
      expect(ctx.meetingManager.isLogLoaded(meeting.id)).toBe(false);
      return meeting;
    }

    it('refuses a user who has had too many logs read, closing the connection', async () => {
      const { limit } = RATE_LIMITS.logReads;
      const meetings = await Promise.all(Array.from({ length: limit + 1 }, () => idleMeeting()));
      // The budget is shared with the routes that read logs, so most of it can be spent here.
      const user = toSessionUser(TEST_USER);
      for (const meeting of meetings.slice(1, limit)) {
        expect(await ctx.meetingLookups.loadLog(meeting.id, user)).toBeUndefined();
      }
      await waitForChange(makeClient({ meetingId: meetings[0].id }), ctx.meetingManager, meetings[0].id);

      const client = makeClient({ meetingId: meetings[limit].id });
      const closed = waitForEvent(client, 'disconnect');
      expect(await waitForEvent<string>(client, 'error')).toMatch(
        /^You’ve opened too many meetings that nobody had open lately\. Try again in /,
      );
      await closed;
      expect(ctx.meetingManager.isLogLoaded(meetings[limit].id)).toBe(false);
    });

    it('reads the log before handling anything else', async () => {
      const meeting = await idleMeeting();
      const client = makeClient({ meetingId: meeting.id });
      const { agendaItemId } = meeting.current;
      const response = await client
        .timeout(2000)
        .emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: agendaItemId ?? null });
      expect(response).toMatchObject({ ok: true });
      expect(ctx.meetingManager.getLog(meeting.id).map((e) => e.type)).toEqual([
        'meeting-started',
        'agenda-item-started',
        'agenda-item-finished',
      ]);
    });

    it('keeps the log in memory until everyone has left', async () => {
      const meeting = await idleMeeting();
      const [first, second] = [makeClient({ meetingId: meeting.id }), makeClient({ meetingId: meeting.id })];
      await Promise.all([waitForEvent(first, 'state'), waitForEvent(second, 'state')]);

      first.disconnect();
      await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(1));
      unloadIdleLogs();
      expect(ctx.meetingManager.isLogLoaded(meeting.id)).toBe(true);

      second.disconnect();
      await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(0));
      unloadIdleLogs();
      expect(ctx.meetingManager.isLogLoaded(meeting.id)).toBe(false);
    });

    it('says so and disconnects if it can’t be read', async () => {
      const meeting = await idleMeeting();
      vi.spyOn(ctx.meetingManager, 'loadLog').mockRejectedValue(new Error('Firestore is unavailable'));
      const client = makeClient({ meetingId: meeting.id });
      expect(await waitForEvent<string>(client, 'error')).toMatch(/Couldn’t load this meeting/);
      await vi.waitFor(() => expect(client.connected).toBe(false));
      expect(getActiveConnectionCount(meeting.id)).toBe(0);
    });
  });

  describe('activeConnections broadcast', () => {
    it('reports 1 to the first client that joins', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = makeClient({ meetingId: meeting.id });
      expect(await waitForEvent<number>(client, 'activeConnections')).toBe(1);
    });

    it('reports 2 to both clients when a second client joins', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      // First client joins and drains its initial activeConnections=1 event
      // inside the joinMeeting helper flow (it will have fired by the time
      // the 'state' event resolves the helper).
      const client1 = await joinMeeting(meeting.id);

      // Listeners for the NEXT activeConnections event on each client.
      const client1Update = waitForEvent<number>(client1, 'activeConnections');
      const client2 = makeClient({ meetingId: meeting.id });
      const client2Initial = waitForEvent<number>(client2, 'activeConnections');

      expect(await client1Update).toBe(2);
      expect(await client2Initial).toBe(2);
    });

    it('reports the decremented count to remaining clients on disconnect', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client1 = await joinMeeting(meeting.id);
      const client1SeesSecond = waitForEvent<number>(client1, 'activeConnections');
      const client2 = await joinMeeting(meeting.id);
      expect(await client1SeesSecond).toBe(2);

      // Register a listener on client1 for the NEXT activeConnections event
      // (the one triggered by client2 disconnecting).
      const client1Update = waitForEvent<number>(client1, 'activeConnections');
      client2.disconnect();
      expect(await client1Update).toBe(1);
    });
  });

  describe('activity tracking', () => {
    // Preset on a meeting so a test can tell whether an action moved its
    // `lastActivityTime` (the retention clock).
    const PAST = '2026-01-01T00:00:00.000Z';
    const chairUser = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });

    it('does not count joining or leaving a meeting as activity', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      meeting.operational.lastActivityTime = PAST;
      meeting.operational.lastConnectionTime = PAST;

      const client = await joinMeeting(meeting.id);
      expect(meeting.operational.lastConnectionTime).not.toBe(PAST);

      client.disconnect();
      await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(0));
      expect(meeting.operational.lastActivityTime).toBe(PAST);
    });

    it('does not count the author of an unfinished entry coming or going as activity', async () => {
      const meeting = createRunningMeeting([chairUser]);
      const chair = await joinMeeting(meeting.id, chairUser);
      const client = await joinMeeting(meeting.id);
      const { entryId } = await new Promise<AdvanceResponse>((resolve) =>
        client.emit('queue:add', { type: 'topic', pending: true }, resolve),
      );
      meeting.operational.lastActivityTime = PAST;

      const marked = waitForEvent<QueueEditedDelta>(chair, 'queue:edited');
      client.disconnect();
      expect((await marked).entry).toMatchObject({ id: entryId, disconnected: true });
      await joinMeeting(meeting.id);
      expect(meeting.queue.entries[entryId!]).not.toHaveProperty('disconnected');
      expect(meeting.operational.lastActivityTime).toBe(PAST);
    });

    it('counts an accepted change to the meeting as activity', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);
      meeting.operational.lastActivityTime = PAST;

      const before = Date.now();
      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:setClosed', { closed: false });
      await p;
      expect(Date.parse(meeting.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);
    });

    it('tells those who have the meeting open when it last had any', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([TEST_USER]));
      meeting.operational.lastActivityTime = PAST;
      const { socket, surrogate } = await joinWithSurrogate(meeting.id);

      // Somebody else arriving is a delta, but not activity.
      await joinMeeting(meeting.id, chairUser);
      await surrogate.waitForVersion(1);
      expect(surrogate.state!.operational.lastActivityTime).toBe(PAST);

      socket.emit('queue:setClosed', { closed: false });
      await surrogate.waitForVersion(2);
      expect(surrogate.state!.operational.lastActivityTime).not.toBe(PAST);
      expect(surrogate.state!.operational.lastActivityTime).toBe(meeting.operational.lastActivityTime);
    });

    it('does not count a rejected change as activity', async () => {
      const meeting = ctx.meetingManager.create([chairUser]);
      const client = await joinMeeting(meeting.id);
      meeting.operational.lastActivityTime = PAST;

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'Not allowed', presenters: [] });
      expect(await errorPromise).toMatch(/only chairs/i);
      expect(meeting.operational.lastActivityTime).toBe(PAST);
    });

    it('counts filing and withdrawing a poll request as activity', async () => {
      const meeting = createRunningMeeting([chairUser]);
      const client = await joinMeeting(meeting.id);
      meeting.operational.lastActivityTime = PAST;

      const before = Date.now();
      const requested = waitForEvent<{ request: { id: string } }>(client, 'poll:requested');
      client.emit('poll:request', { options: samplePollOptions });
      const { request } = await requested;
      expect(Date.parse(meeting.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);

      meeting.operational.lastActivityTime = PAST;
      const removed = waitForEvent<{ id: string }>(client, 'poll:requestRemoved');
      client.emit('poll:dismissRequest', { id: request.id });
      await removed;
      expect(Date.parse(meeting.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);
    });
  });

  describe('agenda:add', () => {
    it('adds an agenda item and broadcasts updated state', async () => {
      // Mock user (ghid: 1, ghUsername: testuser) is a chair
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);

      const client = await joinMeeting(meeting.id);

      // Listen for the state update after adding
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:add', { name: 'First item', presenters: [{ handle: 'testuser' }], duration: 15 });
      const state = await statePromise;

      expect(state.agenda).toHaveLength(1);
      const first = asItem(state.agenda[0]);
      expect(first.name).toBe('First item');
      expect(state.users[first.presenterIds[0]].handle).toBe('testuser');
      expect(first.durationMs).toBe(15 * MS_PER_MINUTE);
    });

    it('broadcasts to all clients in the meeting', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);

      const client1 = await joinMeeting(meeting.id);
      const client2 = await joinMeeting(meeting.id);

      // Client 2 waits for the broadcast (now a delta, not a full state)
      const state2Promise = waitForChange(client2, ctx.meetingManager, meeting.id);
      client1.emit('agenda:add', { name: 'Broadcast test', presenters: [{ handle: 'testuser' }] });
      const state2 = await state2Promise;

      expect(state2.agenda).toHaveLength(1);
      expect(state2.agenda[0].name).toBe('Broadcast test');
    });

    // Users may type or paste presenter handles in GitHub-style `@name`
    // form; the schema strips a leading `@` and surrounding whitespace
    // before the handler resolves the presenter to a user.
    it('strips a leading @ and surrounding whitespace from presenter usernames', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:add', {
        name: 'Presenter cleanup',
        presenters: [{ handle: ' @testuser ' }, { handle: '@ alice' }],
      });
      const state = await statePromise;

      const first = asItem(state.agenda[0]);
      expect(first.presenterIds).toHaveLength(2);
      expect(state.users[first.presenterIds[0]].handle).toBe('testuser');
      expect(state.users[first.presenterIds[1]].handle).toBe('alice');
    });

    it('enriches an unknown presenter via the mock-user seed in mock-auth mode', async () => {
      // Adding a presenter who isn't already in the meeting and isn't
      // the acting chair must go through the seed-aware mock helper, so
      // a login matching a TC39 seed entry shows up with that member's
      // real display name and company on the agenda item — not the bare
      // login. (When the seed isn't yet enriched, the helper falls back
      // to login-as-name with empty organisation; the test passes either
      // way.)
      const { DEV_USERS } = await import('@tcq/shared');
      const enriched = DEV_USERS.find((u) => u.name !== u.login && (u.organisation ?? '') !== '');
      const newPresenter = enriched ?? DEV_USERS[0];

      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);
      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:add', {
        name: 'Joint',
        presenters: [{ handle: 'testuser' }, { handle: newPresenter.login }],
      });
      const state = await statePromise;

      const item = asItem(state.agenda[0]);
      const presenterKey = item.presenterIds.find((id) => state.users[id].handle === newPresenter.login)!;
      expect(presenterKey).toBeDefined();
      expect(state.users[presenterKey]?.name).toBe(enriched?.name ?? newPresenter.login);
      expect(state.users[presenterKey]?.organisation).toBe(enriched?.organisation ?? '');
    });

    it('accepts an empty presenters list', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:add', { name: 'No presenter', presenters: [] });
      const state = await statePromise;

      expect(state.agenda).toHaveLength(1);
      const first = asItem(state.agenda[0]);
      expect(first.name).toBe('No presenter');
      expect(first.presenterIds).toEqual([]);
    });

    it('rejects add from non-chair', async () => {
      // Create meeting where chair is someone else (ghid: 99)
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);

      // Listen for error
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'Should fail', presenters: [{ handle: 'testuser' }] });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      // Agenda should still be empty
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });

    it('pauses a concluded meeting for a chair to resume, rather than starting the new item', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const { id: afterId } = ctx.meetingManager.addAgendaItem(meeting.id, 'Original', [owner])!;
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      const logged = [...ctx.meetingManager.getLog(meeting.id)];
      const client = await joinMeeting(meeting.id);

      // The new state comes with the item, so that clients show both at once.
      const added = waitForEvent<AgendaAddedDelta>(client, 'agenda:added');
      client.emit('agenda:add', { name: 'Follow-up', presenters: [{ handle: 'testuser' }] });
      const { entry, current } = await added;
      expect(entry.name).toBe('Follow-up');
      expect(current).toEqual({
        topicSpeakers: [],
        startedAt: meeting.current.startedAt,
        paused: { afterId, since: logged.at(-1)!.timestamp },
      });
      expect(ctx.meetingManager.getLog(meeting.id)).toEqual(logged);

      const resumed = waitForEvent<AgendaAdvancedDelta>(client, 'agenda:advanced');
      expect(await client.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: null })).toEqual({ ok: true });
      expect((await resumed).current.agendaItemId).toBe(entry.id);
      expect(ctx.meetingManager.getLog(meeting.id)).toEqual([
        ...logged,
        expect.objectContaining({ type: 'agenda-item-started', itemId: entry.id, chairId: userKey(owner) }),
      ]);
    });

    it('leaves a concluded meeting as it is when a session is added', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      const client = await joinMeeting(meeting.id);

      const added = waitForEvent<AgendaAddedDelta>(client, 'agenda:added');
      client.emit('session:add', { name: 'Overtime', capacity: 30 });
      expect(await added).not.toHaveProperty('current');
      expect(meetingConcluded(meeting.current)).toBe(true);
    });

    it('inserts after the entry afterId names, and says where in the delta', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const first = ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner])!;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);
      const deltaPromise = waitForEvent<{ entry: { name: string }; afterId?: string | null }>(client, 'agenda:added');
      client.emit('agenda:add', { name: 'Inserted', presenters: [], afterId: first.id });
      const delta = await deltaPromise;

      expect(delta.entry.name).toBe('Inserted');
      expect(delta.afterId).toBe(first.id);
      expect(ctx.meetingManager.get(meeting.id)!.agenda.map((e) => e.name)).toEqual(['First', 'Inserted', 'Second']);
    });

    it('refuses an afterId that names no entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'Orphan', presenters: [], afterId: 'no-such-entry' });
      const error = await errorPromise;

      expect(error).toMatch(/just deleted the entry above it/);
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });
  });

  describe('agenda:delete', () => {
    it('deletes an agenda item and broadcasts updated state', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'To delete', [
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ])!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:delete', { id: item.id });
      const state = await statePromise;

      expect(state.agenda).toHaveLength(0);
    });

    it('refuses to delete the current agenda item and emits an error', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const first = ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner])!;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);
      // Advance onto `first` so it becomes the current agenda item.
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      expect(ctx.meetingManager.get(meeting.id)!.current.agendaItemId).toBe(first.id);

      const client = await joinMeeting(meeting.id);

      const errorPromise = new Promise<string>((resolve) => {
        client.once('error', (msg: string) => resolve(msg));
      });
      client.emit('agenda:delete', { id: first.id });
      const msg = await errorPromise;

      expect(msg).toBe('You can’t delete the current agenda item.');
      // The agenda is unchanged and `current.agendaItemId` still points at `first`.
      const after = ctx.meetingManager.get(meeting.id)!;
      expect(after.agenda).toHaveLength(2);
      expect(after.current.agendaItemId).toBe(first.id);
    });
  });

  describe('agenda:reorder', () => {
    it('reorders agenda items and broadcasts updated state', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' }),
      ]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      ctx.meetingManager.addAgendaItem(meeting.id, 'A', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'B', [owner]);
      const itemC = ctx.meetingManager.addAgendaItem(meeting.id, 'C', [owner])!;

      const client = await joinMeeting(meeting.id);

      // Move C to the beginning (afterId: null)
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:reorder', { id: itemC.id, afterId: null });
      const state = await statePromise;

      expect(state.agenda.map((i) => i.name)).toEqual(['C', 'A', 'B']);
    });

    it('reorders a session entry through the same protocol', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const itemA = ctx.meetingManager.addAgendaItem(meeting.id, 'A', [owner])!;
      const session = ctx.meetingManager.addSession(meeting.id, 'Block', 30)!;
      const itemB = ctx.meetingManager.addAgendaItem(meeting.id, 'B', [owner])!;

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:reorder', { id: session.id, afterId: null });
      const state = await statePromise;

      expect(state.agenda.map((e) => e.id)).toEqual([session.id, itemA.id, itemB.id]);
    });

    it.each([
      { why: 'after an entry that has been deleted', chair: 1, afterId: 'deleted', error: /agenda just changed/ },
      { why: 'by somebody who is no longer a chair', chair: 2, afterId: null, error: /only chairs/i },
    ])('refuses a move $why, and sends the agenda back as it is', async ({ chair, afterId, error }) => {
      const meeting = ctx.meetingManager.create([githubUser({ id: chair, login: `user-${chair}` })]);
      const itemA = ctx.meetingManager.addAgendaItem(meeting.id, 'A', [])!;
      const itemB = ctx.meetingManager.addAgendaItem(meeting.id, 'B', [])!;
      const client = await joinMeeting(meeting.id);

      // The page has already drawn the move, so an error alone would leave it
      // showing an order nobody else sees.
      const refused = waitForEvent<string>(client, 'error');
      const sentBack = waitForEvent<MeetingState>(client, 'state');
      client.emit('agenda:reorder', { id: itemB.id, afterId });
      expect(await refused).toMatch(error);
      expect((await sentBack).agenda.map((e) => e.id)).toEqual([itemA.id, itemB.id]);
    });

    it('makes an item the next only while the meeting is where the mover thought it was', async () => {
      const meeting = ctx.meetingManager.create([githubUser({ id: 1, login: 'testuser' })]);
      const [chairId] = meeting.chairIds;
      const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => ctx.meetingManager.addAgendaItem(meeting.id, name, [])!);
      ctx.meetingManager.nextAgendaItem(meeting.id, chairId);
      const client = await joinMeeting(meeting.id);

      const moved = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:reorder', { id: d.id, afterId: a.id, currentAgendaItemId: a.id });
      expect((await moved).agenda.map((e) => e.name)).toEqual(['A', 'D', 'B', 'C']);

      // Another chair has advanced since, so that C would be passed over there.
      ctx.meetingManager.nextAgendaItem(meeting.id, chairId);
      const refused = waitForEvent<string>(client, 'error');
      const sentBack = waitForEvent<MeetingState>(client, 'state');
      client.emit('agenda:reorder', { id: c.id, afterId: a.id, currentAgendaItemId: a.id });
      expect(await refused).toBe('Couldn’t move that, as the meeting just moved on. Try again.');
      expect((await sentBack).agenda.map((e) => e.id)).toEqual([a.id, d.id, b.id, c.id]);
    });
  });

  describe('agenda:edit', () => {
    it('edits an agenda item and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'Old name', [owner])!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:edit', { id: item.id, name: 'New name' });
      const state = await statePromise;

      expect(state.agenda[0].name).toBe('New name');
    });

    it('stores an edited duration given in whole minutes as milliseconds', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner], 10)!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:edit', { id: item.id, duration: 25 });
      const state = await statePromise;

      expect(asItem(state.agenda[0]).durationMs).toBe(25 * MS_PER_MINUTE);
    });

    it('rejects edit from non-chair', async () => {
      // Meeting where chair is someone else (ghid: 99)
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ])!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:edit', { id: item.id, name: 'Hacked' });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      // Item should be unchanged
      expect(ctx.meetingManager.get(meeting.id)!.agenda[0].name).toBe('Item');
    });
  });

  // -- Session events --

  describe('session:add', () => {
    it('adds a session header and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('session:add', { name: 'Morning block', capacity: 90 });
      const state = await statePromise;

      expect(state.agenda).toHaveLength(1);
      const entry = state.agenda[0];
      expect(entry).toMatchObject({ kind: 'session', name: 'Morning block', capacity: 90 });
    });

    it('rejects non-positive capacity', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:add', { name: 'Block', capacity: 0 });
      await errorPromise;
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });

    it('rejects empty name', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:add', { name: '   ', capacity: 30 });
      await errorPromise;
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });

    it('rejects add from non-chair', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:add', { name: 'Block', capacity: 30 });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });

    it('inserts at the start when afterId is null, and says so in the delta', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);
      const deltaPromise = waitForEvent<{ entry: { name: string }; afterId?: string | null }>(client, 'agenda:added');
      client.emit('session:add', { name: 'Morning', capacity: 90, afterId: null });
      const delta = await deltaPromise;

      expect(delta.afterId).toBeNull();
      expect(ctx.meetingManager.get(meeting.id)!.agenda.map((e) => e.name)).toEqual(['Morning', 'Item']);
    });

    it('refuses an afterId that names no entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:add', { name: 'Morning', capacity: 90, afterId: 'no-such-entry' });
      const error = await errorPromise;

      expect(error).toMatch(/just deleted the entry above it/);
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(0);
    });
  });

  describe('session:edit', () => {
    it('updates name and capacity', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const session = ctx.meetingManager.addSession(meeting.id, 'Old', 30)!;

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('session:edit', { id: session.id, name: 'New', capacity: 45 });
      const state = await statePromise;

      expect(state.agenda[0]).toMatchObject({ kind: 'session', name: 'New', capacity: 45 });
    });

    it('rejects edit from non-chair', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      const session = ctx.meetingManager.addSession(meeting.id, 'Block', 30)!;

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:edit', { id: session.id, name: 'Hacked' });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.agenda[0]).toMatchObject({ name: 'Block' });
    });
  });

  describe('session:delete', () => {
    it('removes the session but keeps contained items', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const session = ctx.meetingManager.addSession(meeting.id, 'Block', 30)!;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Contained', [owner]);

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('session:delete', { id: session.id });
      const state = await statePromise;

      expect(state.agenda).toHaveLength(1);
      expect(state.agenda[0]).toMatchObject({ name: 'Contained' });
    });

    it('rejects delete from non-chair', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      const session = ctx.meetingManager.addSession(meeting.id, 'Block', 30)!;

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:delete', { id: session.id });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(1);
    });
  });

  // -- Queue events --

  describe('queue:add', () => {
    it('adds an entry and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'My topic' });
      const state = await statePromise;

      expect(state.queue.orderedIds).toHaveLength(1);
      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(entry.type).toBe('topic');
      expect(entry.topic).toBe('My topic');
      expect(state.users[entry.userId].handle).toBe('testuser');
    });

    // Only the window that added the entry opens an editor for it.
    it('tells the sender which entry is theirs, before anyone hears of it', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const heard: string[] = [];
      const added = new Promise<void>((resolve) =>
        client.once('queue:added', ({ entry }) => {
          heard.push(`added ${entry.id}`);
          resolve();
        }),
      );
      const response = await new Promise<AdvanceResponse>((resolve) =>
        client.emit('queue:add', { type: 'topic', pending: true }, (answer) => {
          heard.push(`accepted ${answer.entryId}`);
          resolve(answer);
        }),
      );
      await added;
      const [id] = ctx.meetingManager.get(meeting.id)!.queue.orderedIds;
      expect(response).toEqual({ ok: true, entryId: id });
      expect(heard).toEqual([`accepted ${id}`, `added ${id}`]);
    });

    it('strips an EOM marker from the topic and flags the entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      // The schema escapes the unrecognised tag to `\<eom>` before the
      // manager sees it, so this covers the sanitised form.
      client.emit('queue:add', { type: 'topic', topic: '+1 <eom>' });
      const state = await statePromise;

      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(entry.topic).toBe('+1');
      expect(entry.eom).toBe(true);
    });

    it('inserts entries in priority order', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);

      const client = await joinMeeting(meeting.id);

      // Add a topic first, then a question
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'Low priority' });
      await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'question', topic: 'High priority' });
      const state = await statePromise;

      expect(state.queue.entries[state.queue.orderedIds[0]].type).toBe('question');
      expect(state.queue.entries[state.queue.orderedIds[1]].type).toBe('topic');
    });
  });

  describe('queue:add reply precondition', () => {
    /**
     * Drive the meeting to a state where `current.topic` is set: advance
     * into an agenda item, queue a topic-type entry, then advance to it.
     * Returns the client and the current state (with `current.topic` populated).
     */
    async function setupWithCurrentTopic() {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting — intro speaker is current, no current.topic yet
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Add a topic-type entry and advance to it — this sets current.topic
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'Real topic' });
      let state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      return { client, meetingId: meeting.id, state };
    }

    it('rejects a reply whose precondition no longer matches the current topic', async () => {
      const { client, meetingId } = await setupWithCurrentTopic();

      // Pretend the client captured a stale speakerId (topic moved on before
      // the reply was processed) — the server should say so, and nothing
      // should be added to the queue. The page has already been sent what
      // changed the topic, so it isn't sent the meeting again.
      const received: string[] = [];
      client.onAny((event: string) => received.push(event));
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'reply', topic: 'Stale reply', currentTopicSpeakerId: 'some-other-id' });

      expect(await errorPromise).toMatch(/topic just changed/);
      expect(ctx.meetingManager.get(meetingId)!.queue.orderedIds).toHaveLength(0);
      expect(received).not.toContain('state');
    });

    it('rejects a reply that omits the precondition entirely', async () => {
      const { client, meetingId } = await setupWithCurrentTopic();

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'reply', topic: 'Stale client reply' });

      expect(await errorPromise).toMatch(/topic just changed/);
      expect(ctx.meetingManager.get(meetingId)!.queue.orderedIds).toHaveLength(0);
    });

    it('accepts a reply whose precondition matches the current topic', async () => {
      const { client, meetingId, state } = await setupWithCurrentTopic();

      const speakerId = state.current.topic!.speakerId;
      const statePromise = waitForChange(client, ctx.meetingManager, meetingId);
      const ackPromise = new Promise<{ ok: boolean; error?: string }>((resolve) => {
        client.emit('queue:add', { type: 'reply', topic: 'Fresh reply', currentTopicSpeakerId: speakerId }, resolve);
      });
      const newState = await statePromise;
      const ack = await ackPromise;

      expect(ack.ok).toBe(true);
      expect(newState.queue.orderedIds).toHaveLength(1);
      const entry = newState.queue.entries[newState.queue.orderedIds[0]];
      expect(entry.type).toBe('reply');
      expect(entry.topic).toBe('Fresh reply');
      expect(ctx.meetingManager.get(meetingId)!.queue.orderedIds).toHaveLength(1);
    });

    it('rejects a reply when there is no current topic at all', async () => {
      // Don't drive to a current.topic state — start the meeting (so the
      // no-agenda-item gate doesn't reject first, which would test the wrong
      // rule) but leave current.topic null. A client that sends
      // `currentTopicSpeakerId: null` in this state must not be allowed to add
      // a reply (null matches null, so the equality check alone would pass).
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'reply', topic: 'No topic reply', currentTopicSpeakerId: null });

      expect(await errorPromise).toMatch(/can’t reply until a topic starts/);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });

    it('restores a reply without the precondition (Restore queue is a deliberate chair action)', async () => {
      const { client, meetingId } = await setupWithCurrentTopic();

      const ack = await restoreQueue(client, [{ type: 'reply', topic: 'Restored reply', asUsername: 'someone' }]);

      expect(ack).toEqual({ ok: true });
      const queue = ctx.meetingManager.get(meetingId)!.queue;
      expect(queue.orderedIds).toHaveLength(1);
      const entry = queue.entries[queue.orderedIds[0]];
      expect(entry.type).toBe('reply');
      expect(entry.topic).toBe('Restored reply');
    });
  });

  /**
   * Emit a `queue:restore` and resolve with its ack. An accepted restore's
   * broadcast, which follows the ack, has arrived by then too, so that it
   * can't be taken for the change a test goes on to wait for.
   */
  async function restoreQueue(
    client: TypedClientSocket,
    entries: { type: QueueEntryType; topic: string; asUsername?: string }[],
  ): Promise<AdvanceResponse> {
    const broadcast = new Promise<void>((resolve) => client.once('state', () => resolve()));
    const ack = await new Promise<AdvanceResponse>((resolve) => client.emit('queue:restore', { entries }, resolve));
    if (ack.ok) await broadcast;
    return ack;
  }

  describe('queue:restore', () => {
    const CHAIR = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    /** The queue as `[topic, author handle]` pairs, in order. */
    function queueSummary(meetingId: string) {
      const meeting = ctx.meetingManager.get(meetingId)!;
      return meeting.queue.orderedIds.map((id) => {
        const entry = meeting.queue.entries[id];
        return [entry.topic, meeting.users[entry.userId].handle];
      });
    }

    it('adds every entry on behalf of its author, in order, and acks', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);

      const ack = await restoreQueue(client, [
        { type: 'topic', topic: 'First', asUsername: 'alice' },
        { type: 'topic', topic: 'Second', asUsername: 'bob' },
        { type: 'topic', topic: 'Mine' },
      ]);

      expect(ack).toEqual({ ok: true });
      expect(queueSummary(meeting.id)).toEqual([
        ['First', 'alice'],
        ['Second', 'bob'],
        // An entry with no author is the restoring chair's own.
        ['Mine', 'testuser'],
      ]);
      expect(Object.values(ctx.meetingManager.get(meeting.id)!.queue.entries).filter((e) => 'pending' in e)).toEqual(
        [],
      );
    });

    it('flags restored entries whose topics end in an EOM marker', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);

      await restoreQueue(client, [
        { type: 'topic', topic: 'Support (EOM)', asUsername: 'alice' },
        { type: 'topic', topic: 'Needs discussion', asUsername: 'bob' },
      ]);

      const restored = ctx.meetingManager.get(meeting.id)!.queue;
      const [eomEntry, plainEntry] = restored.orderedIds.map((id) => restored.entries[id]);
      expect(eomEntry).toMatchObject({ topic: 'Support', eom: true });
      expect(plainEntry.topic).toBe('Needs discussion');
      expect(plainEntry).not.toHaveProperty('eom');
    });

    it('broadcasts the restored queue as one full-state update rather than a delta per entry', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);
      const observer = await joinMeeting(meeting.id);
      const received: string[] = [];
      observer.onAny((event: string) => received.push(event));

      await restoreQueue(client, [
        { type: 'topic', topic: 'One', asUsername: 'alice' },
        { type: 'topic', topic: 'Two', asUsername: 'bob' },
      ]);
      await new Promise((r) => setTimeout(r, 50));

      expect(received.filter((e) => e === 'state')).toHaveLength(1);
      expect(received).not.toContain('queue:added');
    });

    it('counts a restore as activity', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);
      meeting.operational.lastActivityTime = '2026-01-01T00:00:00.000Z';

      const before = Date.now();
      await restoreQueue(client, [{ type: 'topic', topic: 'Restored', asUsername: 'alice' }]);

      expect(Date.parse(meeting.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);
    });

    it('resolves known users from the meeting', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [
        githubUser({ id: 3, login: 'knownuser', name: 'Known User', organisation: 'ACME' }),
      ]);
      const client = await joinMeeting(meeting.id);

      await restoreQueue(client, [{ type: 'topic', topic: 'Test', asUsername: 'knownuser' }]);

      // The full profile, not a placeholder.
      const state = ctx.meetingManager.get(meeting.id)!;
      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(state.users[entry.userId].name).toBe('Known User');
      expect(state.users[entry.userId].organisation).toBe('ACME');
    });

    it('resolves a provider-qualified key (handle-less user)', async () => {
      // Regression: Copy serialises a handle-less author (Google/Microsoft/
      // ORCID) as their `provider:accountId` key, since they have no handle.
      // Restore must resolve that key back to the real account, not degrade to
      // a machine-key placeholder via the handle path.
      const meeting = createRunningMeeting([CHAIR]);
      const googleAuthor = googleUser({ sub: '110169484476', name: 'Ada Lovelace', email: 'ada@example.com' });
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [googleAuthor]);
      const client = await joinMeeting(meeting.id);

      await restoreQueue(client, [{ type: 'topic', topic: 'Restored', asUsername: 'google:110169484476' }]);

      const state = ctx.meetingManager.get(meeting.id)!;
      const entry = state.queue.entries[state.queue.orderedIds[0]];
      // Resolved to the real Google identity (keyed by sub), not a placeholder.
      expect(entry.userId).toBe('google:110169484476');
      expect(state.users[entry.userId].provider).toBe('google');
      expect(state.users[entry.userId].name).toBe('Ada Lovelace');
    });

    it('creates a placeholder user for an unknown author', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);

      await restoreQueue(client, [{ type: 'topic', topic: 'Test', asUsername: 'unknownperson' }]);

      const state = ctx.meetingManager.get(meeting.id)!;
      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(state.users[entry.userId].handle).toBe('unknownperson');
      expect(state.users[entry.userId].name).toBe('unknownperson');
    });

    it('rejects a restore from a non-chair', async () => {
      const meeting = createRunningMeeting([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      ctx.meetingManager.setQueueClosed(meeting.id, false);
      const client = await joinMeeting(meeting.id);

      const ack = await restoreQueue(client, [{ type: 'topic', topic: 'Hacked', asUsername: 'victim' }]);

      expect(ack.ok).toBe(false);
      expect(ack.error).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });

    it('rejects a restore that would overfill the queue, adding none of it', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      for (let i = 0; i < MAX_QUEUE_ENTRIES - 1; i++) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', `Existing ${i}`, CHAIR);
      }
      const client = await joinMeeting(meeting.id);

      const ack = await restoreQueue(client, [
        { type: 'topic', topic: 'Fits', asUsername: 'alice' },
        { type: 'topic', topic: 'Does not fit', asUsername: 'bob' },
      ]);

      expect(ack).toEqual({ ok: false, error: `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.` });
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(MAX_QUEUE_ENTRIES - 1);
    });

    it('rejects an empty or invalid restore with the validation message', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);

      const ack = await restoreQueue(client, []);

      expect(ack).toEqual({ ok: false, error: 'There’s nothing to restore.' });
    });
  });

  describe('agenda:setSavedQueue', () => {
    const CHAIR = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    /** Send a saved queue for the item with `id`, and resolve with the answer. */
    const saveQueue = (
      client: TypedClientSocket,
      id: string,
      entries: { type: QueueEntryType; topic: string; asUsername?: string }[],
    ) => new Promise<AdvanceResponse>((resolve) => client.emit('agenda:setSavedQueue', { id, entries }, resolve));

    it('saves each entry for its author, as Restore queue would add it', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'Next', [])!;
      const googleAuthor = googleUser({ sub: '110169484476', name: 'Ada Lovelace', email: 'ada@example.com' });
      ctx.meetingManager.addAgendaItem(meeting.id, 'Another', [googleAuthor]);
      const client = await joinMeeting(meeting.id);

      const ack = await saveQueue(client, item.id, [
        { type: 'topic', topic: 'Support (EOM)', asUsername: 'alice' },
        { type: 'topic', topic: 'Mine' },
        { type: 'reply', topic: 'By key', asUsername: 'google:110169484476' },
      ]);

      expect(ack).toEqual({ ok: true });
      const { users } = ctx.meetingManager.get(meeting.id)!;
      expect(item.savedQueue!.map(({ topic, userId }) => [topic, users[userId].name])).toEqual([
        ['By key', 'Ada Lovelace'],
        ['Support', 'alice'],
        ['Mine', 'Test User'],
      ]);
      expect(item.savedQueue![1].eom).toBe(true);
    });

    it('refuses the current item, and one that has been deleted', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const client = await joinMeeting(meeting.id);
      const entries = [{ type: 'topic', topic: 'Too late' }] as const;

      const current = await saveQueue(client, meeting.current.agendaItemId!, [...entries]);
      expect(current).toEqual({ ok: false, error: expect.stringContaining('item just started') });
      const gone = await saveQueue(client, 'gone', [...entries]);
      expect(gone).toEqual({ ok: false, error: expect.stringContaining('just deleted the item') });
    });

    it('can be emptied even when the meeting is full, to make room', async () => {
      const meeting = createRunningMeeting([CHAIR]);
      const item = ctx.meetingManager.addAgendaItem(meeting.id, 'Next', [])!;
      ctx.meetingManager.setSavedQueue(meeting.id, item.id, [{ type: 'topic', topic: 'Later', user: CHAIR }]);
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);

      expect(await saveQueue(client, item.id, [])).toEqual({ ok: true });
      expect(item).not.toHaveProperty('savedQueue');
    });
  });

  describe('queue:add pending', () => {
    it('stamps pending=true and the default-for-type topic when topic is omitted', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', pending: true });
      const state = await statePromise;

      expect(state.queue.orderedIds).toHaveLength(1);
      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(entry.pending).toBe(true);
      expect(entry.topic).toBe('New Topic');
    });

    it('uses the default-for-type topic appropriate to each type', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'question', pending: true });
      const state = await statePromise;

      const entry = state.queue.entries[state.queue.orderedIds[0]];
      expect(entry.type).toBe('question');
      expect(entry.topic).toBe('Clarifying Question');
      expect(entry.pending).toBe(true);
    });

    it('rejects a non-pending add that omits the topic', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'topic' });
      const error = await errorPromise;

      expect(error).toMatch(/without a topic/);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });
  });

  describe('queue:edit clears pending', () => {
    it('clears the pending flag when the author edits a pending entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const client = await joinMeeting(meeting.id);

      // Add a pending entry, then edit it with the author's topic.
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', pending: true });
      let state = await statePromise;
      const entryId = state.queue.orderedIds[0];
      expect(state.queue.entries[entryId].pending).toBe(true);

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:edit', { id: entryId, topic: 'My actual topic' });
      state = await statePromise;

      const entry = state.queue.entries[entryId];
      expect(entry.topic).toBe('My actual topic');
      expect(entry.pending).toBeUndefined();
    });
  });

  describe('queue:abandon', () => {
    const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });

    /** A running meeting, with an entry that the test user, in `client`, has yet to write the topic of. */
    async function composing() {
      const meeting = createRunningMeeting([chair]);
      const client = await joinMeeting(meeting.id);
      const added = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'question', pending: true });
      const id = (await added).queue.orderedIds[0];
      expect(meeting.queue.entries[id].pending).toBe(true);
      return { meeting, client, id };
    }

    it('removes an entry that its author gives up on', async () => {
      const { meeting, client, id } = await composing();
      const removed = waitForEvent<{ id: string }>(client, 'queue:removed');
      client.emit('queue:abandon', { id });
      expect(await removed).toMatchObject({ id });
      expect(meeting.queue.orderedIds).toEqual([]);
    });

    it('keeps an entry whose topic the server took first', async () => {
      const { meeting, client, id } = await composing();
      // The author cancels before the answer to the save has reached them.
      client.emit('queue:edit', { id, topic: 'Saved just in time' });
      client.emit('queue:abandon', { id });
      // Anything the server sent about the entry comes before the answer to this.
      await new Promise<void>((resolve) => client.emit('queue:edit', { id: 'no such entry' }, () => resolve()));
      expect(meeting.queue.entries[id]).toMatchObject({ topic: 'Saved just in time' });
      expect(meeting.queue.entries[id]).not.toHaveProperty('pending');
    });

    it('leaves the author the floor if the entry was called first, with the default topic', async () => {
      const { meeting, client, id } = await composing();
      ctx.meetingManager.nextSpeaker(meeting.id, userKey(chair));
      const errors = vi.fn();
      client.on('error', errors);
      const edited = waitForEvent(client, 'speaker:edited');
      client.emit('queue:abandon', { id });
      await edited;
      expect(meeting.current.speaker).toMatchObject({ id, topic: 'Clarifying Question' });
      expect(meeting.current.speaker).not.toHaveProperty('pending');
      expect(errors).not.toHaveBeenCalled();
    });

    it('does nothing for anybody but the author, chairs included', async () => {
      const { meeting, client, id } = await composing();
      const chairClient = await joinMeeting(meeting.id, chair);
      const refused = waitForEvent<string>(chairClient, 'error');
      chairClient.emit('queue:abandon', { id });
      expect(await refused).toBe('You can only cancel your own queue entries.');
      expect(meeting.queue.entries[id].pending).toBe(true);
      expect(client.connected).toBe(true);
    });
  });

  describe('queue:remove', () => {
    it("lets a chair remove another user's entry", async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const other = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Not theirs', other)!;
      const client = await joinMeeting(meeting.id);

      const changed = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:remove', { id: entry.id });
      expect((await changed).queue.orderedIds).toEqual([]);
    });

    it("rejects removal of another user's entry by non-chair", async () => {
      // Meeting where chair is someone else
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      // Add an entry by a different user
      const entry = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'Not yours',
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:remove', { id: entry.id });
      const error = await errorPromise;

      expect(error).toMatch(/your own/i);
    });
  });

  describe('queue:reorder', () => {
    it('reorders queue entries and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', owner);
      const c = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', owner)!;

      const client = await joinMeeting(meeting.id);

      // Move C to the beginning
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: c.id, afterId: null, type: 'topic' });
      const state = await statePromise;

      expect(state.queue.orderedIds.map((id) => state.queue.entries[id].topic)).toEqual(['C', 'A', 'B']);
    });

    it('gives the entry the type it was dropped as, either side of a group header', async () => {
      // [R, T1, T2]: T2 dropped just after R ends the Replies if it was
      // dropped above the New Topics header, or starts the New Topics if
      // below it. The order is the same either way.
      for (const type of ['reply', 'topic'] as const) {
        const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
        const meeting = createRunningMeeting([owner]);
        const r = ctx.meetingManager.addQueueEntry(meeting.id, 'reply', 'R', owner)!;
        const t1 = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T1', owner)!;
        const t2 = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T2', owner)!;

        const client = await joinMeeting(meeting.id);
        const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
        client.emit('queue:reorder', { id: t2.id, afterId: r.id, type });
        const state = await statePromise;

        expect(state.queue.orderedIds).toEqual([r.id, t2.id, t1.id]);
        expect(state.queue.entries[t2.id].type).toBe(type);
        client.disconnect();
      }
    });

    it('refuses a move after an entry that has left the queue, and sends the queue back as it is', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner)!;
      const b = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', owner)!;
      const client = await joinMeeting(meeting.id);

      const refused = waitForEvent<string>(client, 'error');
      const sentBack = waitForEvent<MeetingState>(client, 'state');
      client.emit('queue:reorder', { id: b.id, afterId: 'gone', type: 'topic' });
      expect(await refused).toMatch(/queue just changed/);
      expect((await sentBack).queue.orderedIds).toEqual([a.id, b.id]);
    });

    it("rejects a type that doesn't fit where the entry lands", async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const q = ctx.meetingManager.addQueueEntry(meeting.id, 'question', 'Q', owner)!;
      const t = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T', owner)!;

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      // A New Topic above a Clarifying Question breaks priority order.
      client.emit('queue:reorder', { id: t.id, afterId: null, type: 'topic' });

      expect(await errorPromise).toMatch(/queue just changed/);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toEqual([q.id, t.id]);
    });

    it("lets a participant raise their entry's type to that of their own entry it moves above", async () => {
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([chair]);
      const r = ctx.meetingManager.addQueueEntry(meeting.id, 'reply', 'R', owner)!;
      const t = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T', owner)!;

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: t.id, afterId: null, type: 'reply' });
      const state = await statePromise;

      expect(state.queue.orderedIds).toEqual([t.id, r.id]);
      expect(state.queue.entries[t.id].type).toBe('reply');
    });

    it("refuses a participant's raise that passes no entry of theirs, as above a group header", async () => {
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([chair]);
      const r = ctx.meetingManager.addQueueEntry(meeting.id, 'reply', 'R', chair)!;
      const t = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T', owner)!;

      const client = await joinMeeting(meeting.id);
      const errorPromise = waitForEvent<string>(client, 'error');
      // Just above the New Topics header: a Reply, without passing anyone.
      client.emit('queue:reorder', { id: t.id, afterId: r.id, type: 'reply' });

      expect(await errorPromise).toMatch(/type/i);
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[t.id].type).toBe('topic');
    });

    it('rejects non-owner non-chair from reordering', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      // Entry owned by the chair, not the mock test user
      const entry = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'A',
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', { id: entry.id, afterId: null, type: 'topic' });
      const error = await errorPromise;

      expect(error).toMatch(/your own/i);
    });

    it('allows owner to move their entry down but not up', async () => {
      // Meeting where testuser is NOT a chair
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner)!;
      const b = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'B',
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      // Moving own entry (A) after B (down) should succeed
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: a.id, afterId: b.id, type: 'topic' });
      const state = await statePromise;
      expect(state.queue.orderedIds[0]).toBe(b.id);
      expect(state.queue.orderedIds[1]).toBe(a.id);
    });

    it('rejects owner moving up over a non-owner directly above', async () => {
      // Meeting where testuser is NOT a chair
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      // [A:chair, B:testuser] — B's only neighbour above is the chair's
      // entry, so testuser cannot move B up at all.
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', chair);
      const b = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', owner)!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', { id: b.id, afterId: null, type: 'topic' });
      const error = await errorPromise;

      expect(error).toMatch(/above your own/i);
    });

    it('allows chair to move an entry up across another owner', async () => {
      // testuser is the chair (default session, sole creator) and may move
      // any entry across any other entry. Set up [A:other, B:other, C:other]
      // and move C to the position right after A.
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const other = githubUser({ id: 4, login: 'someone-else', name: 'Other', organisation: '' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', other)!;
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', other);
      const c = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', other)!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: c.id, afterId: a.id, type: 'topic' });
      const state = await statePromise;

      expect(state.queue.orderedIds.map((id) => state.queue.entries[id].topic)).toEqual(['A', 'C', 'B']);
    });

    it('allows owner to move their entry up within their own block', async () => {
      // [A:chair, B:testuser, C:testuser] — testuser may move C above B
      // (their own contiguous block) but no further.
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', chair)!;
      const b = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', owner)!;
      const c = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', owner)!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: c.id, afterId: a.id, type: 'topic' });
      const state = await statePromise;

      expect(state.queue.orderedIds).toEqual([a.id, c.id, b.id]);
    });

    it('allows owner to move their entry to the top when all above are theirs', async () => {
      // [A:testuser, B:testuser, C:testuser] in a meeting chaired by
      // someone else — testuser may freely reorder among their block, all
      // the way to the top.
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner)!;
      const b = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', owner)!;
      const c = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', owner)!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:reorder', { id: c.id, afterId: null, type: 'topic' });
      const state = await statePromise;

      expect(state.queue.orderedIds).toEqual([c.id, a.id, b.id]);
    });

    it('rejects owner upward move that crosses a non-owner entry', async () => {
      // [A:testuser, B:chair, C:testuser] — testuser tries to move C past
      // B (the chair's entry) to the top. The slice being jumped over
      // contains B, so the move is rejected.
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', chair);
      const c = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', owner)!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', { id: c.id, afterId: null, type: 'topic' });
      const error = await errorPromise;

      expect(error).toMatch(/above your own/i);
    });

    it('rejects owner upward move that lands above a non-owner', async () => {
      // [A:testuser, B:chair, C:testuser, D:testuser] — testuser tries to
      // move D to the position after A (target index 1). The slice being
      // jumped over is [B, C], which contains B (non-owner), so the move
      // is rejected even though D is moving past one of its own entries.
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner)!;
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'B', chair);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'C', owner);
      const d = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'D', owner)!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', { id: d.id, afterId: a.id, type: 'topic' });
      const error = await errorPromise;

      expect(error).toMatch(/above your own/i);
    });

    it('rejects reorder for unknown entry id', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', TEST_USER);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', {
        id: '00000000-0000-0000-0000-000000000000',
        afterId: null,
        type: 'topic',
      });
      const error = await errorPromise;

      expect(error).toMatch(/queue just changed/);
    });

    it('rejects reorder with unknown afterId', async () => {
      // Use an owner-non-chair to also cover the path where the owner
      // validation falls through to reorderQueueEntry's failure path with
      // an unknown afterId (not no-op, not upward).
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const a = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A', owner)!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:reorder', {
        id: a.id,
        afterId: '00000000-0000-0000-0000-000000000000',
        type: 'topic',
      });
      const error = await errorPromise;

      expect(error).toMatch(/queue just changed/);
    });
  });

  describe('queue:edit', () => {
    describe('with an ID that names something every object inherits', () => {
      // Undo the damage if the test fails, as it would reach every other test.
      afterEach(() => {
        const shared = Object.prototype as Record<string, unknown>;
        delete shared.topic;
        delete shared.eom;
      });

      it('is refused, and leaves entries in other meetings alone', async () => {
        const meeting = createRunningMeeting([TEST_USER]);
        const client = await joinMeeting(meeting.id);

        const refused = waitForEvent<string>(client, 'error');
        client.emit('queue:edit', { id: '__proto__', topic: 'Planted (EOM)' });
        expect(await refused).toBe('Couldn’t save this, as the entry is no longer in the queue.');

        const other = createRunningMeeting([TEST_USER]);
        const entry = ctx.meetingManager.addQueueEntry(other.id, 'topic', 'Unrelated', TEST_USER)!;
        expect(entry.eom).toBeUndefined();
      });
    });

    it('edits a queue entry topic and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Old topic', owner)!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:edit', { id: entry.id, topic: 'New Topic' });
      const state = await statePromise;

      expect(state.queue.entries[state.queue.orderedIds[0]].topic).toBe('New Topic');
    });

    it('rejects edit from non-owner non-chair', async () => {
      // Meeting where chair is someone else (ghid: 99)
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      // Queue entry created by the chair, not the mock test user
      const entry = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'Not yours',
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:edit', { id: entry.id, topic: 'Hacked' });
      const error = await errorPromise;

      expect(error).toMatch(/your own/i);
      // Entry should be unchanged
      const state = ctx.meetingManager.get(meeting.id)!;
      expect(state.queue.entries[state.queue.orderedIds[0]].topic).toBe('Not yours');
    });

    it('rejects type change from non-chair owner', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'My topic', owner)!;

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:edit', { id: entry.id, type: 'question' });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
      // Type should be unchanged
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id].type).toBe('topic');
    });

    it('allows chair to change entry type', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const entry = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'Test',
        githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:edit', { id: entry.id, type: 'question' });
      const state = await statePromise;

      expect(state.queue.entries[state.queue.orderedIds[0]].type).toBe('question');
    });

    it('moves an entry whose new type needs it, broadcasting one queue:reordered', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      const q = ctx.meetingManager.addQueueEntry(meeting.id, 'question', 'Q', owner)!;
      const t1 = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T1', owner)!;
      const t2 = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T2', owner)!;

      const client = await joinMeeting(meeting.id);
      // Each delta the edit broadcasts, in order.
      const events: string[] = [];
      client.onAny((event: string) => {
        if (event.startsWith('queue:')) events.push(event);
      });
      const reordered = waitForEvent<QueueReorderedDelta>(client, 'queue:reordered');
      client.emit('queue:edit', { id: t2.id, type: 'question' });
      const delta = await reordered;

      // Promoted, it joins the end of the Clarifying Questions.
      expect(delta.orderedIds).toEqual([q.id, t2.id, t1.id]);
      expect(delta.updatedEntries?.[t2.id]?.type).toBe('question');
      expect(events).toEqual(['queue:reordered']);
    });

    it('refuses an edit of neither the topic nor the type, as its author may still be writing the entry', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Default', TEST_USER, true)!;
      const client = await joinMeeting(meeting.id);
      const answer = await new Promise((resolve) => client.emit('queue:edit', { id: entry.id }, resolve));
      expect(answer).toMatchObject({ ok: false });
      expect(entry.pending).toBe(true);
    });

    it('broadcasts queue:edited for a type change that fits where the entry is', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'reply', 'R', owner);
      const t = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T', owner)!;

      const client = await joinMeeting(meeting.id);
      const edited = waitForEvent<QueueEditedDelta>(client, 'queue:edited');
      client.emit('queue:edit', { id: t.id, type: 'reply' });

      expect((await edited).entry.type).toBe('reply');
    });

    it('allows chair to edit any entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      // Entry created by someone else
      const entry = ctx.meetingManager.addQueueEntry(
        meeting.id,
        'topic',
        'Other topic',
        githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' }),
      )!;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:edit', { id: entry.id, topic: 'Chair edited' });
      const state = await statePromise;

      expect(state.queue.entries[state.queue.orderedIds[0]].topic).toBe('Chair edited');
    });
  });

  // Once called, an entry is the current speaker's turn, under the same ID,
  // and whoever has its topic open in an editor can still save it.
  describe('queue:edit on an entry that has been called', () => {
    const author = githubUser({ id: 2, login: 'author', name: 'Author', organisation: '' });
    const TYPES: QueueEntryType[] = ['question', 'reply', 'topic'];
    const DEFAULT_TOPICS = {
      question: 'Clarifying Question',
      reply: 'Reply',
      topic: 'New Topic',
    };

    /** A meeting chaired by the test user, and the pages that the chair and the author have open. */
    async function openMeeting() {
      const meeting = createRunningMeeting([TEST_USER]);
      const chair = await joinWithSurrogate(meeting.id);
      const writer = await joinWithSurrogate(meeting.id, author);
      return { meeting, chair: chair.socket, writer: writer.socket, seen: chair.surrogate };
    }

    /** Send a message as the app does, and resolve with the server's answer. */
    function send<E extends 'queue:add' | 'queue:edit' | 'queue:next' | 'queue:undoNext'>(
      client: TypedClientSocket,
      event: E,
      payload: Parameters<ClientToServerEvents[E]>[0],
    ): Promise<AdvanceResponse> {
      return new Promise((resolve) =>
        (client.emit as (...args: unknown[]) => void)(event, payload, (response: AdvanceResponse) => resolve(response)),
      );
    }

    const currentOf = (meetingId: string) => ctx.meetingManager.get(meetingId)!.current;
    const turnOf = (meetingId: string) => ({ currentSpeakerEntryId: currentOf(meetingId).speaker?.id ?? null });

    /**
     * The author's page adds an entry, as an entry button does, with its topic
     * still to be written. Returns its ID.
     */
    async function compose(meetingId: string, writer: TypedClientSocket, type: QueueEntryType) {
      const currentTopicSpeakerId = currentOf(meetingId).topic?.speakerId ?? null;
      const answer = await send(writer, 'queue:add', { type, pending: true, currentTopicSpeakerId });
      expect(answer).toEqual({ ok: true, entryId: expect.any(String) });
      return answer.entryId!;
    }

    /** Put a topic by the test user on the floor, for a reply to answer. */
    async function raiseTopic(meetingId: string, chair: TypedClientSocket) {
      ctx.meetingManager.addQueueEntry(meetingId, 'topic', 'Topic under discussion', TEST_USER);
      await send(chair, 'queue:next', turnOf(meetingId));
    }

    /** Every turn the discussion has had, logged or not, by its topic. */
    const turnTopics = (meetingId: string) =>
      [
        ...ctx.meetingManager.getLog(meetingId).flatMap((e) => (e.type === 'topic-discussed' ? e.speakers : [])),
        ...currentOf(meetingId).topicSpeakers,
      ].map((turn) => turn.topic);

    for (const type of TYPES) {
      it(`keeps a new ${type} unwritten when it is called, until its author saves it`, async () => {
        const { meeting, chair, writer, seen } = await openMeeting();
        await raiseTopic(meeting.id, chair);
        const id = await compose(meeting.id, writer, type);
        await send(chair, 'queue:next', turnOf(meeting.id));
        await seen.waitForVersion(meeting.operational.version);
        expect(seen.state!.current.speaker).toMatchObject({ id, pending: true });

        expect(await send(writer, 'queue:edit', { id, topic: 'Finished on the floor' })).toEqual({ ok: true });
        await seen.waitForVersion(meeting.operational.version);

        const { speaker, topic, topicSpeakers } = seen.state!.current;
        expect(speaker).toMatchObject({ id, type, topic: 'Finished on the floor' });
        expect(speaker).not.toHaveProperty('pending');
        // Only a New Topic changes what is under discussion.
        expect(topic?.topic).toBe(type === 'topic' ? 'Finished on the floor' : 'Topic under discussion');
        expect(topicSpeakers.at(-1)!.topic).toBe('Finished on the floor');

        // What the turn ends up as is what the log records.
        await send(chair, 'queue:next', turnOf(meeting.id));
        ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
        expect(turnTopics(meeting.id)).not.toContain(DEFAULT_TOPICS[type]);
        expect(turnTopics(meeting.id)).toContain('Finished on the floor');
      });

      it(`falls back to the default topic when the author of a new ${type} gives up on it`, async () => {
        const { meeting, chair, writer, seen } = await openMeeting();
        await raiseTopic(meeting.id, chair);
        const id = await compose(meeting.id, writer, type);
        await send(chair, 'queue:next', turnOf(meeting.id));

        const given = waitForEvent(writer, 'speaker:edited');
        writer.emit('queue:abandon', { id });
        await given;
        await seen.waitForVersion(meeting.operational.version);
        expect(seen.state!.current.speaker).toMatchObject({ id, topic: DEFAULT_TOPICS[type] });
        expect(seen.state!.current.speaker).not.toHaveProperty('pending');
      });
    }

    it('never marks an entry that was saved before as unwritten', async () => {
      const { meeting, chair, writer, seen } = await openMeeting();
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Saved in the queue', author)!;
      /** What everyone sees, which says nothing of whether it is being edited. */
      const shown = async () => {
        await seen.waitForVersion(meeting.operational.version);
        return seen.state!.current.speaker ?? seen.state!.queue.entries[entry.id];
      };

      await send(chair, 'queue:next', turnOf(meeting.id));
      expect(await shown()).toMatchObject({ topic: 'Saved in the queue' });
      expect(await shown()).not.toHaveProperty('pending');

      await send(writer, 'queue:edit', { id: entry.id, topic: 'Reworded on the floor' });
      expect(await shown()).toMatchObject({ topic: 'Reworded on the floor' });
      expect(await shown()).not.toHaveProperty('pending');

      await send(chair, 'queue:undoNext', turnOf(meeting.id));
      expect(seen.state!.current.speaker).toBeUndefined();
      expect(await shown()).toMatchObject({ id: entry.id, topic: 'Reworded on the floor' });
      expect(await shown()).not.toHaveProperty('pending');
    });

    it('recognises an EOM marker, on every copy of the topic', async () => {
      const { meeting, chair, writer } = await openMeeting();
      const id = await compose(meeting.id, writer, 'topic');
      await send(chair, 'queue:next', turnOf(meeting.id));
      await send(writer, 'queue:edit', { id, topic: 'I support this (EOM)' });

      const { speaker, topic, topicSpeakers } = currentOf(meeting.id);
      for (const copy of [speaker, topic, topicSpeakers.at(-1)]) {
        expect(copy).toMatchObject({ topic: 'I support this', eom: true });
      }

      await send(writer, 'queue:edit', { id, topic: 'I support this' });
      const after = currentOf(meeting.id);
      for (const copy of [after.speaker, after.topic, after.topicSpeakers.at(-1)]) {
        expect(copy).toMatchObject({ topic: 'I support this' });
        expect(copy).not.toHaveProperty('eom');
      }
    });

    it('keeps +1s while the text is the same, and drops them once it isn’t', async () => {
      const { meeting, chair, writer } = await openMeeting();
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', author)!;
      ctx.meetingManager.setQueueEntrySupport(meeting.id, entry.id, TEST_USER, true);
      await send(chair, 'queue:next', turnOf(meeting.id));
      const copies = () => {
        const { speaker, topic, topicSpeakers } = currentOf(meeting.id);
        return [speaker, topic, topicSpeakers.at(-1)];
      };

      await send(writer, 'queue:edit', { id: entry.id, topic: 'Support (EOM)' });
      for (const copy of copies()) expect(copy).toMatchObject({ supporters: [CHAIR] });

      await send(writer, 'queue:edit', { id: entry.id, topic: 'Strong support (EOM)' });
      for (const copy of copies()) expect(copy).not.toHaveProperty('supporters');
    });

    it('lets a chair edit anyone’s, and nobody else', async () => {
      const { meeting, chair, writer } = await openMeeting();
      const bystander = await joinMeeting(meeting.id, githubUser({ id: 3, login: 'bystander' }));
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'As queued', author)!;
      await send(chair, 'queue:next', turnOf(meeting.id));

      expect(await send(bystander, 'queue:edit', { id: entry.id, topic: 'Hacked' })).toEqual({
        ok: false,
        error: 'You can only edit your own queue entries.',
      });
      expect(currentOf(meeting.id).speaker!.topic).toBe('As queued');

      expect(await send(chair, 'queue:edit', { id: entry.id, topic: 'Typo fixed' })).toEqual({ ok: true });
      expect(currentOf(meeting.id).speaker!.topic).toBe('Typo fixed');
      expect(await send(writer, 'queue:edit', { id: entry.id, topic: 'And again' })).toEqual({ ok: true });
      expect(currentOf(meeting.id).speaker!.topic).toBe('And again');
    });

    describe('is refused, changing nothing,', () => {
      /** Assert that an edit is refused as one of an entry that isn't there. */
      async function expectNotFound(
        client: TypedClientSocket,
        meeting: MeetingState,
        payload: Parameters<ClientToServerEvents['queue:edit']>[0],
      ) {
        const before = structuredClone(meeting);
        expect(await send(client, 'queue:edit', payload)).toEqual({
          ok: false,
          error: 'Couldn’t save this, as the entry is no longer in the queue.',
        });
        expect(normalise(meeting)).toEqual(normalise(before));
      }

      it('for a change of type, even from a chair', async () => {
        const { meeting, chair } = await openMeeting();
        const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A topic', author)!;
        await send(chair, 'queue:next', turnOf(meeting.id));
        await expectNotFound(chair, meeting, { id: entry.id, topic: 'Reworded', type: 'question' });
      });

      it('once the turn has ended', async () => {
        const { meeting, chair, writer } = await openMeeting();
        const id = await compose(meeting.id, writer, 'topic');
        await send(chair, 'queue:next', turnOf(meeting.id));
        await send(chair, 'queue:next', turnOf(meeting.id));
        await expectNotFound(writer, meeting, { id, topic: 'Too late' });
      });

      it('for the turn a presenter is given, which was never an entry', async () => {
        const meeting = ctx.meetingManager.create([TEST_USER]);
        ctx.meetingManager.addAgendaItem(meeting.id, 'Presented item', [TEST_USER]);
        ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
        const chair = await joinMeeting(meeting.id);
        await expectNotFound(chair, meeting, { id: meeting.current.speaker!.id, topic: 'Retitled' });
      });
    });

    describe('while the author of an unfinished entry is disconnected', () => {
      /** Where the entry is when its author goes: in the queue, or on the floor, having been called. */
      const PLACES = ['queued', 'called'] as const;

      /** What `state` holds of the entry `id`, in either place. */
      const holderIn = (state: MeetingState | null, id: string) =>
        state!.queue.entries[id] ?? (state!.current.speaker?.id === id ? state!.current.speaker : undefined);

      /** A meeting whose author has begun a new entry, which is then `place`, and what can be done with it. */
      async function beginWriting(place: (typeof PLACES)[number]) {
        const opened = await openMeeting();
        const { meeting, chair, seen } = opened;
        const id = await compose(meeting.id, opened.writer, 'question');
        if (place === 'called') await send(chair, 'queue:next', turnOf(meeting.id));

        /** The entry as everyone else sees it, once they are up to date. */
        const seenEntry = async () => {
          await seen.waitForVersion(meeting.operational.version);
          return holderIn(seen.state, id);
        };
        /** Close one of the author's connections, and wait until the server has dealt with that. */
        const drop = async (client: TypedClientSocket) => {
          const before = getActiveConnectionCount(meeting.id);
          client.disconnect();
          await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(before - 1));
        };
        return { ...opened, id, seenEntry, drop };
      }

      it.each(PLACES)('keeps it, marked for everyone else until they are back, when %s', async (place) => {
        const { meeting, writer, id, seenEntry, drop } = await beginWriting(place);
        expect(await seenEntry()).not.toHaveProperty('disconnected');

        await drop(writer);
        expect(await seenEntry()).toMatchObject({ id, pending: true, disconnected: true });

        const { surrogate: back } = await joinWithSurrogate(meeting.id, author);
        expect(holderIn(back.state, id)).toMatchObject({ pending: true });
        expect(holderIn(back.state, id)).not.toHaveProperty('disconnected');
        expect(await seenEntry()).toMatchObject({ pending: true });
        expect(await seenEntry()).not.toHaveProperty('disconnected');
      });

      it.each(PLACES)('lets them finish it from a new connection, when %s', async (place) => {
        const { meeting, writer, id, seenEntry, drop } = await beginWriting(place);
        await drop(writer);
        const back = await joinMeeting(meeting.id, author);
        expect(await send(back, 'queue:edit', { id, topic: 'What I was writing' })).toEqual({ ok: true });
        expect(await seenEntry()).toMatchObject({ topic: 'What I was writing' });

        // Nothing is marked once it has been saved.
        await drop(back);
        const saved = await seenEntry();
        expect(saved).not.toHaveProperty('pending');
        expect(saved).not.toHaveProperty('disconnected');
      });

      // As when a laptop changes networks, which the server can take most of a
      // minute to notice, or when they have the meeting open on a phone too.
      it.each(PLACES)('isn’t marked while they have another connection, when %s', async (place) => {
        const { meeting, writer, seenEntry, drop } = await beginWriting(place);
        const other = await joinMeeting(meeting.id, author);
        await drop(writer);
        expect(await seenEntry()).toMatchObject({ pending: true });
        expect(await seenEntry()).not.toHaveProperty('disconnected');

        await drop(other);
        expect(await seenEntry()).toMatchObject({ pending: true, disconnected: true });
      });

      it('leaves their saved entries, and other people’s, unmarked', async () => {
        const { meeting, chair, writer, drop } = await beginWriting('queued');
        const saved = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Saved', author)!;
        const theirs = await compose(meeting.id, chair, 'topic');
        await drop(writer);
        expect(meeting.queue.entries[saved.id]).not.toHaveProperty('disconnected');
        expect(meeting.queue.entries[theirs]).not.toHaveProperty('disconnected');
      });

      it('stays marked when it is called, and when that is undone', async () => {
        const { meeting, chair, writer, id, seenEntry, drop } = await beginWriting('queued');
        await drop(writer);
        await send(chair, 'queue:next', turnOf(meeting.id));
        expect(meeting.current.speaker).toMatchObject({ id, pending: true, disconnected: true });
        expect(await seenEntry()).toMatchObject({ pending: true, disconnected: true });
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(meeting.queue.entries[id]).toMatchObject({ pending: true, disconnected: true });
      });

      // The entry that was called goes back to the queue, and a turn that was
      // cut short to the floor, each as its author's connection now stands.
      it.each([
        { what: 'the entry that was called', advances: 1 },
        { what: 'a turn that had ended', advances: 2 },
      ])('is marked as it should be when an undo brings back $what', async ({ advances }) => {
        const { meeting, chair, writer, id, seenEntry, drop } = await beginWriting('queued');
        for (let i = 0; i < advances; i++) await send(chair, 'queue:next', turnOf(meeting.id));
        await drop(writer);
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(await seenEntry()).toMatchObject({ id, pending: true, disconnected: true });

        // And the same once they have come back in the meantime.
        if (advances === 1) await send(chair, 'queue:next', turnOf(meeting.id));
        else ctx.meetingManager.nextSpeaker(meeting.id, CHAIR);
        await joinMeeting(meeting.id, author);
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(holderIn(meeting, id)).toMatchObject({ id, pending: true });
        expect(holderIn(meeting, id)).not.toHaveProperty('disconnected');
      });

      it('is marked no longer once it is given up on', async () => {
        const { meeting, writer, id, drop } = await beginWriting('called');
        await drop(writer);
        // Straight to the manager, as their page is connected again by the time it can ask.
        expect(ctx.meetingManager.abandonEntry(meeting.id, id)).toBe('called');
        expect(meeting.current.speaker).not.toHaveProperty('pending');
        expect(meeting.current.speaker).not.toHaveProperty('disconnected');
      });
    });

    describe('when the advance is undone', () => {
      it('returns the entry to the queue unwritten, for its author to finish there', async () => {
        const { meeting, chair, writer } = await openMeeting();
        const id = await compose(meeting.id, writer, 'question');
        await send(chair, 'queue:next', turnOf(meeting.id));
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(meeting.queue.entries[id]).toMatchObject({ topic: 'Clarifying Question', pending: true });

        expect(await send(writer, 'queue:edit', { id, topic: 'Finished in the queue' })).toEqual({ ok: true });
        expect(meeting.queue.entries[id]).toMatchObject({ topic: 'Finished in the queue' });
        expect(meeting.queue.entries[id]).not.toHaveProperty('pending');
      });

      it('returns the entry as it was saved on the floor', async () => {
        const { meeting, chair, writer } = await openMeeting();
        const id = await compose(meeting.id, writer, 'topic');
        await send(chair, 'queue:next', turnOf(meeting.id));
        await send(writer, 'queue:edit', { id, topic: 'Finished on the floor (EOM)' });
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(meeting.queue.entries[id]).toEqual({
          id,
          type: 'topic',
          topic: 'Finished on the floor',
          userId: userKey(author),
          eom: true,
        });
      });

      it('gives the floor back to a speaker who is still writing', async () => {
        const { meeting, chair, writer } = await openMeeting();
        const id = await compose(meeting.id, writer, 'question');
        await send(chair, 'queue:next', turnOf(meeting.id));
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Called by mistake', TEST_USER);
        await send(chair, 'queue:next', turnOf(meeting.id));
        await send(chair, 'queue:undoNext', turnOf(meeting.id));
        expect(currentOf(meeting.id).speaker).toMatchObject({ id, pending: true });

        expect(await send(writer, 'queue:edit', { id, topic: 'Finished at last' })).toEqual({ ok: true });
        expect(currentOf(meeting.id).speaker!.topic).toBe('Finished at last');
        expect(currentOf(meeting.id).topicSpeakers.at(-1)!.topic).toBe('Finished at last');
      });
    });
  });

  describe('queue:support', () => {
    const author = githubUser({ id: 2, login: 'author', name: 'Author', organisation: '' });

    /** A running meeting chaired by `author`, with an EOM entry of theirs queued. */
    function meetingWithEomEntry() {
      const meeting = createRunningMeeting([author]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', author)!;
      return { meeting, entry };
    }

    it('adds a +1 and broadcasts it', async () => {
      const { meeting, entry } = meetingWithEomEntry();
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<QueueSupportedDelta>(client, 'queue:supported');
      client.emit('queue:support', { id: entry.id, supported: true });
      const delta = await deltaPromise;

      expect(delta).toMatchObject({ id: entry.id, supporters: [userKey(TEST_USER)] });
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id].supporters).toEqual([userKey(TEST_USER)]);
    });

    it('withdraws a +1, broadcasting the emptied list', async () => {
      const { meeting, entry } = meetingWithEomEntry();
      ctx.meetingManager.setQueueEntrySupport(meeting.id, entry.id, TEST_USER, true);
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<QueueSupportedDelta>(client, 'queue:supported');
      client.emit('queue:support', { id: entry.id, supported: false });
      const delta = await deltaPromise;

      expect(delta).toMatchObject({ id: entry.id, supporters: [] });
      expect(delta).not.toHaveProperty('users');
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id]).not.toHaveProperty('supporters');
    });

    it('broadcasts nothing when the +1 is already as asked', async () => {
      const { meeting, entry } = meetingWithEomEntry();
      ctx.meetingManager.setQueueEntrySupport(meeting.id, entry.id, TEST_USER, true);
      const client = await joinMeeting(meeting.id);
      const versionBefore = ctx.meetingManager.get(meeting.id)!.operational.version;

      // The repeated +1 changes nothing, so the first delta to arrive is
      // the withdrawal that follows it.
      const deltaPromise = waitForEvent<QueueSupportedDelta>(client, 'queue:supported');
      client.emit('queue:support', { id: entry.id, supported: true });
      client.emit('queue:support', { id: entry.id, supported: false });
      const delta = await deltaPromise;

      expect(delta.supporters).toEqual([]);
      expect(delta.version).toBe(versionBefore + 1);
    });

    it("rejects a +1 on an entry that isn't EOM", async () => {
      const meeting = createRunningMeeting([author]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Something to say', author)!;
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:support', { id: entry.id, supported: true });

      expect(await errorPromise).toMatch(/only \+1 an EOM entry/);
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id]).not.toHaveProperty('supporters');
    });

    it('rejects a +1 on your own entry', async () => {
      const meeting = createRunningMeeting([author]);
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', TEST_USER)!;
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:support', { id: entry.id, supported: true });

      expect(await errorPromise).toMatch(/your own/i);
      expect(ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id]).not.toHaveProperty('supporters');
    });

    it('rejects a +1 on an entry that is no longer queued', async () => {
      const { meeting } = meetingWithEomEntry();
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:support', { id: 'no-such-entry', supported: true });

      expect(await errorPromise).toMatch(/no longer in the queue/);
    });
  });

  describe('queue:next', () => {
    it('advances to the next speaker and broadcasts', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'First', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Second', owner);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, () => {});
      const state = await statePromise;

      expect(state.current.speaker?.topic).toBe('First');
      expect(state.queue.orderedIds).toHaveLength(1);
      expect(state.queue.entries[state.queue.orderedIds[0]].topic).toBe('Second');
    });

    it('sets currentTopic when advancing a topic-type entry', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'New discussion', owner);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, () => {});
      const state = await statePromise;

      expect(state.current.topic?.topic).toBe('New discussion');
    });

    it('clears the speaker when queue is empty', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      // Set a current speaker and topic but leave queue empty
      const ownerKey = userKey(owner);
      meeting.current.speaker = {
        id: 'old-speaker',
        type: 'topic',
        topic: 'Done',
        userId: ownerKey,
        source: 'queue',
        startTime: new Date().toISOString(),
      };
      meeting.current.topic = {
        speakerId: 'old-speaker',
        userId: ownerKey,
        topic: 'Done',
        startTime: new Date().toISOString(),
      };

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      // Use the current speaker id as the precondition
      client.emit('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, () => {});
      const state = await statePromise;

      expect(state.current.speaker).toBeUndefined();
    });

    it('turns down an advance that another beat without a reason, as the page has been sent the other', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Only entry', owner);

      const client = await joinMeeting(meeting.id);
      const received: string[] = [];
      client.onAny((event: string) => received.push(event));

      // Send queue:next with a wrong currentSpeakerEntryId (simulates someone having already advanced)
      const response = await client.emitWithAck('queue:next', { currentSpeakerEntryId: 'stale-id' });

      expect(response).toEqual({ ok: false });
      expect(received).not.toContain('state');

      // Queue should not have advanced
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(1);
    });

    it('answers a malformed advance through its ack alone', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const client = await joinMeeting(meeting.id);
      const errors: string[] = [];
      client.on('error', (message) => errors.push(message));

      const response = await client.emitWithAck('queue:next', {
        currentSpeakerEntryId: 5,
      } as unknown as NextSpeakerPayload);
      // Anything else sent in answer would arrive before the meeting.
      const resynced = waitForEvent(client, 'state');
      client.emit('state:resync');
      await resynced;

      expect(response).toEqual({ ok: false, error: expect.any(String) });
      expect(errors).toEqual([]);
    });

    it('returns ok: true via ack on success', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Entry', owner);

      const client = await joinMeeting(meeting.id);

      const ackPromise = new Promise<any>((resolve) => {
        client.emit('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(true);
    });

    it('rejects from non-chair via ack', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const ackPromise = new Promise<any>((resolve) => {
        client.emit('queue:next', { currentSpeakerEntryId: null }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/only chairs/i);
    });

    it('rejects the current speaker (non-chair) from advancing', async () => {
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const speaker = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([chair]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'My topic', speaker);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Next topic', chair);
      // Advance to make the speaker the current speaker
      ctx.meetingManager.nextSpeaker(meeting.id, CHAIR);

      const client = await joinMeeting(meeting.id);

      const ackPromise = new Promise<any>((resolve) => {
        client.emit('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/only chairs/i);
    });

    it('accepts advancement after unrelated mutations (queue edit)', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'First', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Second', owner);

      const client = await joinMeeting(meeting.id);

      // Capture the precondition before any mutations
      const precondition = meeting.current.speaker?.id ?? null;

      // Make an unrelated mutation — edit a queue entry's topic
      const entryId = meeting.queue.orderedIds[0];
      ctx.meetingManager.editQueueEntry(meeting.id, entryId, { topic: 'Edited topic' });

      // Advance with the original precondition — should succeed because
      // the speaker didn't change, only the queue entry text did
      const ackPromise = new Promise<any>((resolve) => {
        client.emit('queue:next', { currentSpeakerEntryId: precondition }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(true);
      // The edited entry should now be the current speaker
      const updated = ctx.meetingManager.get(meeting.id)!;
      expect(updated.current.speaker?.topic).toBe('Edited topic');
    });

    it('rejects when another chair already advanced the speaker', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'First', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Second', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Third', owner);

      const client = await joinMeeting(meeting.id);

      // Both chairs see no current speaker
      const staleEntryId = meeting.current.speaker?.id ?? null;

      // Chair A advances (server-side, simulating the first concurrent click)
      ctx.meetingManager.nextSpeaker(meeting.id, CHAIR);

      // Chair B tries to advance with the stale precondition
      const response = await client.emitWithAck('queue:next', { currentSpeakerEntryId: staleEntryId });

      expect(response).toEqual({ ok: false });
      // Should still be on the first speaker (Chair A's advance), not skipped to second
      const updated = ctx.meetingManager.get(meeting.id)!;
      expect(updated.current.speaker?.topic).toBe('First');
    });
  });

  describe('queue:undoNext', () => {
    const presenter = githubUser({ id: 2, login: 'presenter', name: 'Presenter', organisation: '' });
    const author = githubUser({ id: 3, login: 'author', name: 'Author', organisation: '' });
    const supporters = [4, 5, 6].map((id) =>
      githubUser({ id, login: `supporter${id}`, name: `Supporter ${id}`, organisation: '' }),
    );
    const TYPES: QueueEntryType[] = ['question', 'reply', 'topic'];
    const KINDS = ['plain', 'EOM', 'EOM with +1s'] as const;

    /** A meeting chaired by the test user whose current item `presenters` introduce. */
    function startMeeting(presenters: User[] = [presenter]) {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Undo test item', presenters);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Next item', []);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      return meeting;
    }

    /** Queue an entry of the given type and kind by `author`. */
    function enqueue(
      meetingId: string,
      type: QueueEntryType,
      kind: (typeof KINDS)[number] = 'plain',
      topic = `A ${type}`,
    ) {
      const entry = ctx.meetingManager.addQueueEntry(
        meetingId,
        type,
        kind === 'plain' ? topic : `${topic} (EOM)`,
        author,
      )!;
      if (kind === 'EOM with +1s') {
        for (const user of supporters) ctx.meetingManager.setQueueEntrySupport(meetingId, entry.id, user, true);
      }
      return entry;
    }

    /** Everything about a meeting that Next speaker and its undo can change. */
    function snapshot(meetingId: string) {
      const { queue, current } = ctx.meetingManager.get(meetingId)!;
      return structuredClone({ queue, current, log: ctx.meetingManager.getLog(meetingId) });
    }

    /**
     * Assert that an undo has put back the floor and the queue as they were at
     * `before`, and that the log says what happened rather than forgetting it:
     * everything it said, then each turn that the undo ended, then the undo.
     */
    function expectUndone(meetingId: string, before: ReturnType<typeof snapshot>, chair: User = TEST_USER) {
      const after = snapshot(meetingId);
      expect(after.queue).toEqual(before.queue);
      expect({ ...after.current, topicSpeakers: [] }).toEqual({ ...before.current, topicSpeakers: [] });

      expect(after.log.slice(0, before.log.length)).toEqual(before.log);
      const undo = after.log.at(-1)!;
      expect(undo).toMatchObject({ type: 'next-speaker-undone', chairId: userKey(chair) });

      // Whoever has the floor again carries on in a new turn, which the log
      // can time without counting what it has already logged.
      const { speaker } = after.current;
      const { source: _source, id: _id, startTime: _startTime, ...turn } = speaker ?? {};
      expect(after.current.topicSpeakers).toEqual(speaker ? [{ ...turn, startTime: undo.timestamp }] : []);
    }

    /** The turns the log has recorded, with those of the discussion under way, as [topic, whether it has ended]. */
    function turns(meetingId: string): [topic: string, ended: boolean][] {
      const { log, current } = snapshot(meetingId);
      return [...log.flatMap((e) => (e.type === 'topic-discussed' ? e.speakers : [])), ...current.topicSpeakers].map(
        (turn) => [turn.topic, turn.duration !== undefined],
      );
    }

    const turnId = (meetingId: string) => ctx.meetingManager.get(meetingId)!.current.speaker?.id ?? null;

    /** Send Next speaker, or its undo, as the app does: naming the turn the client sees. */
    function send(
      client: TypedClientSocket,
      event: 'queue:next' | 'queue:undoNext',
      meetingId: string,
      currentSpeakerEntryId = turnId(meetingId),
    ): Promise<AdvanceResponse> {
      return new Promise((resolve) => client.emit(event, { currentSpeakerEntryId }, resolve));
    }

    describe('restores whatever entry was called', () => {
      for (const type of TYPES) {
        for (const kind of KINDS) {
          it(`${type}, ${kind}`, async () => {
            const meeting = startMeeting();
            const called = enqueue(meeting.id, type, kind);
            enqueue(meeting.id, 'topic', 'plain', 'Still waiting');
            const before = snapshot(meeting.id);
            const client = await joinMeeting(meeting.id);

            expect(await send(client, 'queue:next', meeting.id)).toEqual({ ok: true, turnId: called.id });
            expect(turnId(meeting.id)).toBe(called.id);
            expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });

            expectUndone(meeting.id, before);
            // The turn cut short is part of the history.
            const cutShort = turns(meeting.id).filter(([topic]) => topic === called.topic);
            expect(cutShort).toEqual([[called.topic, true]]);
          });
        }
      }
    });

    describe('restores whatever turn was ended', () => {
      const TURNS: [string, (meetingId: string) => void][] = [
        ...TYPES.map((type): [string, (meetingId: string) => void] => [
          `a ${type} turn`,
          (meetingId) => void enqueue(meetingId, type),
        ]),
        ...TYPES.map((type): [string, (meetingId: string) => void] => [
          `an EOM ${type} turn with +1s`,
          (meetingId) => void enqueue(meetingId, type, 'EOM with +1s'),
        ]),
      ];

      for (const [label, queueTurn] of TURNS) {
        it(`${label}, for a New Topic`, async () => {
          const meeting = startMeeting();
          queueTurn(meeting.id);
          const client = await joinMeeting(meeting.id);
          await send(client, 'queue:next', meeting.id);
          enqueue(meeting.id, 'topic', 'plain', 'The next topic');
          const before = snapshot(meeting.id);

          await send(client, 'queue:next', meeting.id);
          expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });

          expectUndone(meeting.id, before);
        });

        it(`${label}, with nobody left to call`, async () => {
          const meeting = startMeeting();
          queueTurn(meeting.id);
          const client = await joinMeeting(meeting.id);
          await send(client, 'queue:next', meeting.id);
          const before = snapshot(meeting.id);

          expect(await send(client, 'queue:next', meeting.id)).toEqual({ ok: true, turnId: null });
          expect(turnId(meeting.id)).toBeNull();
          expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });

          expectUndone(meeting.id, before);
        });
      }

      it('nobody’s, when the floor was open', async () => {
        const meeting = startMeeting([]);
        enqueue(meeting.id, 'topic');
        const before = snapshot(meeting.id);
        const client = await joinMeeting(meeting.id);

        await send(client, 'queue:next', meeting.id);
        expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });

        expect(turnId(meeting.id)).toBeNull();
        expectUndone(meeting.id, before);
      });
    });

    it('carries on the topic that a New Topic ended, logging every turn in the order it was taken', async () => {
      const meeting = startMeeting();
      const client = await joinMeeting(meeting.id);
      enqueue(meeting.id, 'topic', 'EOM with +1s', 'First topic');
      await send(client, 'queue:next', meeting.id);
      enqueue(meeting.id, 'reply', 'plain', 'A reply to it');
      await send(client, 'queue:next', meeting.id);
      enqueue(meeting.id, 'topic', 'plain', 'Second topic');
      await send(client, 'queue:next', meeting.id);
      await send(client, 'queue:undoNext', meeting.id);

      const { current } = ctx.meetingManager.get(meeting.id)!;
      expect(current.topic).toMatchObject({ topic: 'First topic' });
      expect(current.speaker).toMatchObject({ topic: 'A reply to it' });

      // Called again, on purpose this time.
      await send(client, 'queue:next', meeting.id);
      expect(turns(meeting.id)).toEqual([
        ['Introducing: Undo test item', true],
        ['First topic', true],
        ['A reply to it', true],
        ['Second topic', true],
        ['A reply to it', true],
        ['Second topic', false],
      ]);
    });

    it('lets +1s be given and withdrawn on a restored EOM entry, and carries them when it is called again', async () => {
      const meeting = startMeeting();
      const entry = enqueue(meeting.id, 'topic', 'EOM with +1s');
      const client = await joinMeeting(meeting.id);
      await send(client, 'queue:next', meeting.id);
      await send(client, 'queue:undoNext', meeting.id);

      let change = waitForEvent<QueueSupportedDelta>(client, 'queue:supported');
      client.emit('queue:support', { id: entry.id, supported: true });
      const withMine = [...supporters, TEST_USER].map(userKey);
      expect((await change).supporters).toEqual(withMine);

      await send(client, 'queue:next', meeting.id);
      expect(ctx.meetingManager.get(meeting.id)!.current.speaker).toMatchObject({ eom: true, supporters: withMine });
      await send(client, 'queue:undoNext', meeting.id);

      change = waitForEvent<QueueSupportedDelta>(client, 'queue:supported');
      client.emit('queue:support', { id: entry.id, supported: false });
      expect((await change).supporters).toEqual(supporters.map(userKey));
    });

    it('brings an entry its author is still writing back as it was', async () => {
      const meeting = startMeeting();
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'New Topic', author, true);
      const before = snapshot(meeting.id);
      const client = await joinMeeting(meeting.id);
      await send(client, 'queue:next', meeting.id);
      await send(client, 'queue:undoNext', meeting.id);
      expectUndone(meeting.id, before);
    });

    it('keeps whatever else happened since, and the queue in priority order', async () => {
      const meeting = startMeeting();
      const called = enqueue(meeting.id, 'reply');
      const removed = enqueue(meeting.id, 'topic', 'plain', 'Withdrawn since');
      const client = await joinMeeting(meeting.id);
      await send(client, 'queue:next', meeting.id);

      const reply = enqueue(meeting.id, 'reply', 'plain', 'A later reply');
      const question = enqueue(meeting.id, 'question');
      ctx.meetingManager.removeQueueEntry(meeting.id, removed.id);
      await send(client, 'queue:undoNext', meeting.id);

      // Ahead of its own type, but behind the Clarifying Question asked since.
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toEqual([question.id, called.id, reply.id]);
    });

    it('can still undo an advance after another press that changes nothing', async () => {
      const meeting = startMeeting();
      const before = snapshot(meeting.id);
      const client = await joinMeeting(meeting.id);
      // The first press ends the presenter's turn, leaving nobody to call.
      expect(await send(client, 'queue:next', meeting.id)).toEqual({ ok: true, turnId: null });

      const { version } = meeting.operational;
      expect(await send(client, 'queue:next', meeting.id)).toEqual({ ok: true });
      expect(meeting.operational.version).toBe(version);

      expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });
      expectUndone(meeting.id, before);
    });

    it('lets one chair undo another’s advance', async () => {
      const meeting = startMeeting();
      ctx.meetingManager.addChair(meeting.id, author);
      enqueue(meeting.id, 'topic');
      const before = snapshot(meeting.id);

      const first = await joinMeeting(meeting.id);
      await send(first, 'queue:next', meeting.id);
      const second = await joinMeeting(meeting.id, author);
      const delta = waitForEvent<SpeakerAdvancedDelta>(first, 'speaker:advanced');
      expect(await send(second, 'queue:undoNext', meeting.id)).toEqual({ ok: true });

      expect(await delta).toMatchObject({
        current: { speaker: { id: before.current.speaker!.id } },
        lastAdvancementBy: userKey(author),
      });
      expectUndone(meeting.id, before, author);
    });

    describe('refuses', () => {
      /** Assert that an undo is refused with `error`, changing nothing. */
      async function expectRefused(client: TypedClientSocket, meetingId: string, error: RegExp, turn?: string | null) {
        const before = snapshot(meetingId);
        const toasts: string[] = [];
        client.on('error', (message) => toasts.push(message));
        expect(await send(client, 'queue:undoNext', meetingId, turn)).toEqual({
          ok: false,
          error: expect.stringMatching(error),
        });
        expect(snapshot(meetingId)).toEqual(before);
        // The client shows the ack's error itself.
        expect(toasts).toEqual([]);
      }

      it('before anyone has been called', async () => {
        const meeting = startMeeting();
        await expectRefused(await joinMeeting(meeting.id), meeting.id, /nothing to undo/i);
      });

      it('a second undo', async () => {
        const meeting = startMeeting();
        enqueue(meeting.id, 'topic');
        const client = await joinMeeting(meeting.id);
        await send(client, 'queue:next', meeting.id);
        await send(client, 'queue:undoNext', meeting.id);
        await expectRefused(client, meeting.id, /nothing to undo/i);
      });

      it('after an advance that changed nothing', async () => {
        const meeting = startMeeting([]);
        const client = await joinMeeting(meeting.id);
        // Nobody was speaking and nobody was queued, so there's no turn ID.
        expect(await send(client, 'queue:next', meeting.id)).toEqual({ ok: true });
        await expectRefused(client, meeting.id, /nothing to undo/i);
      });

      it('once the agenda has advanced', async () => {
        const meeting = startMeeting();
        const client = await joinMeeting(meeting.id);
        // The floor is empty both before and after the agenda step, so only
        // the agenda item tells the two apart.
        await send(client, 'queue:next', meeting.id);
        await new Promise((resolve) =>
          client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId! }, resolve),
        );
        expect(turnId(meeting.id)).toBeNull();
        await expectRefused(client, meeting.id, /nothing to undo/i);
      });

      it('when the client has missed a change of speaker', async () => {
        const meeting = startMeeting();
        const seen = turnId(meeting.id);
        enqueue(meeting.id, 'topic');
        const client = await joinMeeting(meeting.id);
        await send(client, 'queue:next', meeting.id);
        await expectRefused(client, meeting.id, /speaker has changed since/, seen);
      });

      it('a non-chair', async () => {
        const meeting = startMeeting();
        enqueue(meeting.id, 'topic');
        const client = await joinMeeting(meeting.id);
        await send(client, 'queue:next', meeting.id);
        ctx.meetingManager.removeChair(meeting.id, userKey(TEST_USER));
        await expectRefused(client, meeting.id, /only chairs/i);
      });

      it('when the queue has filled up since', async () => {
        const meeting = startMeeting();
        enqueue(meeting.id, 'topic');
        const client = await joinMeeting(meeting.id);
        await send(client, 'queue:next', meeting.id);
        for (let i = 0; i < MAX_QUEUE_ENTRIES; i++) enqueue(meeting.id, 'topic');
        await expectRefused(client, meeting.id, /queue can have at most/i);
      });

      it('when the meeting has reached its size limit since', async () => {
        const meeting = startMeeting();
        const client = await joinMeeting(meeting.id);
        // Undoing the second advance brings the first topic's long text back
        // from the log.
        enqueue(meeting.id, 'topic', 'plain', 'x'.repeat(MAX_QUEUE_TOPIC_LENGTH));
        await send(client, 'queue:next', meeting.id);
        enqueue(meeting.id, 'topic');
        await send(client, 'queue:next', meeting.id);
        ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
        await expectRefused(client, meeting.id, /size limit/i);
      });

      it('when the restored topic’s +1s would pass the +1 limit', async () => {
        const meeting = startMeeting();
        const client = await joinMeeting(meeting.id);
        enqueue(meeting.id, 'topic', 'EOM with +1s');
        await send(client, 'queue:next', meeting.id);
        enqueue(meeting.id, 'topic', 'plain', 'Next topic');
        await send(client, 'queue:next', meeting.id);
        // The ended topic's 3 +1s have gone to the log, making room for these.
        const full = enqueue(meeting.id, 'topic', 'EOM', 'Popular');
        ctx.meetingManager.get(meeting.id)!.queue.entries[full.id].supporters = Array.from(
          { length: MAX_SUPPORTERS },
          (_, i) => userKey(githubUser({ id: 7000 + i, login: `s${i}` })),
        );
        await expectRefused(client, meeting.id, /\+1s at a time/i);
      });
    });

    it('counts +1s once when they only move back from the speaker to the queue', async () => {
      const meeting = startMeeting();
      const entry = enqueue(meeting.id, 'reply', 'EOM');
      ctx.meetingManager.get(meeting.id)!.queue.entries[entry.id].supporters = Array.from(
        { length: MAX_SUPPORTERS },
        (_, i) => userKey(githubUser({ id: 7000 + i, login: `s${i}` })),
      );
      const client = await joinMeeting(meeting.id);
      await send(client, 'queue:next', meeting.id);
      expect(await send(client, 'queue:undoNext', meeting.id)).toEqual({ ok: true });
    });
  });

  describe('changes that wait for names to be looked up', () => {
    const otherChair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });

    /** A meeting the connected user chairs. */
    let own: MeetingState;
    /** Functions that let each lookup being held back finish. */
    let held: (() => void)[];

    beforeEach(() => {
      held = [];
      // Names are looked up with their provider only when one is configured.
      vi.stubEnv('GITHUB_CLIENT_ID', 'test-client-id');
      vi.stubEnv('GITHUB_CLIENT_SECRET', 'test-client-secret');
      vi.spyOn(githubProvider, 'resolveByHandle').mockImplementation(async (handle) => {
        await new Promise<void>((resolve) => held.push(resolve));
        return githubUser({ id: 500, login: handle, name: handle, organisation: '' });
      });

      own = createRunningMeeting([TEST_USER, otherChair]);
      ctx.meetingManager.addAgendaItem(own.id, 'Second item', []);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      resetKnownUsersForTesting();
    });

    /** Each change, how to make it, and how to tell that it reached `own`. */
    const changes: Array<[event: string, emit: (client: TypedClientSocket) => void, check: () => void]> = [
      [
        'meeting:addChair',
        (client) => client.emit('meeting:addChair', { user: { handle: 'someone-new' } }),
        () => expect(own.chairIds).toEqual([userKey(TEST_USER), userKey(otherChair), 'github:500']),
      ],
      [
        'agenda:add',
        (client) => client.emit('agenda:add', { name: 'Added', presenters: [{ handle: 'someone-new' }] }),
        () => expect(own.agenda.map((e) => e.name)).toContain('Added'),
      ],
      [
        'agenda:edit',
        (client) =>
          client.emit('agenda:edit', { id: own.agenda[1].id, name: 'Edited', presenters: [{ handle: 'someone-new' }] }),
        () => expect(own.agenda[1].name).toBe('Edited'),
      ],
      [
        'queue:restore',
        (client) =>
          client.emit('queue:restore', { entries: [{ type: 'topic', topic: 'Restored', asUsername: 'someone-new' }] }),
        () => expect(own.queue.orderedIds).toHaveLength(1),
      ],
      [
        'agenda:setSavedQueue',
        (client) =>
          client.emit('agenda:setSavedQueue', {
            id: own.agenda[1].id,
            entries: [{ type: 'topic', topic: 'Saved', asUsername: 'someone-new' }],
          }),
        () => expect(asItem(own.agenda[1]).savedQueue).toHaveLength(1),
      ],
    ];

    it.each(changes)('%s is refused if its sender stops being a chair while names are looked up', async (_, emit) => {
      const client = await joinMeeting(own.id);
      emit(client);
      await vi.waitFor(() => expect(held).not.toHaveLength(0));

      ctx.meetingManager.removeChair(own.id, userKey(TEST_USER));
      const before = structuredClone(own);
      const told = waitForEvent<string>(client, 'error');
      for (const finish of held.splice(0)) finish();

      expect(await told).toMatch(/^Only chairs/);
      expect(own).toEqual(before);
    });
  });

  describe('every message', () => {
    const PARTICIPANT = githubUser({ id: 2, login: 'participant', name: 'Participant', organisation: '' });
    /** Somebody else in the meeting, who isn't connected. */
    const OTHER = githubUser({ id: 3, login: 'other', name: 'Other', organisation: '' });
    let meeting: MeetingState;

    interface Message {
      /** What a participant is told only chairs can do. Absent if anyone can do it. */
      chairsOnly?: string;
      /** Whether it adds to what the meeting stores, and so is refused once that is full. */
      adds?: true;
      /** Set up whatever it needs in `meeting`, and return a payload that changes the meeting. */
      payload: (manager: MeetingManager) => unknown;
    }

    const addTopic = (manager: MeetingManager, by: User, topic = 'A topic') =>
      manager.addQueueEntry(meeting.id, 'topic', topic, by)!;
    const pollOf = (topic: string) => ({ topic, options: samplePollOptions });
    const requestPoll = (manager: MeetingManager, by: User) =>
      manager.requestPoll(meeting.id, samplePollOptions, by, 'A poll', true)!;
    const raisePointOfOrder = (manager: MeetingManager, by: User) =>
      manager.raisePointOfOrder(meeting.id, by, 'No sound')!;
    const account = ({ provider, accountId }: User) => ({ provider, accountId });

    /** Every message but the one that asks only to be sent the meeting. */
    const MESSAGES: Record<Exclude<keyof ClientToServerEvents, 'state:resync'>, Message> = {
      'meeting:addChair': { chairsOnly: 'change the chairs', payload: () => ({ user: account(OTHER) }) },
      'meeting:removeChair': {
        chairsOnly: 'change the chairs',
        payload: (manager) => {
          manager.addChair(meeting.id, OTHER);
          return account(OTHER);
        },
      },
      'meeting:setTitle': { chairsOnly: 'rename the meeting', adds: true, payload: () => ({ title: 'Renamed' }) },
      'meeting:nextAgendaItem': {
        chairsOnly: 'advance the agenda',
        payload: () => ({ currentAgendaItemId: meeting.current.agendaItemId }),
      },
      // Allowed to the item's presenters as well, whom it has none of here.
      'conclusion:edit': {
        chairsOnly: 'edit its conclusion',
        adds: true,
        payload: (manager) => {
          const id = finishCurrentItem(manager, meeting.id, 'A mistake');
          return { finishedId: id, latestId: id, conclusion: 'Corrected' };
        },
      },
      'agenda:add': {
        chairsOnly: 'add agenda items',
        adds: true,
        payload: () => ({ name: 'Added', presenters: [] }),
      },
      'agenda:edit': {
        chairsOnly: 'edit agenda items',
        adds: true,
        payload: () => ({ id: meeting.agenda[0].id, name: 'Renamed' }),
      },
      'agenda:setSavedQueue': {
        chairsOnly: 'edit saved queues',
        adds: true,
        payload: () => ({ id: meeting.agenda[1].id, entries: [{ type: 'topic', topic: 'Saved' }] }),
      },
      'agenda:delete': { chairsOnly: 'delete agenda items', payload: () => ({ id: meeting.agenda[1].id }) },
      'agenda:reorder': {
        chairsOnly: 'reorder agenda items',
        payload: () => ({ id: meeting.agenda[1].id, afterId: null }),
      },
      'agenda:setPrologue': {
        chairsOnly: 'edit the agenda prologue',
        adds: true,
        payload: () => ({ prologue: 'Hello' }),
      },
      'agenda:setEpilogue': {
        chairsOnly: 'edit the agenda epilogue',
        adds: true,
        payload: () => ({ epilogue: 'Bye' }),
      },
      'session:add': { chairsOnly: 'add sessions', adds: true, payload: () => ({ name: 'Added', capacity: 60 }) },
      'session:edit': {
        chairsOnly: 'edit sessions',
        adds: true,
        payload: (manager) => ({ id: manager.addSession(meeting.id, 'Morning', 60)!.id, name: 'Renamed' }),
      },
      'session:delete': {
        chairsOnly: 'delete sessions',
        payload: (manager) => ({ id: manager.addSession(meeting.id, 'Morning', 60)!.id }),
      },
      'queue:add': { adds: true, payload: () => ({ type: 'topic', topic: 'Added' }) },
      'queue:edit': {
        adds: true,
        payload: (manager) => ({ id: addTopic(manager, PARTICIPANT).id, topic: 'Reworded' }),
      },
      'queue:remove': { payload: (manager) => ({ id: addTopic(manager, PARTICIPANT).id }) },
      'queue:abandon': {
        payload: (manager) => ({ id: manager.addQueueEntry(meeting.id, 'topic', 'New Topic', PARTICIPANT, true)!.id }),
      },
      'queue:support': {
        adds: true,
        payload: (manager) => ({ id: addTopic(manager, OTHER, 'I agree (EOM)').id, supported: true }),
      },
      'queue:reorder': {
        payload: (manager) => {
          const own = addTopic(manager, PARTICIPANT);
          return { id: own.id, afterId: addTopic(manager, OTHER).id, type: 'topic' };
        },
      },
      'queue:restore': {
        chairsOnly: 'restore the queue',
        adds: true,
        payload: () => ({ entries: [{ type: 'topic', topic: 'Restored' }] }),
      },
      'queue:setClosed': { chairsOnly: 'open or close the queue', payload: () => ({ closed: true }) },
      'queue:next': {
        chairsOnly: 'advance the speaker',
        payload: (manager) => {
          addTopic(manager, OTHER);
          return { currentSpeakerEntryId: null };
        },
      },
      'queue:undoNext': {
        chairsOnly: 'undo Next speaker',
        payload: (manager) => {
          addTopic(manager, OTHER);
          return { currentSpeakerEntryId: manager.nextSpeaker(meeting.id, CHAIR).speaker!.id };
        },
      },
      'pointOfOrder:raise': { adds: true, payload: () => ({ reason: 'No sound' }) },
      'pointOfOrder:edit': {
        adds: true,
        payload: (manager) => ({ id: raisePointOfOrder(manager, PARTICIPANT).id, reason: 'No sound at all' }),
      },
      'pointOfOrder:support': {
        adds: true,
        payload: (manager) => ({ id: raisePointOfOrder(manager, OTHER).id, supported: true }),
      },
      'pointOfOrder:remove': { payload: (manager) => ({ id: raisePointOfOrder(manager, PARTICIPANT).id }) },
      'pointOfOrder:abandon': {
        payload: (manager) => ({ id: manager.raisePointOfOrder(meeting.id, PARTICIPANT)!.id }),
      },
      'poll:start': { chairsOnly: 'create a poll', adds: true, payload: () => pollOf('Ship it?') },
      'poll:stop': {
        chairsOnly: 'close a poll',
        payload: (manager) => void manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true),
      },
      'poll:react': {
        payload: (manager) => {
          manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
          return { optionId: meeting.poll!.options[0].id, reacted: true };
        },
      },
      'poll:request': { adds: true, payload: () => pollOf('Ship it?') },
      'poll:approveRequest': {
        chairsOnly: 'approve a poll request',
        adds: true,
        payload: (manager) => ({ id: requestPoll(manager, OTHER).id }),
      },
      'poll:dismissRequest': { payload: (manager) => ({ id: requestPoll(manager, PARTICIPANT).id }) },
    };
    const messages = Object.entries(MESSAGES);
    const forAnyone = messages.filter(([, { chairsOnly }]) => chairsOnly === undefined);
    const forChairs = messages.filter(([, { chairsOnly }]) => chairsOnly !== undefined);

    beforeEach(() => {
      meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second item', []);
    });

    /**
     * Send a message, and wait until the server has dealt with it. Gives the
     * reason it was refused, whichever way that came, or null if it wasn't.
     */
    async function send(client: TypedClientSocket, event: string, payload: unknown): Promise<string | null> {
      let refusal: string | null = null;
      client.on('error', (message) => (refusal ??= message));
      (client.emit as (...args: unknown[]) => void)(event, payload, ({ ok, error }: AdvanceResponse) => {
        if (!ok) refusal ??= error ?? 'no reason given';
      });
      const resynced = waitForEvent(client, 'state');
      client.emit('state:resync');
      await resynced;
      return refusal;
    }

    it.each(forAnyone)('%s does what it says for a participant', async (event, { payload }) => {
      const sent = payload(ctx.meetingManager);
      const client = await joinMeeting(meeting.id, PARTICIPANT);
      const before = structuredClone(meeting);
      expect(await send(client, event, sent)).toBeNull();
      expect(meeting).not.toEqual(before);
    });

    it.each(forChairs)(
      '%s does what it says for a chair, and is refused from a participant',
      async (event, message) => {
        const sent = message.payload(ctx.meetingManager);
        const participant = await joinMeeting(meeting.id, PARTICIPANT);
        const chair = await joinMeeting(meeting.id);
        const before = structuredClone(meeting);

        expect(await send(participant, event, sent)).toMatch(
          new RegExp(`^Only chairs.* can ${message.chairsOnly}\\.$`),
        );
        expect(meeting).toEqual(before);

        expect(await send(chair, event, sent)).toBeNull();
        await vi.waitFor(() => expect(meeting).not.toEqual(before));
      },
    );

    it.each(messages)('%s is refused once the meeting is full only if it adds to it', async (event, message) => {
      const sent = message.payload(ctx.meetingManager);
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id, message.chairsOnly === undefined ? PARTICIPANT : TEST_USER);
      const before = structuredClone(meeting);

      const refusal = await send(client, event, sent);
      if (message.adds) {
        expect(refusal).toMatch(/reached its size limit/);
        expect(meeting).toEqual(before);
      } else {
        expect(refusal).toBeNull();
      }
    });
  });

  describe('answering a message that carries something its sender typed', () => {
    const otherChair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
    let meeting: MeetingState;
    let item: AgendaEntry;
    let session: AgendaEntry;
    let entryId: string;
    let requestId: string;
    let finishedId: string;
    let pointOfOrderId: string;

    beforeEach(() => {
      meeting = createRunningMeeting([TEST_USER, otherChair]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Next item', []);
      finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'A mistake');
      item = ctx.meetingManager.addAgendaItem(meeting.id, 'Second item', [])!;
      session = ctx.meetingManager.addSession(meeting.id, 'Morning', 60)!;
      entryId = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A topic', otherChair)!.id;
      requestId = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, otherChair, 'A poll', true)!.id;
      pointOfOrderId = ctx.meetingManager.raisePointOfOrder(meeting.id, TEST_USER, 'No sound')!.id;
    });

    /** Each such message, with a payload to accept and one to refuse for what was typed. */
    const messages: Array<[event: keyof ClientToServerEvents, good: () => object, bad: () => object]> = [
      [
        'agenda:add',
        () => ({ name: 'Added', presenters: [] }),
        () => ({ name: 'A heading\n=========', presenters: [] }),
      ],
      ['agenda:edit', () => ({ id: item.id, name: 'Renamed' }), () => ({ id: item.id, name: 'A heading\n=========' })],
      ['agenda:setPrologue', () => ({ prologue: 'Hello' }), () => ({ prologue: '>'.repeat(200) + 'a' })],
      ['agenda:setEpilogue', () => ({ epilogue: 'Bye' }), () => ({ epilogue: '>'.repeat(200) + 'a' })],
      ['session:add', () => ({ name: 'Added', capacity: 60 }), () => ({ name: 'A heading\n=========', capacity: 60 })],
      [
        'session:edit',
        () => ({ id: session.id, name: 'Renamed' }),
        () => ({ id: session.id, name: 'A heading\n=========' }),
      ],
      ['queue:edit', () => ({ id: entryId, topic: 'Reworded' }), () => ({ id: entryId, topic: '>'.repeat(200) + 'a' })],
      ['queue:add', () => ({ type: 'topic', topic: 'Added' }), () => ({ type: 'topic', topic: '>'.repeat(200) + 'a' })],
      [
        'queue:restore',
        () => ({ entries: [{ type: 'topic', topic: 'Restored' }] }),
        () => ({ entries: [{ type: 'topic', topic: '>'.repeat(200) + 'a' }] }),
      ],
      [
        'agenda:setSavedQueue',
        () => ({ id: item.id, entries: [{ type: 'topic', topic: 'Saved' }] }),
        () => ({ id: item.id, entries: [{ type: 'topic', topic: '>'.repeat(200) + 'a' }] }),
      ],
      [
        'pointOfOrder:raise',
        () => {
          // Nobody can have 2 up.
          ctx.meetingManager.removePointOfOrder(meeting.id, pointOfOrderId);
          return { reason: 'No sound' };
        },
        () => ({ reason: '- a\n- list' }),
      ],
      [
        'pointOfOrder:edit',
        () => ({ id: pointOfOrderId, reason: 'Reworded' }),
        () => ({ id: pointOfOrderId, reason: '- a\n- list' }),
      ],
      ['meeting:setTitle', () => ({ title: 'Renamed' }), () => ({ title: 'a'.repeat(1000) })],
      [
        'poll:start',
        () => ({ options: samplePollOptions, topic: 'Ship it?' }),
        () => ({ options: samplePollOptions, topic: '1. a\n2. list' }),
      ],
      [
        'poll:request',
        () => ({ options: samplePollOptions, topic: 'Ship it?' }),
        () => ({ options: samplePollOptions, topic: '1. a\n2. list' }),
      ],
      ['poll:approveRequest', () => ({ id: requestId }), () => ({ id: requestId, topic: '1. a\n2. list' })],
      [
        'meeting:nextAgendaItem',
        () => ({ currentAgendaItemId: meeting.current.agendaItemId, conclusion: 'Approved' }),
        () => ({ currentAgendaItemId: meeting.current.agendaItemId, conclusion: '- one\n- two' }),
      ],
      [
        'conclusion:edit',
        () => ({ finishedId, latestId: finishedId, conclusion: 'Corrected' }),
        () => ({ finishedId, latestId: finishedId, conclusion: '- one\n- two' }),
      ],
    ];

    /**
     * Emit a message and resolve with its answer, with whatever else arrived
     * before it, and with whatever arrived after it until the server had
     * dealt with the next message: a resync, or for a client in no meeting,
     * whose resync the server ignores, the same message again.
     */
    async function ask(client: TypedClientSocket, event: string, payload: object, inMeeting = true) {
      const received: string[] = [];
      client.onAny((name: string) => received.push(name));
      const send = () =>
        new Promise<{ answer: AdvanceResponse; earlier: string[] }>((resolve) =>
          (client.emit as (...args: unknown[]) => void)(event, payload, (answer: AdvanceResponse) =>
            // Copied now, as what follows the answer can arrive in the same task.
            resolve({ answer, earlier: [...received] }),
          ),
        );
      const { answer, earlier } = await send();
      if (inMeeting) {
        const resynced = waitForEvent(client, 'state');
        client.emit('state:resync');
        await resynced;
        return { answer, earlier, later: received.slice(earlier.length, -1) };
      }
      const again = await send();
      return { answer, earlier, later: again.earlier.slice(earlier.length) };
    }

    // The answer closes the sender's form, which must happen before their own
    // change reaches the page (see `answerTo`).
    it.each(messages)('%s is answered once accepted, ahead of the change it makes', async (event, good) => {
      const client = await joinMeeting(meeting.id);
      const version = meeting.operational.version;
      const activity = meeting.operational.lastActivityTime;
      await new Promise((resolve) => setTimeout(resolve, 2));
      expect(await ask(client, event, good())).toMatchObject({ answer: { ok: true }, earlier: [] });
      // Poll requests are the only unversioned change here, but they count as activity.
      expect([meeting.operational.version, meeting.operational.lastActivityTime]).not.toEqual([version, activity]);
    });

    // The reason comes with the answer alone: an `error` event as well would
    // show the same message twice.
    it.each(messages)('%s is answered with the reason what was typed is refused', async (event, _, bad) => {
      const client = await joinMeeting(meeting.id);
      const before = structuredClone(meeting);
      const { answer, earlier, later } = await ask(client, event, bad());
      expect(answer).toEqual({ ok: false, error: expect.stringMatching(/not supported|at most/) });
      expect([...earlier, ...later]).toEqual([]);
      expect(meeting).toEqual(before);
    });

    // The limits middleware refuses these before their handlers run.
    it.each(messages)('%s is answered alone once the meeting is full', async (event, good) => {
      const payload = good();
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);
      expect(await ask(client, event, payload)).toEqual({
        answer: { ok: false, error: expect.stringMatching(/reached its size limit/) },
        earlier: [],
        later: [],
      });
    });

    // Anyone may request a poll, add to the queue, raise a point of order, or edit their own.
    const FOR_ANYONE = new Set(['poll:request', 'queue:add', 'pointOfOrder:raise', 'pointOfOrder:edit']);
    it.each(messages.filter(([event]) => !FOR_ANYONE.has(event)))(
      '%s is answered when its sender may not send it',
      async (event, good) => {
        ctx.meetingManager.removeChair(meeting.id, userKey(TEST_USER));
        const client = await joinMeeting(meeting.id);
        expect(await ask(client, event, good())).toEqual({
          answer: { ok: false, error: expect.stringMatching(/^Only chairs|your own/) },
          earlier: [],
          later: [],
        });
      },
    );

    it.each(messages)('%s is answered when its sender is in no meeting', async (event, good) => {
      const client = makeClient();
      expect(await ask(client, event, good(), false)).toEqual({
        answer: { ok: false, error: 'Couldn’t do that, as you’re not in the meeting. Reload the page, and try again.' },
        earlier: [],
        later: [],
      });
    });

    it.each(messages)('%s sends an error event instead when no answer is asked for', async (event, _, bad) => {
      const client = await joinMeeting(meeting.id);
      const refused = waitForEvent<string>(client, 'error');
      (client.emit as (...args: unknown[]) => void)(event, bad());
      expect(await refused).toMatch(/not supported|at most/);
    });
  });

  describe('while log entries are slow to save', () => {
    const otherChair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
    let meeting: MeetingState;
    /** Two of the chair's tabs, standing in for two chairs. */
    let first: TypedClientSocket;
    let second: TypedClientSocket;
    /** Functions that let each write being held back finish. */
    let held: (() => void)[];

    beforeEach(async () => {
      meeting = createRunningMeeting([TEST_USER, otherChair]);
      for (const name of ['Second item', 'Third item']) ctx.meetingManager.addAgendaItem(meeting.id, name, []);
      // Someone has spoken to the current item, so that advancing has a topic to log.
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Earlier topic', otherChair);
      ctx.meetingManager.nextSpeaker(meeting.id, CHAIR);
      meeting.current.topicSpeakers = [
        { userId: userKey(otherChair), type: 'topic', topic: 'Earlier topic', startTime: new Date().toISOString() },
      ];
      first = await joinMeeting(meeting.id);
      second = await joinMeeting(meeting.id);
      held = [];
      vi.spyOn(InMemoryStore.prototype, 'appendLog').mockImplementation(
        () => new Promise<void>((resolve) => held.push(resolve)),
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** Let writes finish, including any that others were waiting for, until `pending` settles. */
    async function releaseUntil<T>(pending: Promise<T>): Promise<T> {
      const timer = setInterval(() => {
        for (const finish of held.splice(0)) finish();
      }, 1);
      return pending.finally(() => clearInterval(timer));
    }

    /** Emit from both tabs at once, once each has reached the server. */
    async function emitFromBoth(emit: (client: TypedClientSocket) => Promise<AdvanceResponse>) {
      const acks = [first, second].map(emit);
      // Neither message may be left in flight when the first write finishes.
      await Promise.all(
        [first, second].map((client) => {
          const resynced = waitForEvent(client, 'state');
          client.emit('state:resync');
          return resynced;
        }),
      );
      return releaseUntil(Promise.all(acks));
    }

    it('two chairs advancing the agenda at once advance it by 1 item', async () => {
      const current = meeting.current.agendaItemId!;
      const acks = await emitFromBoth(
        (client) =>
          new Promise((resolve) => client.emit('meeting:nextAgendaItem', { currentAgendaItemId: current }, resolve)),
      );
      expect(acks.filter((ack) => ack.ok)).toHaveLength(1);
      expect(meeting.current.agendaItemId).toBe(meeting.agenda[1].id);
      const finished = ctx.meetingManager.getLog(meeting.id).filter((entry) => entry.type === 'agenda-item-finished');
      expect(finished).toHaveLength(1);
    });

    it('two chairs advancing the queue at once advance it by 1 speaker', async () => {
      for (const topic of ['Next', 'After that']) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', topic, otherChair);
      }
      const current = meeting.current.speaker!.id;
      const acks = await emitFromBoth(
        (client) => new Promise((resolve) => client.emit('queue:next', { currentSpeakerEntryId: current }, resolve)),
      );
      expect(acks.filter((ack) => ack.ok)).toHaveLength(1);
      expect(meeting.current.speaker?.topic).toBe('Next');
      expect(meeting.queue.orderedIds).toHaveLength(1);
    });

    it('a poll stopped by two chairs at once is logged once', async () => {
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(TEST_USER), undefined, false);
      await emitFromBoth(async (client) => {
        client.emit('poll:stop');
        return { ok: true };
      });
      await releaseUntil(vi.waitFor(() => expect(meeting.poll).toBeUndefined()));
      expect(ctx.meetingManager.getLog(meeting.id).filter((entry) => entry.type === 'poll-ran')).toHaveLength(1);
    });

    it('an entry accepted straight after an advancement stays in the queue', async () => {
      const advanced = new Promise<AdvanceResponse>((resolve) =>
        first.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId! }, resolve),
      );
      // The first write has started, so the advancement has reached the server.
      await vi.waitFor(() => expect(held).not.toHaveLength(0));
      const added = await new Promise<AdvanceResponse>((resolve) =>
        second.emit('queue:add', { type: 'topic', topic: 'New Topic' }, resolve),
      );
      expect((await releaseUntil(advanced)).ok).toBe(true);

      expect(added.ok).toBe(true);
      expect(Object.values(meeting.queue.entries).map((entry) => entry.topic)).toEqual(['New Topic']);
    });
  });

  // -- Chair management events --

  describe('meeting:addChair and meeting:removeChair', () => {
    const OTHER = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
    const account = ({ provider, accountId }: User) => ({ provider, accountId });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('adds a chair, with the profile the meeting has for them', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const known = githubUser({ id: 3, login: 'knownuser', name: 'Known User', organisation: 'ACME' });
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [known]);
      const client = await joinMeeting(meeting.id);

      const changed = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:addChair', { user: { handle: 'knownuser' } });
      const state = await changed;
      expect(state.chairIds).toEqual([userKey(TEST_USER), userKey(known)]);
      expect(state.users[userKey(known)]).toEqual(known);
    });

    it('removes a chair, who stays known to the meeting', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER, OTHER]);
      const client = await joinMeeting(meeting.id);

      const changed = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:removeChair', account(OTHER));
      const state = await changed;
      expect(state.chairIds).toEqual([userKey(TEST_USER)]);
      expect(state.users[userKey(OTHER)]).toEqual(OTHER);
    });

    it('keeps both changes when 2 chairs change the list at the same time', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER, OTHER]);
      const first = await joinMeeting(meeting.id);
      const second = await joinMeeting(meeting.id);

      // Neither has heard of the other's change when it sends its own.
      first.emit('meeting:addChair', { user: { handle: 'alice' } });
      second.emit('meeting:removeChair', account(OTHER));
      const handles = () => meeting.chairIds.map((id) => meeting.users[id].handle);
      await vi.waitFor(() => expect(handles()).toEqual(['testuser', 'alice']));
    });

    it('changes nothing, without an error, when somebody else got there first', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER, OTHER]);
      const client = await joinMeeting(meeting.id);
      const events: string[] = [];
      client.onAny((event: string) => events.push(event));

      client.emit('meeting:addChair', { user: account(OTHER) });
      client.emit('meeting:removeChair', { provider: 'github', accountId: '12345' });
      client.emit('state:resync');
      await waitForEvent(client, 'state');
      expect(events).toEqual(['state']);
    });

    it('enriches an unknown chair via the mock-user seed in mock-auth mode', async () => {
      // The first seed entry with both a name and an organisation, if the
      // seed has been filled in; the helper falls back to the login.
      const { DEV_USERS } = await import('@tcq/shared');
      const seeded = DEV_USERS.find((u) => u.name !== u.login && (u.organisation ?? '') !== '') ?? DEV_USERS[0];
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);

      const changed = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:addChair', { user: { handle: seeded.login } });
      const state = await changed;
      const added = state.users[state.chairIds[1]];
      expect(added.name).toBe(seeded.name);
      expect(added.organisation).toBe(seeded.organisation ?? '');
    });

    it('refuses both from anyone but a chair or an admin', async () => {
      const meeting = ctx.meetingManager.create([OTHER]);
      const client = await joinMeeting(meeting.id);

      let refused = waitForEvent<string>(client, 'error');
      client.emit('meeting:addChair', { user: { handle: 'testuser' } });
      expect(await refused).toMatch(/only chairs or admins/i);
      refused = waitForEvent<string>(client, 'error');
      client.emit('meeting:removeChair', account(OTHER));
      expect(await refused).toMatch(/only chairs or admins/i);
      expect(meeting.chairIds).toEqual([userKey(OTHER)]);
    });

    it('refuses a chair removing themselves, which also keeps at least 1', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);

      const refused = waitForEvent<string>(client, 'error');
      client.emit('meeting:removeChair', account(TEST_USER));
      expect(await refused).toMatch(/can’t remove yourself/);
      expect(meeting.chairIds).toEqual([userKey(TEST_USER)]);
    });

    it('lets an admin change the chairs of any meeting, and remove the last, even themselves', async () => {
      vi.stubEnv('ADMIN_USERNAMES', 'testuser');
      const meeting = ctx.meetingManager.create([OTHER]);
      const client = await joinMeeting(meeting.id);

      // Someone whose own role changes is sent 2 events, so this waits for the
      // chairs themselves to change rather than for an event.
      client.emit('meeting:addChair', { user: { handle: 'testuser' } });
      await vi.waitFor(() => expect(meeting.chairIds).toEqual([userKey(OTHER), userKey(TEST_USER)]));
      client.emit('meeting:removeChair', account(OTHER));
      await vi.waitFor(() => expect(meeting.chairIds).toEqual([userKey(TEST_USER)]));
      client.emit('meeting:removeChair', account(TEST_USER));
      await vi.waitFor(() => expect(meeting.chairIds).toEqual([]));
    });

    it('refuses a chair past the limit', async () => {
      const others = Array.from({ length: MAX_CHAIRS - 1 }, (_, i) =>
        githubUser({ id: 2000 + i, login: `chair-${i}` }),
      );
      const meeting = ctx.meetingManager.create([TEST_USER, ...others]);
      const client = await joinMeeting(meeting.id);

      const refused = waitForEvent<string>(client, 'error');
      client.emit('meeting:addChair', { user: { handle: 'one-more' } });
      expect(await refused).toBe(`A meeting can have at most ${MAX_CHAIRS} chairs.`);
      expect(meeting.chairIds).toHaveLength(MAX_CHAIRS);
    });
  });

  // -- Poll events --

  /** Helper: sample poll options for tests. */
  const samplePollOptions = [
    { emoji: '❤️', label: 'Love' },
    { emoji: '👍', label: 'Like' },
  ];

  describe('poll:start', () => {
    it('starts a poll with custom options and broadcasts', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = createRunningMeeting([owner]);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:start', { options: samplePollOptions });
      const state = await statePromise;

      expect(state.poll).toBeDefined();
      expect(state.poll!.options).toHaveLength(2);
      expect(state.poll!.options[0].emoji).toBe('❤️');
      expect(state.poll!.options[0].label).toBe('Love');
      expect(state.poll!.reactions).toHaveLength(0);
    });

    it('rejects with fewer than 2 options', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:start', { options: [{ emoji: '👍', label: 'Only one' }] });
      const error = await errorPromise;

      expect(error).toMatch(/at least 2/i);
    });

    it('rejects from non-chair', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:start', { options: samplePollOptions });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
    });

    it('refuses while no agenda item is current', async () => {
      const { meetingManager } = ctx;
      const meeting = meetingManager.create([TEST_USER]);
      for (const session of ['Morning', 'Afternoon']) {
        meetingManager.addSession(meeting.id, session, 60);
        meetingManager.addAgendaItem(meeting.id, `${session}’s item`, [TEST_USER]);
      }
      const client = await joinMeeting(meeting.id);
      const answers: (string | undefined)[] = [];
      // Each step, after the first try, starts an item and then ends it.
      for (const steps of [0, 2, 2]) {
        for (let i = 0; i < steps; i++) meetingManager.nextAgendaItem(meeting.id, CHAIR);
        answers.push((await client.emitWithAck('poll:start', { options: samplePollOptions })).error);
      }
      expect(answers).toEqual(['The meeting hasn’t started.', 'The meeting is paused.', 'The meeting has concluded.']);
      expect(meeting.poll).toBeUndefined();
    });

    it('refuses while a poll is running, which keeps its votes', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(TEST_USER), 'Running', true);
      meeting.poll!.reactions = [{ optionId: meeting.poll!.options[0].id, userId: userKey(TEST_USER) }];
      const running = structuredClone(meeting.poll);
      const client = await joinMeeting(meeting.id);

      const answer = await new Promise<AdvanceResponse>((resolve) =>
        client.emit('poll:start', { options: samplePollOptions, topic: 'Another' }, resolve),
      );
      expect(answer).toEqual({ ok: false, error: expect.stringMatching(/another is running/) });
      expect(meeting.poll).toEqual(running);
    });
  });

  describe('poll:stop', () => {
    it('stops a poll by clearing meeting.poll', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(owner), undefined, true);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:stop');
      const state = await statePromise;

      expect(state.poll).toBeUndefined();
    });
  });

  describe('poll:react', () => {
    it('adds a reaction and broadcasts', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(owner), undefined, true);
      const optionId = meeting.poll!.options[0].id;

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:react', { optionId, reacted: true });
      const state = await statePromise;

      expect(state.poll!.reactions).toHaveLength(1);
      expect(state.poll!.reactions[0].optionId).toBe(optionId);
      expect(state.users[state.poll!.reactions[0].userId].handle).toBe('testuser');
    });

    it('withdraws a reaction, and tells nobody of a repeated one', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(owner), undefined, true);
      const optionId = meeting.poll!.options[0].id;
      const client = await joinMeeting(meeting.id);
      const reacted: unknown[] = [];
      client.on('poll:reacted', ({ reactions }) => reacted.push(reactions));

      // Two clicks while the connection was down arrive together.
      client.emit('poll:react', { optionId, reacted: true });
      client.emit('poll:react', { optionId, reacted: true });
      client.emit('poll:react', { optionId, reacted: false });
      await vi.waitFor(() => expect(reacted).toEqual([[{ optionId, userId: userKey(owner) }], []]));
    });

    it('rejects when poll is not active', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:react', { optionId: 'any', reacted: true });
      const error = await errorPromise;

      expect(error).toMatch(/as the poll has closed/);
    });
  });

  // -- Poll request events --

  describe('poll:request', () => {
    const chairUser = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });

    it('lets a non-chair participant file a fully-configured request and broadcasts it', async () => {
      const meeting = createRunningMeeting([chairUser]);
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<{ request: { id: string; requesterId: string } }>(client, 'poll:requested');
      client.emit('poll:request', { options: samplePollOptions, topic: 'Ship it?', multiSelect: false });
      const delta = await deltaPromise;

      const state = ctx.meetingManager.get(meeting.id)!;
      expect(state.poll).toBeUndefined(); // a request never starts a poll by itself
      expect(state.pollRequests).toHaveLength(1);
      const req = state.pollRequests![0];
      expect(req.id).toBe(delta.request.id);
      expect(state.users[req.requesterId].handle).toBe('testuser');
      expect(req.topic).toBe('Ship it?');
      expect(req.multiSelect).toBe(false);
      expect(req.options.map((o) => o.label)).toEqual(['Love', 'Like']);
      expect(req.options[0].id).not.toBe(req.options[1].id);
    });

    it('applies the same validation as poll:start', async () => {
      const meeting = ctx.meetingManager.create([chairUser]);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:request', { options: [{ emoji: '👍', label: 'Only one' }] });
      expect(await errorPromise).toMatch(/at least 2/i);
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toBeUndefined();
    });

    it("replaces the same user's earlier request rather than stacking them", async () => {
      const meeting = createRunningMeeting([chairUser]);
      const client = await joinMeeting(meeting.id);

      let p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:request', { options: samplePollOptions, topic: 'First ask' });
      await p;
      const firstId = ctx.meetingManager.get(meeting.id)!.pollRequests![0].id;

      p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:request', { options: samplePollOptions, topic: 'Second ask' });
      const state = await p;

      expect(state.pollRequests).toHaveLength(1);
      expect(state.pollRequests![0].id).not.toBe(firstId);
      expect(state.pollRequests![0].topic).toBe('Second ask');
    });

    it('refuses a new request while the queue is closed', async () => {
      const meeting = createRunningMeeting([chairUser]);
      ctx.meetingManager.setQueueClosed(meeting.id, true);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:request', { options: samplePollOptions });
      expect(await errorPromise).toBe('The queue is closed.');
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toBeUndefined();
    });

    it('still takes a revision of a pending request while the queue is closed', async () => {
      const meeting = createRunningMeeting([chairUser]);
      ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, TEST_USER, 'First ask', true);
      ctx.meetingManager.setQueueClosed(meeting.id, true);
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:request', { options: samplePollOptions, topic: 'Revised ask' });
      const state = await p;
      expect(state.pollRequests!.map((r) => r.topic)).toEqual(['Revised ask']);
    });

    it("takes a chair's request while the queue is closed, as it takes their queue entries", async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.setQueueClosed(meeting.id, true);
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:request', { options: samplePollOptions });
      expect((await p).pollRequests).toHaveLength(1);
    });

    it('refuses a request while no agenda item is current, even from a chair', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:request', { options: samplePollOptions });
      expect(await errorPromise).toBe('The meeting hasn’t started.');
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toBeUndefined();
    });
  });

  describe('poll request visibility (chairs and requester only)', () => {
    // A second server whose session user is chosen per connection via a
    // `?as=` handshake query, so several distinct users can share a room.
    const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
    const asker = githubUser({ id: 42, login: 'asker', name: 'Asker', organisation: '' });
    const bystander = githubUser({ id: 43, login: 'bystander', name: 'Bystander', organisation: '' });
    /** The asker, as they were when they signed in to another browser. */
    const formerAsker = { ...asker, name: 'Former Name' };
    const byName: Record<string, User> = { chair, asker, bystander, formerAsker };

    let multi: {
      httpServer: HttpServer;
      io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
      mgr: MeetingManager;
      url: string;
    };
    const multiClients: TypedClientSocket[] = [];

    beforeEach(async () => {
      const app = express();
      const httpServer = createServer(app);
      const sessionMiddleware = session({ secret: 'test-secret', resave: false, saveUninitialized: false });
      const pickUser: express.RequestHandler = (req, _res, next) => {
        const as = new URL(req.url ?? '', 'http://x').searchParams.get('as') ?? 'chair';
        req.session.user = toSessionUser(byName[as]);
        next();
      };
      app.use(sessionMiddleware);
      app.use(pickUser);
      const mgr = new MeetingManager(new InMemoryStore());
      const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
        cors: { origin: '*', credentials: true },
        parser: msgpackParser,
      });
      io.engine.use(sessionMiddleware);
      io.engine.use(pickUser);
      registerSocketHandlers(io, mgr, new AppSettingsManager(new InMemoryAppSettingsStore()), new MeetingLookups(mgr));
      await new Promise<void>((r) => httpServer.listen(0, r));
      const addr = httpServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      multi = { httpServer, io, mgr, url: `http://localhost:${port}` };
    });

    afterEach(async () => {
      for (const c of multiClients.splice(0)) c.disconnect();
      multi.io.close();
      await new Promise<void>((r) => multi.httpServer.close(() => r()));
    });

    /** Connect as `who`, join, and resolve with the initial snapshot. */
    async function joinAs(who: string, meetingId: string): Promise<{ socket: TypedClientSocket; state: MeetingState }> {
      const socket = ioClient(multi.url, {
        reconnection: false,
        transports: ['websocket'],
        parser: msgpackParser,
        auth: { meetingId },
        query: { as: who },
      }) as TypedClientSocket;
      multiClients.push(socket);
      return { socket, state: await waitForEvent<MeetingState>(socket, 'state') };
    }

    /** Record every poll-request event a socket receives. */
    function recordRequestEvents(socket: TypedClientSocket): string[] {
      const seen: string[] = [];
      socket.on('poll:requested', () => seen.push('poll:requested'));
      socket.on('poll:requestRemoved', () => seen.push('poll:requestRemoved'));
      return seen;
    }

    it('sends requests to chairs and the requester, and nothing at all to other participants', async () => {
      const meeting = multi.mgr.create([chair]);
      multi.mgr.addAgendaItem(meeting.id, 'Item', []);
      multi.mgr.nextAgendaItem(meeting.id, CHAIR);
      const c = await joinAs('chair', meeting.id);
      const a = await joinAs('asker', meeting.id);
      const b = await joinAs('bystander', meeting.id);
      const bystanderSaw = recordRequestEvents(b.socket);
      const versionBefore = multi.mgr.get(meeting.id)!.operational.version;

      const chairGot = waitForEvent<{ request: { topic?: string } }>(c.socket, 'poll:requested');
      const askerGot = waitForEvent<{ request: { topic?: string } }>(a.socket, 'poll:requested');
      a.socket.emit('poll:request', { options: samplePollOptions, topic: 'Secret topic' });
      expect((await chairGot).request.topic).toBe('Secret topic');
      expect((await askerGot).request.topic).toBe('Secret topic');

      // Not a versioned delta, so no one sees a version gap.
      expect(multi.mgr.get(meeting.id)!.operational.version).toBe(versionBefore);

      // A fresh joiner who isn't a chair gets no pollRequests key at all.
      const late = await joinAs('bystander', meeting.id);
      expect('pollRequests' in late.state).toBe(false);
      // The chair and requester see it in their snapshots.
      expect((await joinAs('chair', meeting.id)).state.pollRequests?.[0].topic).toBe('Secret topic');
      expect((await joinAs('asker', meeting.id)).state.pollRequests?.[0].topic).toBe('Secret topic');

      // Removal is scoped the same way.
      const id = multi.mgr.get(meeting.id)!.pollRequests![0].id;
      const chairRemoved = waitForEvent<{ id: string }>(c.socket, 'poll:requestRemoved');
      const askerRemoved = waitForEvent<{ id: string }>(a.socket, 'poll:requestRemoved');
      c.socket.emit('poll:dismissRequest', { id });
      expect((await chairRemoved).id).toBe(id);
      expect((await askerRemoved).id).toBe(id);

      // Give any stray emit a moment to arrive, then assert the bystander got nothing.
      await new Promise((r) => setTimeout(r, 100));
      expect(bystanderSaw).toEqual([]);
    });

    it('leaves the requester’s name as everyone has it, whichever of their browsers asks', async () => {
      const meeting = multi.mgr.create([chair]);
      multi.mgr.addAgendaItem(meeting.id, 'Item', []);
      multi.mgr.nextAgendaItem(meeting.id, CHAIR);
      const c = await joinAs('chair', meeting.id);
      const former = await joinAs('formerAsker', meeting.id);
      await joinAs('asker', meeting.id);

      const chairGot = waitForEvent<PollRequestedEvent>(c.socket, 'poll:requested');
      former.socket.emit('poll:request', { options: samplePollOptions });
      const { request } = await chairGot;
      // Only chairs hear of a request, so a name that changed with it would
      // reach them alone.
      const { users } = multi.mgr.get(meeting.id)!;
      expect(users[request.requesterId].name).toBe('Asker');
    });

    it('re-sends a filtered snapshot when someone becomes or stops being a chair', async () => {
      const meeting = multi.mgr.create([chair]);
      multi.mgr.requestPoll(meeting.id, samplePollOptions, asker, 'Secret topic', false);
      const c = await joinAs('chair', meeting.id);
      const b = await joinAs('bystander', meeting.id);
      expect('pollRequests' in b.state).toBe(false);

      let promoted = waitForEvent<MeetingState>(b.socket, 'state');
      c.socket.emit('meeting:addChair', { user: { handle: 'bystander' } });
      let state = await promoted;
      expect(state.pollRequests?.[0].topic).toBe('Secret topic');

      promoted = waitForEvent<MeetingState>(b.socket, 'state');
      const { provider, accountId } = multi.mgr.get(meeting.id)!.users[state.chairIds[1]];
      c.socket.emit('meeting:removeChair', { provider, accountId });
      state = await promoted;
      expect('pollRequests' in state).toBe(false);
    });
  });

  describe('poll:approveRequest', () => {
    const requester = githubUser({ id: 42, login: 'asker', name: 'Asker', organisation: '' });

    it("starts a poll with the request's configuration, attributes it, and consumes the request", async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'Ship it?', false)!;
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<{ poll: unknown; requestId?: string }>(client, 'poll:started');
      client.emit('poll:approveRequest', { id: request.id });
      const delta = await deltaPromise;

      const state = ctx.meetingManager.get(meeting.id)!;
      expect(delta.requestId).toBe(request.id);
      expect(state.pollRequests).toBeUndefined();
      expect(state.poll).toBeDefined();
      expect(state.poll!.topic).toBe('Ship it?');
      expect(state.poll!.multiSelect).toBe(false);
      expect(state.poll!.options.map((o) => ({ emoji: o.emoji, label: o.label }))).toEqual(samplePollOptions);
      expect(state.poll!.startChairId).toBe(userKey(TEST_USER));
      expect(state.poll!.requesterId).toBe(userKey(requester));
    });

    it("applies the chair's edits on top of the proposal and keeps the requester attribution", async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'Ship it?', false)!;
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:approveRequest', {
        id: request.id,
        topic: 'Ship it today?',
        options: [
          { emoji: '✅', label: 'Go' },
          { emoji: '⛔', label: 'No go' },
          { emoji: '🤷', label: 'Abstain' },
        ],
      });
      const state = await p;

      expect(state.pollRequests).toBeUndefined();
      expect(state.poll!.topic).toBe('Ship it today?');
      expect(state.poll!.options.map((o) => o.label)).toEqual(['Go', 'No go', 'Abstain']);
      // Omitted override → the proposal's value is kept.
      expect(state.poll!.multiSelect).toBe(false);
      expect(state.poll!.requesterId).toBe(userKey(requester));
      expect(state.poll!.startChairId).toBe(userKey(TEST_USER));
    });

    it('validates edits like poll:start (e.g. fewer than 2 options is rejected)', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:approveRequest', { id: request.id, options: [{ emoji: '👍', label: 'Only' }] });
      expect(await errorPromise).toMatch(/at least 2/i);
      expect(ctx.meetingManager.get(meeting.id)!.poll).toBeUndefined();
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toHaveLength(1);
    });

    it('rejects from non-chair (including the requester)', async () => {
      const chairUser = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chairUser]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, TEST_USER, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:approveRequest', { id: request.id });
      expect(await errorPromise).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.poll).toBeUndefined();
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toHaveLength(1);
    });

    it('rejects while another poll is running and leaves the request pending', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      ctx.meetingManager.startPoll(meeting.id, samplePollOptions, userKey(TEST_USER), 'Running', true);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:approveRequest', { id: request.id });
      expect(await errorPromise).toMatch(/a poll is running/);
      const state = ctx.meetingManager.get(meeting.id)!;
      expect(state.poll!.topic).toBe('Running');
      expect(state.pollRequests).toHaveLength(1);
    });

    it('says that a poll is running to a chair who approves a request just after another chair has', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      client.emit('poll:approveRequest', { id: request.id });
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:approveRequest', { id: request.id });
      expect(await errorPromise).toMatch(/a poll is running/);
    });

    it('says that the request changed if its author has just revised it, and leaves it pending', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'Revised', true);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:approveRequest', { id: request.id });
      expect(await errorPromise).toMatch(/the request just changed/);
      const state = ctx.meetingManager.get(meeting.id)!;
      expect(state.poll).toBeUndefined();
      expect(state.pollRequests).toMatchObject([{ topic: 'Revised' }]);
    });

    it('records the requester on the poll-ran log entry when the poll is stopped', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'Ship it?', true)!;
      const client = await joinMeeting(meeting.id);

      let p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:approveRequest', { id: request.id });
      await p;
      p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:stop');
      await p;

      const entry = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'poll-ran');
      expect(entry).toBeDefined();
      if (entry?.type === 'poll-ran') {
        expect(entry.requesterId).toBe(userKey(requester));
        expect(entry.startChairId).toBe(userKey(TEST_USER));
        expect(entry.topic).toBe('Ship it?');
      }
    });
  });

  describe('poll:dismissRequest', () => {
    const requester = githubUser({ id: 42, login: 'asker', name: 'Asker', organisation: '' });

    it('lets a chair dismiss any request', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<{ id: string }>(client, 'poll:requestRemoved');
      client.emit('poll:dismissRequest', { id: request.id });
      expect((await deltaPromise).id).toBe(request.id);
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toBeUndefined();
      expect(ctx.meetingManager.get(meeting.id)!.poll).toBeUndefined();
    });

    it('lets the requester withdraw their own request', async () => {
      const chairUser = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chairUser]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, TEST_USER, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:dismissRequest', { id: request.id });
      const state = await p;
      expect(state.pollRequests).toBeUndefined();
    });

    it("rejects a non-chair dismissing someone else's request", async () => {
      const chairUser = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chairUser]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:dismissRequest', { id: request.id });
      expect(await errorPromise).toMatch(/only chairs/i);
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toHaveLength(1);
    });

    it('says that the request changed if its author has just revised it, and leaves it pending', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const request = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true)!;
      ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'Revised', true);
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('poll:dismissRequest', { id: request.id });
      expect(await errorPromise).toMatch(/the request just changed/);
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toMatchObject([{ topic: 'Revised' }]);
    });

    it('keeps the other requests when one of several is removed', async () => {
      const other = githubUser({ id: 43, login: 'other', name: 'Other', organisation: '' });
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const r1 = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, 'one', true)!;
      const r2 = ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, other, 'two', true)!;
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:dismissRequest', { id: r1.id });
      const state = await p;
      expect(state.pollRequests!.map((r) => r.id)).toEqual([r2.id]);
    });
  });

  describe('points of order', () => {
    const raiser = githubUser({ id: 42, login: 'raiser', name: 'Raiser', organisation: '' });
    const bystander = githubUser({ id: 43, login: 'bystander', name: 'Bystander', organisation: '' });

    /** A meeting under way, chaired by the test user, which the raiser and a bystander also have open. */
    async function openMeeting() {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second item', []);
      const chair = await joinMeeting(meeting.id);
      const writer = await joinMeeting(meeting.id, raiser);
      const { socket: watcher, surrogate: seen } = await joinWithSurrogate(meeting.id, bystander);
      /** What everyone else now sees of the points of order. */
      const shown = async () => {
        await seen.waitForVersion(meeting.operational.version);
        return seen.state!.pointsOfOrder;
      };
      return { meeting, chair, writer, watcher, shown };
    }

    const raise = (client: TypedClientSocket, reason?: string): Promise<AdvanceResponse> =>
      client.emitWithAck('pointOfOrder:raise', reason === undefined ? {} : { reason });

    /** Send a message that has no ack, and give the reason the server refused it, or null if it didn't. */
    async function send(
      client: TypedClientSocket,
      event: 'pointOfOrder:support' | 'pointOfOrder:remove' | 'pointOfOrder:abandon',
      payload: object,
    ): Promise<string | null> {
      let refusal: string | null = null;
      const onError = (message: string) => void (refusal = message);
      client.on('error', onError);
      (client.emit as (...args: unknown[]) => void)(event, payload);
      const resynced = waitForEvent(client, 'state');
      client.emit('state:resync');
      await resynced;
      client.off('error', onError);
      return refusal;
    }

    it('is shown to everyone as it is raised, and again once its reason is written', async () => {
      const { meeting, writer, shown } = await openMeeting();
      const { ok, pointOfOrderId: id } = await raise(writer);
      expect(ok).toBe(true);
      expect(await shown()).toEqual([
        {
          id,
          userId: userKey(raiser),
          reason: 'Point of Order',
          raisedAt: expect.any(String),
          pending: true,
        },
      ]);

      expect(await writer.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'No sound' })).toEqual({ ok: true });
      expect(await shown()).toEqual([
        { id, userId: userKey(raiser), reason: 'No sound', raisedAt: expect.any(String) },
      ]);
      expect(meeting.queue.orderedIds).toEqual([]);
    });

    it('is raised complete if it comes with a reason', async () => {
      const { writer, shown } = await openMeeting();
      await raise(writer, 'No sound (EOM)');
      const [point] = (await shown())!;
      expect(point.reason).toBe('No sound');
      expect(point).not.toHaveProperty('pending');
    });

    it('refuses a second from anyone who has one up, a chair included, until it is taken down', async () => {
      const { chair, writer, shown } = await openMeeting();
      for (const client of [chair, writer]) {
        const { pointOfOrderId: id } = await raise(client, 'No sound');
        expect(await raise(client)).toEqual({
          ok: false,
          error: 'You already have a Point of Order up. Edit that one instead.',
        });
        expect(await send(client, 'pointOfOrder:remove', { id })).toBeNull();
        expect((await raise(client, 'No sound again')).ok).toBe(true);
      }
      expect((await shown())!.map((p) => p.reason)).toEqual(['No sound again', 'No sound again']);
    });

    it('lets only its raiser edit it, chairs not excepted', async () => {
      const { meeting, chair, writer, shown } = await openMeeting();
      const { pointOfOrderId: id } = await raise(writer, 'No sound');
      expect(await chair.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'Hacked' })).toEqual({
        ok: false,
        error: 'You can only edit your own Point of Order.',
      });
      expect((await shown())![0].reason).toBe('No sound');

      // As when a chair deals with it while its raiser is editing it.
      ctx.meetingManager.removePointOfOrder(meeting.id, id!);
      expect(await writer.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'Too late' })).toEqual({
        ok: false,
        error: 'Couldn’t do that, as the Point of Order is no longer up.',
      });
    });

    it('can be +1’d, and un-+1’d, by anyone but its raiser once it has a reason', async () => {
      const { chair, writer, watcher, shown } = await openMeeting();
      const { pointOfOrderId: id } = await raise(writer);
      expect(await send(watcher, 'pointOfOrder:support', { id, supported: true })).toMatch(/until it’s written/);

      await writer.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'No sound' });
      expect(await send(writer, 'pointOfOrder:support', { id, supported: true })).toMatch(/can’t \+1 your own/);
      expect(await send(watcher, 'pointOfOrder:support', { id, supported: true })).toBeNull();
      expect(await send(chair, 'pointOfOrder:support', { id, supported: true })).toBeNull();
      expect((await shown())![0].supporters).toEqual([userKey(bystander), CHAIR]);

      expect(await send(watcher, 'pointOfOrder:support', { id, supported: false })).toBeNull();
      expect((await shown())![0].supporters).toEqual([CHAIR]);

      await writer.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'No sound at all' });
      expect((await shown())![0]).not.toHaveProperty('supporters');
      expect(await send(chair, 'pointOfOrder:support', { id: 'nope', supported: true })).toMatch(/no longer up/);
    });

    it('is taken down by its raiser or a chair, and by nobody else', async () => {
      const { meeting, chair, writer, watcher, shown } = await openMeeting();
      const { pointOfOrderId: first } = await raise(writer, 'No sound');
      expect(await send(watcher, 'pointOfOrder:remove', { id: first })).toMatch(/Only chairs can/);
      expect(await shown()).toHaveLength(1);
      expect(await send(writer, 'pointOfOrder:remove', { id: first })).toBeNull();
      expect(await shown()).toBeUndefined();

      // A chair needn't wait for the reason, as they may have heard it.
      const { pointOfOrderId: second } = await raise(writer);
      expect(await send(chair, 'pointOfOrder:remove', { id: second })).toBeNull();
      expect(await shown()).toBeUndefined();

      // Another chair who deals with it at the same moment has nothing to be told.
      const { version } = meeting.operational;
      expect(await send(chair, 'pointOfOrder:remove', { id: second })).toBeNull();
      expect(meeting.operational.version).toBe(version);
    });

    it('can be raised only so often by each person, though one that is up can always be finished and reworded', async () => {
      const { chair, writer, watcher, shown } = await openMeeting();
      const tooOften = {
        ok: false,
        error: expect.stringMatching(/^You’re raising Points of Order too often\. Try again in \d+[ms]\.$/),
      };
      const raiseAndFinish = async () => {
        const { ok, pointOfOrderId } = await raise(writer);
        expect(ok).toBe(true);
        const id = pointOfOrderId!;
        expect(await writer.emitWithAck('pointOfOrder:edit', { id, reason: 'No sound' })).toEqual({ ok: true });
        return id;
      };
      for (let i = 1; i < RATE_LIMITS.pointsOfOrder.limit; i++) {
        // By a chair, as the raiser can send only so many messages of any kind.
        await send(chair, 'pointOfOrder:remove', { id: await raiseAndFinish() });
      }
      const id = await raiseAndFinish();

      expect(await writer.emitWithAck('pointOfOrder:edit', { id, reason: 'No video' })).toEqual({ ok: true });
      expect(await send(writer, 'pointOfOrder:remove', { id })).toBeNull();
      expect(await raise(writer)).toEqual(tooOften);
      expect(await raise(watcher, 'No slides')).toMatchObject({ ok: true });
      expect((await shown())!.map(({ reason }) => reason)).toEqual(['No slides']);

      // It is counted in each meeting apart, as that is where the changes are felt.
      const another = await joinMeeting(createRunningMeeting([TEST_USER]).id, raiser);
      expect(await raise(another)).toMatchObject({ ok: true });
    });

    it('can be reworded only so often by each person, though they can still raise and finish another', async () => {
      const { writer, watcher, shown } = await openMeeting();
      const tooOften = {
        ok: false,
        error: expect.stringMatching(/^You’re editing your Point of Order too often\. Try again in \d+[ms]\.$/),
      };
      const reword = (client: TypedClientSocket, id: string, reason: string) =>
        client.emitWithAck('pointOfOrder:edit', { id, reason });

      const { pointOfOrderId: first } = await raise(writer, 'No sound');
      // At half the rate that the limit on messages of any kind allows, so that it isn't reached first. Much
      // slower, and by this clock the client would have missed a ping for so long that it would disconnect.
      const pace = (2 * RATE_LIMITS.socketEvents.windowMs) / RATE_LIMITS.socketEvents.limit;
      const start = Date.now();
      const clock = vi.spyOn(Date, 'now');
      onTestFinished(() => clock.mockRestore());
      for (let i = 1; i <= RATE_LIMITS.pointOfOrderEdits.limit; i++) {
        clock.mockReturnValue(start + i * pace);
        expect(await reword(writer, first!, `No sound (${i})`)).toEqual({ ok: true });
      }
      expect(await reword(writer, first!, 'No video')).toEqual(tooOften);
      expect((await shown())!.map(({ reason }) => reason)).toEqual([
        `No sound (${RATE_LIMITS.pointOfOrderEdits.limit})`,
      ]);

      // Writing the reason of another is part of raising it, but rewording that is not.
      expect(await send(writer, 'pointOfOrder:remove', { id: first })).toBeNull();
      const { pointOfOrderId: second } = await raise(writer);
      expect(await reword(writer, second!, 'No video')).toEqual({ ok: true });
      expect(await reword(writer, second!, 'No slides')).toEqual(tooOften);

      const { pointOfOrderId: theirs } = await raise(watcher, 'No captions');
      expect(await reword(watcher, theirs!, 'No subtitles')).toEqual({ ok: true });
      expect((await shown())!.map(({ reason }) => reason)).toEqual(['No video', 'No subtitles']);

      // It is counted in each meeting apart, as raising them is.
      const another = await joinMeeting(createRunningMeeting([TEST_USER]).id, raiser);
      const { pointOfOrderId: elsewhere } = await raise(another, 'No sound');
      expect(await reword(another, elsewhere!, 'No video')).toEqual({ ok: true });
    });

    it('never waits for a meeting that has yet to start, or has concluded, or whose queue is closed', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Only item', []);
      const writer = await joinMeeting(meeting.id, raiser);
      const raiseAndWithdraw = async () => {
        const { ok, pointOfOrderId: id } = await raise(writer, 'No sound');
        expect(ok).toBe(true);
        await send(writer, 'pointOfOrder:remove', { id });
      };

      await raiseAndWithdraw();
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.setQueueClosed(meeting.id, true);
      await raiseAndWithdraw();
      for (let i = 0; i < MAX_QUEUE_ENTRIES; i++) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'T', i < MAX_QUEUE_ENTRIES_PER_USER ? raiser : TEST_USER);
      }
      await raiseAndWithdraw();
      expect(ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('concluded');
      await raiseAndWithdraw();
    });

    it('outlasts every change of speaker and agenda item, and leaves the floor and the log alone', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      for (const name of ['First', 'Second']) ctx.meetingManager.addAgendaItem(meeting.id, name, [TEST_USER]);
      const chair = await joinMeeting(meeting.id);
      const writer = await joinMeeting(meeting.id, raiser);
      // Of a chair's, as nobody else's shows it once the meeting has concluded.
      const { surrogate: seen } = await joinWithSurrogate(meeting.id);
      const advance = async () => {
        const { agendaItemId } = meeting.current;
        await chair.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: agendaItemId ?? null });
      };
      const nextSpeaker = () =>
        chair.emitWithAck('queue:next', { currentSpeakerEntryId: meeting.current.speaker?.id ?? null });
      const stillUp = async () => {
        await seen.waitForVersion(meeting.operational.version);
        expect(normalise(seen.state)).toEqual(normalise(meeting));
        expect(meeting.pointsOfOrder?.map((p) => p.reason)).toEqual(['No sound']);
      };

      await raise(writer, 'No sound');
      await advance(); // starts the meeting
      await stillUp();

      const before = structuredClone(meeting.current);
      const { pointOfOrderId: id } = await raise(chair, 'No video');
      await send(chair, 'pointOfOrder:remove', { id });
      expect(meeting.current).toEqual(before);

      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'A topic', TEST_USER);
      await nextSpeaker();
      await stillUp();
      await nextSpeaker();
      await stillUp();
      await advance();
      await stillUp();
      await advance(); // concludes it
      await stillUp();
      await chair.emitWithAck('agenda:add', { name: 'One more thing', presenters: [] });
      await stillUp();

      const log = JSON.stringify(ctx.meetingManager.getLog(meeting.id));
      expect(log).not.toContain('No sound');
      expect(log).not.toContain(userKey(raiser));
    });

    describe('when its raiser gives up on writing it', () => {
      it('is taken down', async () => {
        const { writer, shown } = await openMeeting();
        const { pointOfOrderId: id } = await raise(writer);
        expect(await send(writer, 'pointOfOrder:abandon', { id })).toBeNull();
        expect(await shown()).toBeUndefined();
        // Being told twice is harmless.
        expect(await send(writer, 'pointOfOrder:abandon', { id })).toBeNull();
      });

      it('stays up if the server took the reason first', async () => {
        const { writer, shown } = await openMeeting();
        const { pointOfOrderId: id } = await raise(writer);
        // They cancel before the answer to the save has reached them.
        writer.emit('pointOfOrder:edit', { id: id!, reason: 'No sound' });
        expect(await send(writer, 'pointOfOrder:abandon', { id })).toBeNull();
        expect(await shown()).toMatchObject([{ id, reason: 'No sound' }]);
      });

      it('is up to nobody else, chairs included', async () => {
        const { chair, writer, shown } = await openMeeting();
        const { pointOfOrderId: id } = await raise(writer);
        expect(await send(chair, 'pointOfOrder:abandon', { id })).toBe('You can only cancel your own Point of Order.');
        expect(await shown()).toMatchObject([{ id, pending: true }]);
      });
    });

    describe('when its raiser’s connection goes', () => {
      it('waits for its reason, marked for everyone else until they are back', async () => {
        const { meeting, writer, shown } = await openMeeting();
        const { pointOfOrderId: id } = await raise(writer);
        expect((await shown())![0]).not.toHaveProperty('disconnected');
        writer.disconnect();
        await vi.waitFor(async () =>
          expect(await shown()).toMatchObject([{ id, userId: userKey(raiser), pending: true, disconnected: true }]),
        );

        const back = await joinMeeting(meeting.id, raiser);
        expect(await shown()).toMatchObject([{ id, pending: true }]);
        expect((await shown())![0]).not.toHaveProperty('disconnected');
        expect(await back.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'No sound' })).toEqual({ ok: true });
        expect((await shown())![0]).toEqual({
          id,
          userId: userKey(raiser),
          reason: 'No sound',
          raisedAt: expect.any(String),
        });
      });

      it('is left as it is if its reason was written', async () => {
        const { meeting, writer } = await openMeeting();
        const { pointOfOrderId: id } = await raise(writer);
        await writer.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'No sound' });
        const { version } = meeting.operational;
        writer.disconnect();
        await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(2));
        expect(meeting.operational.version).toBe(version);
        expect(meeting.pointsOfOrder![0].reason).toBe('No sound');
      });

      it('isn’t marked while they have another', async () => {
        const { meeting, writer } = await openMeeting();
        const otherPage = await joinMeeting(meeting.id, raiser);
        await raise(writer);
        writer.disconnect();
        await vi.waitFor(() => expect(getActiveConnectionCount(meeting.id)).toBe(3));
        expect(meeting.pointsOfOrder![0].pending).toBe(true);
        expect(meeting.pointsOfOrder![0]).not.toHaveProperty('disconnected');

        otherPage.disconnect();
        await vi.waitFor(() => expect(meeting.pointsOfOrder![0].disconnected).toBe(true));
      });
    });

    // By then, most people are reading the minutes, and nobody is there to deal
    // with one, so it is for the chairs to find, and whoever raised it.
    describe('once the meeting has concluded', () => {
      const anotherChair = githubUser({ id: 44, login: 'second', name: 'Second Chair', organisation: '' });

      /** Open a meeting as `openMeeting` does, with what each person's page has been sent of it. */
      async function openWithPages() {
        const meeting = createRunningMeeting([TEST_USER, anotherChair]);
        const chair = await joinMeeting(meeting.id);
        const pages = {
          chair: await joinWithSurrogate(meeting.id, anotherChair),
          raiser: await joinWithSurrogate(meeting.id, raiser),
          reader: await joinWithSurrogate(meeting.id, bystander),
        };
        const received: unknown[] = [];
        pages.reader.socket.onAny((event, ...args) => received.push([event, ...args]));

        /** The reasons that each page shows, once it has every change so far. */
        const shown = async () => {
          const reasons: Record<string, string[] | undefined> = {};
          for (const [who, { surrogate }] of Object.entries(pages)) {
            await surrogate.waitForVersion(meeting.operational.version);
            reasons[who] = surrogate.state!.pointsOfOrder?.map((point) => point.reason);
          }
          return reasons;
        };
        const conclude = async () => {
          const currentAgendaItemId = meeting.current.agendaItemId!;
          expect(await chair.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId })).toEqual({ ok: true });
        };
        return { meeting, chair, pages, shown, conclude, received };
      }

      it('is shown only to the chairs and whoever raised it', async () => {
        const { meeting, pages, shown, conclude, received } = await openWithPages();
        await conclude();
        const { pointOfOrderId: id } = await raise(pages.raiser.socket);
        expect(await shown()).toEqual({ chair: ['Point of Order'], raiser: ['Point of Order'], reader: undefined });

        await pages.raiser.socket.emitWithAck('pointOfOrder:edit', { id: id!, reason: 'Item 1 did advance' });
        expect(await shown()).toEqual({
          chair: ['Item 1 did advance'],
          raiser: ['Item 1 did advance'],
          reader: undefined,
        });
        expect(await send(pages.chair.socket, 'pointOfOrder:support', { id: id!, supported: true })).toBeNull();
        await shown();
        expect(pages.raiser.surrogate.state!.pointsOfOrder![0].supporters).toEqual([userKey(anotherChair)]);

        // A page opened since has no more than one that was open already.
        const late = await joinWithSurrogate(meeting.id, bystander);
        expect(late.surrogate.state).not.toHaveProperty('pointsOfOrder');

        expect(await send(pages.chair.socket, 'pointOfOrder:remove', { id: id! })).toBeNull();
        expect(await shown()).toEqual({ chair: undefined, raiser: undefined, reader: undefined });

        // Not only are they not shown it: their page was never told.
        expect(JSON.stringify(received)).not.toContain(id!);
        expect(JSON.stringify(received)).not.toContain('Item 1 did advance');
      });

      it('keeps every other page in step, down to when the meeting last changed', async () => {
        const { meeting, pages, shown, conclude } = await openWithPages();
        await conclude();
        await shown();
        const before = pages.reader.surrogate.state!.operational.lastActivityTime;
        await new Promise((resolve) => setTimeout(resolve, 2));
        await raise(pages.raiser.socket, 'Item 1 did advance');
        await shown();

        // The Log gives the day that the meeting will be deleted, which this puts off.
        const { operational } = pages.reader.surrogate.state!;
        expect(operational.lastActivityTime).not.toBe(before);
        expect(operational.lastActivityTime).toBe(meeting.operational.lastActivityTime);
        expect(pages.reader.surrogate.resyncRequestCount).toBe(0);
      });

      it('goes from everybody else’s page as the meeting concludes, and returns if an item is added', async () => {
        const { chair, pages, shown, conclude } = await openWithPages();
        await raise(pages.raiser.socket, 'No sound');
        const toAll = { chair: ['No sound'], raiser: ['No sound'], reader: ['No sound'] };
        expect(await shown()).toEqual(toAll);

        // Never in a concluded meeting on the reader's page, which would say
        // that only the chairs see it. Nor is the whole meeting sent again,
        // which would take away the results of a poll that closed with it.
        const { events } = pages.reader.surrogate;
        let seen = events.length;
        await conclude();
        expect(await shown()).toEqual({ ...toAll, reader: undefined });
        expect(events.slice(seen).map(({ event }) => event)).toEqual(['pointsOfOrder:visible', 'agenda:advanced']);

        seen = events.length;
        await chair.emitWithAck('agenda:add', { name: 'One more thing', presenters: [] });
        expect(await shown()).toEqual(toAll);
        expect(events.slice(seen).map(({ event }) => event)).toEqual(['agenda:added', 'pointsOfOrder:visible']);

        seen = events.length;
        await chair.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: null });
        expect(await shown()).toEqual(toAll);
        expect(events.slice(seen).map(({ event }) => event)).toEqual(['agenda:advanced']);
      });

      it('sends nothing more as the meeting concludes with none up', async () => {
        const { meeting, pages, shown, conclude } = await openWithPages();
        await shown();
        const { version } = meeting.operational;
        await conclude();
        await shown();
        expect(meeting.operational.version).toBe(version + 1);
        expect(pages.reader.surrogate.state).not.toHaveProperty('pointsOfOrder');
      });

      it('is shown to whoever becomes a chair, until they stop being one', async () => {
        const { chair, pages, conclude } = await openWithPages();
        await conclude();
        await raise(pages.raiser.socket, 'Item 1 did advance');
        const { provider, accountId, handle = '' } = bystander;

        let resent = waitForEvent<MeetingState>(pages.reader.socket, 'state');
        chair.emit('meeting:addChair', { user: { handle } });
        expect((await resent).pointsOfOrder?.map((point) => point.reason)).toEqual(['Item 1 did advance']);

        resent = waitForEvent<MeetingState>(pages.reader.socket, 'state');
        chair.emit('meeting:removeChair', { provider, accountId });
        expect(await resent).not.toHaveProperty('pointsOfOrder');
      });

      it('is sent to nobody else with a broadcast of the whole meeting', async () => {
        const { meeting, pages, shown, conclude } = await openWithPages();
        await conclude();
        await raise(pages.raiser.socket, 'Item 1 did advance');
        await shown();

        const toChair = waitForEvent<MeetingState>(pages.chair.socket, 'state');
        const toReader = waitForEvent<MeetingState>(pages.reader.socket, 'state');
        emitFullState(ctx.io, ctx.meetingManager, meeting.id, ctx.appSettings);
        expect((await toChair).pointsOfOrder).toHaveLength(1);
        expect(await toReader).not.toHaveProperty('pointsOfOrder');
      });

      it('can’t be +1’d by anyone who isn’t shown it', async () => {
        const { meeting, pages, conclude } = await openWithPages();
        const { pointOfOrderId: id } = await raise(pages.raiser.socket, 'No sound');
        await conclude();
        // As a press just as the meeting concludes would be.
        expect(await send(pages.reader.socket, 'pointOfOrder:support', { id: id!, supported: true })).toMatch(
          /no longer up/,
        );
        expect(meeting.pointsOfOrder![0]).not.toHaveProperty('supporters');
      });

      it('is marked for the chairs alone when its raiser’s connection goes', async () => {
        const { meeting, pages, conclude } = await openWithPages();
        await conclude();
        await raise(pages.raiser.socket);
        pages.raiser.socket.disconnect();
        await vi.waitFor(() =>
          expect(pages.chair.surrogate.state!.pointsOfOrder).toMatchObject([{ pending: true, disconnected: true }]),
        );
        await pages.reader.surrogate.waitForVersion(meeting.operational.version);
        expect(pages.reader.surrogate.state).not.toHaveProperty('pointsOfOrder');
      });
    });
  });

  describe('poll requests are cleared when the agenda advances', () => {
    it('drops pending requests on meeting:nextAgendaItem', async () => {
      const requester = githubUser({ id: 42, login: 'asker', name: 'Asker', organisation: '' });
      const meeting = ctx.meetingManager.create([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', []);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.requestPoll(meeting.id, samplePollOptions, requester, undefined, true);
      const client = await joinMeeting(meeting.id);

      const p = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state = await p;
      expect(state.current.agendaItemId).toBeDefined();
      expect(state.pollRequests).toBeUndefined();
    });
  });

  // -- Meeting flow events --

  describe('meeting:nextAgendaItem', () => {
    it('starts the meeting and broadcasts updated state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First topic', [owner]);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state = await statePromise;

      expect(state.agenda.find((i) => i.id === state.current.agendaItemId)?.name).toBe('First topic');
      const speaker = state.current.speaker!;
      expect(state.users[speaker.userId].handle).toBe('testuser');
      expect(speaker.topic).toBe('Introducing: First topic');
      expect(speaker.source).toBe('agenda');
    });

    it('advances to the next agenda item', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state1 = await statePromise;

      // Advance to second — use the currentAgendaItemId from the state we just received
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state1.current.agendaItemId ?? null }, () => {});
      const state2 = await statePromise;

      expect(state2.agenda.find((i) => i.id === state2.current.agendaItemId)?.name).toBe('Second');
    });

    it('rejects from non-chair via ack', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const ackPromise = new Promise<any>((resolve) => {
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/only chairs/i);
    });

    it('concludes the meeting when advancing past the final item (records conclusion, clears current)', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Only item', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start (first item)
      let ackPromise = new Promise<any>((resolve) => {
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, resolve);
      });
      const startResponse = await ackPromise;
      expect(startResponse.ok).toBe(true);

      // Wait for the state broadcast so we have the new agenda item
      await new Promise((r) => setTimeout(r, 50));
      const currentMeeting = ctx.meetingManager.get(meeting.id)!;
      const currentItemId = currentMeeting.current.agendaItemId;

      // Advance past the end with a conclusion — should succeed and
      // transition the meeting into the past-final state.
      ackPromise = new Promise<any>((resolve) => {
        client.emit(
          'meeting:nextAgendaItem',
          { currentAgendaItemId: currentMeeting.current.agendaItemId ?? null, conclusion: 'wrapped up the discussion' },
          resolve,
        );
      });
      const response = await ackPromise;

      expect(response.ok).toBe(true);
      // Server state: past-final.
      const finalMeeting = ctx.meetingManager.get(meeting.id)!;
      expect(finalMeeting.current.agendaItemId).toBeUndefined();
      expect(finalMeeting.current.startedAt).toBeDefined();
      // Outgoing item received its conclusion and a realised duration.
      const outgoing = finalMeeting.agenda.find((e) => e.id === currentItemId);
      expect(outgoing && 'conclusion' in outgoing && outgoing.conclusion).toBe('wrapped up the discussion');
      // The agenda-item-finished log entry carries the conclusion.
      const log = ctx.meetingManager.getLog(meeting.id);
      const finishedEntry = log.find((entry) => entry.type === 'agenda-item-finished');
      expect(finishedEntry && 'conclusion' in finishedEntry && finishedEntry.conclusion).toBe(
        'wrapped up the discussion',
      );
    });

    it('returns error via ack when no items have ever been added (none branch)', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);

      const ackPromise = new Promise<any>((resolve) => {
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/as its agenda is empty/);
    });

    it('accepts advancement after unrelated mutations (queue add)', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      const state1 = await statePromise;

      // Make an unrelated mutation — add a queue entry (bumps version but
      // doesn't change the current agenda item)
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Discussion', owner);

      // Advance with the precondition from state1 — should succeed because
      // the current agenda item hasn't changed
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state1.current.agendaItemId ?? null }, () => {});
      const state2 = await statePromise;

      expect(state2.agenda.find((i) => i.id === state2.current.agendaItemId)?.name).toBe('Second');
    });

    it('refuses to start a meeting that has concluded, and sends its state', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Only item', [owner]);
      const client = await joinMeeting(meeting.id);
      // The meeting starts and ends before this chair's browser hears of either.
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);

      const statePromise = waitForEvent<MeetingState>(client, 'state');
      const response = await new Promise<any>((resolve) => {
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, resolve);
      });

      expect(response).toEqual({ ok: false, error: 'Couldn’t start the meeting, as it has already concluded.' });
      expect((await statePromise).current.startedAt).toBeDefined();
      expect(meeting.current.agendaItemId).toBeUndefined();
    });

    it('lets only the first of 2 chairs resume a paused meeting, and nobody queue until then', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addSession(meeting.id, 'Morning', 60);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addSession(meeting.id, 'Afternoon', 60);
      const second = ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner])!;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Third', [owner]);
      const client = await joinMeeting(meeting.id);
      const otherChair = await joinMeeting(meeting.id);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.current.paused).toBeDefined();

      const refused = await client.emitWithAck('queue:add', { type: 'topic', topic: 'Over lunch' });
      expect(refused).toMatchObject({ ok: false, error: 'The meeting is paused.' });

      const responses = await Promise.all(
        [client, otherChair].map((chair) => chair.emitWithAck('meeting:nextAgendaItem', { currentAgendaItemId: null })),
      );
      expect(responses.map(({ ok }) => ok).sort()).toEqual([false, true]);
      expect(responses.find(({ ok }) => !ok)?.error).toBe('Couldn’t advance the agenda, as another chair just did.');
      expect(meeting.current.agendaItemId).toBe(second.id);
    });

    it('rejects when another chair already advanced the agenda item', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Third', [owner]);

      const client = await joinMeeting(meeting.id);

      // Both chairs see no current agenda item (meeting not started)
      const staleItemId = meeting.current.agendaItemId ?? null;

      // Chair A starts the meeting (server-side, simulating the first concurrent click)
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);

      // Chair B tries to start with the stale precondition (null)
      const received: string[] = [];
      client.onAny((event: string) => received.push(event));
      const ackPromise = new Promise<any>((resolve) => {
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId: staleItemId }, resolve);
      });
      const response = await ackPromise;

      expect(response.ok).toBe(false);
      expect(response.error).toMatch(/another chair/i);
      expect(received).not.toContain('state');
      // Should still be on First (Chair A's advance), not skipped to Second
      const updated = ctx.meetingManager.get(meeting.id)!;
      expect(updated.agenda.find((i) => i.id === updated.current.agendaItemId)?.name).toBe('First');
    });

    it("records each started item's id on its agenda-item-started log entry", async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      const first = ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner])!;
      const second = ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner])!;

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      await statePromise;
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: first.id }, () => {});
      await statePromise;

      const startedIds = ctx.meetingManager
        .getLog(meeting.id)
        .flatMap((e) => (e.type === 'agenda-item-started' ? [e.itemId] : []));
      expect(startedIds).toEqual([first.id, second.id]);
    });

    it('refuses the whole step when the continuation has nowhere to go', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const client = await joinMeeting(meeting.id);
      const currentAgendaItemId = meeting.current.agendaItemId!;

      const ack = await new Promise<AdvanceResponse>((resolve) =>
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId, continuation: { afterId: 'gone' } }, resolve),
      );
      expect(ack).toEqual({ ok: false, error: expect.stringContaining('agenda just changed') });
      expect(meeting.current.agendaItemId).toBe(currentAgendaItemId);
    });

    it('refuses the whole step when the item chosen to come next has gone', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const client = await joinMeeting(meeting.id);
      const currentAgendaItemId = meeting.current.agendaItemId!;

      const ack = await new Promise<AdvanceResponse>((resolve) =>
        client.emit('meeting:nextAgendaItem', { currentAgendaItemId, nextItemId: 'gone' }, resolve),
      );
      expect(ack).toEqual({ ok: false, error: expect.stringContaining('Check what comes next') });
      expect(meeting.current.agendaItemId).toBe(currentAgendaItemId);
    });

    it('refuses to add a continuation once the meeting is full, but still advances without one', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const second = ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [])!;
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);
      const step = { currentAgendaItemId: meeting.current.agendaItemId! };
      const advance = (payload: object) =>
        new Promise<AdvanceResponse>((resolve) =>
          client.emit('meeting:nextAgendaItem', { ...step, ...payload }, resolve),
        );

      expect(await advance({ continuation: { afterId: second.id } })).toEqual({
        ok: false,
        error: expect.stringMatching(/reached its size limit/),
      });
      expect(await advance({})).toEqual({ ok: true });
      expect(meeting.current.agendaItemId).toBe(second.id);
    });

    it("replaces the completed item's duration with the exact elapsed time", async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      // Seed an obviously-wrong duration so we can verify it was overwritten,
      // not merely left alone.
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner], 999);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting (advance to First).
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state1 = await statePromise;
      const firstId = state1.current.agendaItemId!;

      // Let a handful of ms elapse so the realised duration is positive
      // rather than a same-millisecond collision.
      await new Promise((r) => setTimeout(r, 20));

      // Advance to Second — this completes First.
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: firstId }, () => {});
      const state2 = await statePromise;

      const first = asItem(state2.agenda.find((i) => i.id === firstId));
      // Pin to the log's duration: the item stores the same unrounded
      // milliseconds, so sums over completed items stay exact.
      const log = ctx.meetingManager.getLog(meeting.id);
      const finished = log.find(
        (e): e is Extract<typeof e, { type: 'agenda-item-finished' }> =>
          e.type === 'agenda-item-finished' && e.itemName === 'First',
      )!;
      expect(finished.duration).toBeGreaterThan(0);
      expect(first.durationMs).toBe(finished.duration);
      // And specifically: the old 999-minute estimate was clobbered.
      expect(first.durationMs).toBeLessThan(MS_PER_MINUTE);
    });

    it("sets a duration on completion even if the item didn't have one", async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      // No duration on First.
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state1 = await statePromise;
      const firstId = state1.current.agendaItemId!;
      expect(asItem(state1.agenda.find((i) => i.id === firstId)).durationMs).toBeUndefined();

      // Same reason as above — ensure a positive elapsed duration.
      await new Promise((r) => setTimeout(r, 20));

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: firstId }, () => {});
      const state2 = await statePromise;

      const first = asItem(state2.agenda.find((i) => i.id === firstId));
      expect(first.durationMs).toBeGreaterThan(0);
    });
  });

  // -- Meeting log tests --

  describe('meeting log', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    it('logs meeting-started and agenda-item-started on first agenda advancement', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First Item', [owner]);

      const client = await joinMeeting(meeting.id);
      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      const log = ctx.meetingManager.getLog(meeting.id);
      expect(log).toHaveLength(2);
      expect(log[0].type).toBe('meeting-started');
      expect(log[1].type).toBe('agenda-item-started');
      expect(log[1].type === 'agenda-item-started' && log[1].itemName).toBe('First Item');
    });

    it('logs agenda-item-finished when advancing to the next item', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First Item', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second Item', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting (advance to first item)
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state = await statePromise;

      // Advance to second item
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Should have: meeting-started, item-started(First), topic-discussed (intro), item-finished(First), item-started(Second)
      const log = ctx.meetingManager.getLog(meeting.id);
      const finished = log.find((e) => e.type === 'agenda-item-finished');
      expect(finished).toBeDefined();
      expect(finished!.type === 'agenda-item-finished' && finished!.itemName).toBe('First Item');
      expect(finished!.type === 'agenda-item-finished' && finished!.duration).toBeGreaterThanOrEqual(0);
      expect(finished!.type === 'agenda-item-finished' && finished!.participantIds).toHaveLength(1);

      const secondStarted = log.filter((e) => e.type === 'agenda-item-started');
      expect(secondStarted).toHaveLength(2);
    });

    it('groups speakers under topic-discussed entries', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Add a new topic to the queue and advance
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'My topic' });
      let state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      // The introductory topic group should be finalised in the log
      const topicEntries = ctx.meetingManager.getLog(meeting.id).filter((e) => e.type === 'topic-discussed');
      expect(topicEntries).toHaveLength(1);
      expect(topicEntries[0].type === 'topic-discussed' && topicEntries[0].speakers).toHaveLength(1);

      // The new topic should be in currentTopicSpeakers (not yet finalised)
      expect(state.current.topicSpeakers).toHaveLength(1);
      expect(state.current.topicSpeakers[0].topic).toBe('My topic');
    });

    it("records an EOM entry's flag on its speaker turn", async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: '+1 for Stage 1 (EOM)' });
      let state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      expect(state.current.topicSpeakers).toHaveLength(1);
      expect(state.current.topicSpeakers[0]).toMatchObject({ topic: '+1 for Stage 1', eom: true });
    });

    it("records an EOM entry's +1s on its speaker turn and in the log", async () => {
      const supporter = githubUser({ id: 2, login: 'supporter', name: 'Supporter', organisation: '' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: '+1 for Stage 1 (EOM)' });
      let state = await statePromise;
      ctx.meetingManager.setQueueEntrySupport(meeting.id, state.queue.orderedIds[0], supporter, true);

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      expect(state.current.topicSpeakers[0].supporters).toEqual([userKey(supporter)]);

      // Advancing to the next topic finalises the EOM topic's group into the log.
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'Next topic' });
      state = await statePromise;
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      await statePromise;

      const logged = ctx.meetingManager.getLog(meeting.id).filter((e) => e.type === 'topic-discussed');
      expect(logged.at(-1)).toMatchObject({
        speakers: [{ topic: '+1 for Stage 1', supporters: [userKey(supporter)] }],
      });
    });

    it('nests replies under the current topic group', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting — intro speaker is current, no current.topic yet
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Queue a topic and advance to it so current.topic is populated
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'My topic' });
      let state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      const topicSpeakerId = state.current.topic!.speakerId;

      // Add a reply against the live current.topic and advance to it
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'reply', topic: 'My reply', currentTopicSpeakerId: topicSpeakerId });
      state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:next', { currentSpeakerEntryId: state.current.speaker?.id ?? null }, () => {});
      state = await statePromise;

      // Reply should be in the same topic group as the topic (not finalised yet)
      expect(state.current.topicSpeakers).toHaveLength(2);
      expect(state.current.topicSpeakers[0].type).toBe('topic');
      expect(state.current.topicSpeakers[1].type).toBe('reply');
      expect(state.current.topicSpeakers[1].topic).toBe('My reply');
    });

    it('logs poll-ran entry when a poll is stopped', async () => {
      const meeting = createRunningMeeting([owner]);

      const client = await joinMeeting(meeting.id);

      // Start a poll
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:start', {
        options: [
          { emoji: '👍', label: 'Yes' },
          { emoji: '👎', label: 'No' },
        ],
      });
      const state = await statePromise;

      // React to an option
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:react', { optionId: state.poll!.options[0].id, reacted: true });
      await statePromise;

      // Stop the poll
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('poll:stop');
      await statePromise;

      const pollEntry = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'poll-ran');
      expect(pollEntry).toBeDefined();
      if (pollEntry?.type === 'poll-ran') {
        expect(pollEntry.totalVoters).toBe(1);
        expect(pollEntry.results).toHaveLength(2);
        expect(pollEntry.duration).toBeGreaterThanOrEqual(0);
      }
    });

    it('includes remaining queue in agenda-item-finished when queue is non-empty', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Add entries to the queue
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'Leftover topic' });
      const state = await statePromise;

      // Advance to next agenda item (leaving the queue non-empty)
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      await statePromise;

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      expect(finished).toBeDefined();
      if (finished?.type === 'agenda-item-finished') {
        expect(finished.remainingQueue).toBeDefined();
        expect(finished.remainingQueue).toContain('Leftover topic');
        expect(finished.remainingQueue).toContain('testuser');
      }
    });

    it('writes the EOM marker back into remainingQueue', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: '<end> Leftover support </end>' });
      const state = await statePromise;

      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      await statePromise;

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      expect(finished?.type === 'agenda-item-finished' && finished.remainingQueue).toBe(
        'New Topic: Leftover support (EOM) (testuser)',
      );
    });

    it('serialises a handle-less author in remainingQueue as the full provider key', async () => {
      // Parity with the client's "Copy queue": a handle-less author (Google/
      // Microsoft/ORCID) must be written as the full `provider:accountId` key,
      // not the bare accountId — so the log text round-trips through "Restore
      // queue" (the colon routes `resolveUserRef` down the key path).
      const meeting = ctx.meetingManager.create([owner]);
      const googleAuthor = googleUser({ sub: '110169484476', name: 'Ada Lovelace', email: 'ada@example.com' });
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [googleAuthor]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      await statePromise;

      // Chair restores a queue entry on behalf of the handle-less Google author.
      await restoreQueue(client, [{ type: 'topic', topic: 'Ada topic', asUsername: 'google:110169484476' }]);
      const state = ctx.meetingManager.get(meeting.id)!;

      // Advance, leaving the queue non-empty so it gets serialised.
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      await statePromise;

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      expect(finished?.type).toBe('agenda-item-finished');
      if (finished?.type === 'agenda-item-finished') {
        expect(finished.remainingQueue).toContain('(google:110169484476)');
      }
    });

    it('does not include remainingQueue when queue is empty at advancement', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      const state = await statePromise;

      // Advance to next item with empty queue
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      await statePromise;

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      expect(finished).toBeDefined();
      if (finished?.type === 'agenda-item-finished') {
        expect(finished.remainingQueue).toBeUndefined();
      }
    });

    it('persists conclusion onto outgoing item and embeds it in the finished log entry', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start meeting (no outgoing item yet — conclusion is ignored on this hop)
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit(
        'meeting:nextAgendaItem',
        { currentAgendaItemId: null, conclusion: 'ignored — nothing to conclude' },
        () => {},
      );
      let state = await statePromise;

      // Advance past First with a conclusion
      const firstId = state.current.agendaItemId!;
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: firstId, conclusion: '  Decided X.  ' }, () => {});
      state = await statePromise;

      // Conclusion is trimmed and stored on the agenda item
      const firstItem = state.agenda.find(
        (e): e is import('@tcq/shared').AgendaItem => e.kind === 'item' && e.id === firstId,
      );
      expect(firstItem?.conclusion).toBe('Decided X.');

      // Conclusion is embedded in the snapshot log entry
      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      expect(finished).toBeDefined();
      if (finished?.type === 'agenda-item-finished') {
        expect(finished.conclusion).toBe('Decided X.');
      }
    });

    it('clears the conclusion when the chair submits a blank value', async () => {
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Third', [owner]);

      // Pre-seed a conclusion as if a previous advancement set one (e.g. revisit case).
      const m = ctx.meetingManager.get(meeting.id)!;
      const firstAgendaItem = m.agenda.find((e): e is import('@tcq/shared').AgendaItem => e.kind === 'item');
      firstAgendaItem!.conclusion = 'old conclusion';

      const client = await joinMeeting(meeting.id);

      // Start
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      let state = await statePromise;

      const firstId = state.current.agendaItemId!;

      // Advance past First with an empty conclusion (chair cleared the textarea).
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: firstId, conclusion: '   ' }, () => {});
      state = await statePromise;

      const firstItem = state.agenda.find(
        (e): e is import('@tcq/shared').AgendaItem => e.kind === 'item' && e.id === firstId,
      );
      expect(firstItem?.conclusion).toBeUndefined();

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      if (finished?.type === 'agenda-item-finished') {
        expect(finished.conclusion).toBeUndefined();
      }
    });
  });

  describe('conclusion:edit', () => {
    const observer = githubUser({ id: 2, login: 'observer', name: '', organisation: '' });

    it('sends everyone the log entry that records it, then the agenda item it changes', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      const client = await joinMeeting(meeting.id);
      const watching = await joinWithSurrogate(meeting.id, observer);
      const received: [string, unknown][] = [];
      watching.socket.onAny((event: string, payload: unknown) => received.push([event, payload]));

      const edited = waitForEvent(watching.socket, 'conclusion:edited');
      const answer = await client.emitWithAck('conclusion:edit', {
        finishedId,
        latestId: finishedId,
        conclusion: '  Freeze in July ',
      });
      expect(answer).toEqual({ ok: true });
      await edited;

      const entry = ctx.meetingManager.getLog(meeting.id).at(-1)!;
      expect(entry).toMatchObject({
        type: 'conclusion-edited',
        finishedId,
        chairId: CHAIR,
        conclusion: 'Freeze in July',
      });
      expect(received).toEqual([
        ['log:appended', { afterId: expect.any(String), entries: [entry] }],
        ['conclusion:edited', expect.objectContaining({ entry: meeting.agenda[0] })],
      ]);
      expect(asItem(meeting.agenda[0]).conclusion).toBe('Freeze in July');
      expect(normalise(watching.surrogate.state)).toEqual(normalise(meeting));
    });

    describe('from somebody who isn’t a chair', () => {
      const presenter = githubUser({ id: 3, login: 'presenter', name: 'Presenter', organisation: '' });
      const copresenter = githubUser({ id: 4, login: 'copresenter', name: 'Co-presenter', organisation: '' });
      const NOT_ALLOWED = { ok: false, error: 'Only chairs or the item’s presenters can edit its conclusion.' };
      let meeting: MeetingState;
      /** The log entry that ended the first item, which `presenter` and `copresenter` presented. */
      let finishedId: string;

      // The second item, which is current, is the observer's.
      beforeEach(() => {
        const { meetingManager } = ctx;
        meeting = meetingManager.create([TEST_USER]);
        meetingManager.addAgendaItem(meeting.id, 'First', [presenter, copresenter]);
        meetingManager.addAgendaItem(meeting.id, 'Second', [observer]);
        meetingManager.nextAgendaItem(meeting.id, CHAIR);
        finishedId = finishCurrentItem(meetingManager, meeting.id, 'Freeze in June');
      });

      /** Join as `user`, and send an edit that follows the latest version of the conclusion. */
      async function editAs(user: User, conclusion: string) {
        const client = await joinMeeting(meeting.id, user);
        const latestId = ctx.meetingManager
          .getLog(meeting.id)
          .filter((entry) => entry.type === 'conclusion-edited')
          .at(-1)?.id;
        return client.emitWithAck('conclusion:edit', { finishedId, latestId: latestId ?? finishedId, conclusion });
      }

      it('is accepted from any of the item’s presenters, and recorded as theirs', async () => {
        for (const [user, conclusion] of [
          [presenter, 'Freeze in July'],
          [copresenter, 'Freeze in August'],
        ] as const) {
          expect(await editAs(user, conclusion)).toEqual({ ok: true });
          expect(ctx.meetingManager.getLog(meeting.id).at(-1)).toMatchObject({
            type: 'conclusion-edited',
            chairId: userKey(user),
            conclusion,
          });
          expect(asItem(meeting.agenda[0]).conclusion).toBe(conclusion);
        }
      });

      it('is refused from the presenter of another item, and for an item the log doesn’t have', async () => {
        expect(await editAs(observer, 'Freeze in July')).toEqual(NOT_ALLOWED);
        expect(asItem(meeting.agenda[0]).conclusion).toBe('Freeze in June');

        finishedId = 'no-such-entry';
        expect(await editAs(presenter, 'Freeze in July')).toEqual(NOT_ALLOWED);
      });

      it('goes by the presenters that the agenda gives now, whoever the item started with', async () => {
        ctx.meetingManager.editAgendaItem(meeting.id, meeting.agenda[0].id, { presenters: [copresenter, observer] });
        expect(await editAs(presenter, 'Freeze in July')).toEqual(NOT_ALLOWED);
        expect(await editAs(observer, 'Freeze in August')).toEqual({ ok: true });
      });

      it('goes by those it started with once it has left the agenda', async () => {
        ctx.meetingManager.deleteAgendaItem(meeting.id, meeting.agenda[0].id);
        expect(await editAs(observer, 'Freeze in July')).toEqual(NOT_ALLOWED);
        expect(await editAs(presenter, 'Freeze in August')).toEqual({ ok: true });
      });
    });

    it('is saved straight away, so that a restart can’t leave the agenda behind the log', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      const client = await joinMeeting(meeting.id);
      const save = vi.spyOn(ctx.meetingManager, 'syncOne');
      await client.emitWithAck('conclusion:edit', { finishedId, latestId: finishedId, conclusion: 'Freeze in July' });
      expect(save).toHaveBeenCalledExactlyOnceWith(meeting.id);
    });

    it('tells everyone when it happened, though only the log changes once the item has left the agenda', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      ctx.meetingManager.deleteAgendaItem(meeting.id, meeting.agenda[0].id);
      const client = await joinMeeting(meeting.id);
      const watching = await joinWithSurrogate(meeting.id, observer);
      const before = new Date(0).toISOString();
      meeting.operational.lastActivityTime = before;
      const agenda = structuredClone(meeting.agenda);

      const appended = waitForEvent<{ entries: LogEntry[] }>(watching.socket, 'log:appended');
      const edited = waitForEvent<ConclusionEditedDelta>(watching.socket, 'conclusion:edited');
      await client.emitWithAck('conclusion:edit', { finishedId, latestId: finishedId, conclusion: 'Freeze in July' });
      expect((await appended).entries).toMatchObject([{ type: 'conclusion-edited', conclusion: 'Freeze in July' }]);
      const delta = await edited;
      expect(delta.entry).toBeUndefined();
      expect(meeting.agenda).toEqual(agenda);
      expect(meeting.operational.lastActivityTime).not.toBe(before);
      expect(delta.lastActivityTime).toBe(meeting.operational.lastActivityTime);
      expect(normalise(watching.surrogate.state)).toEqual(normalise(meeting));
    });

    it('is refused if another chair’s change hasn’t been seen', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      const client = await joinMeeting(meeting.id);
      const edit = (conclusion: string) =>
        client.emitWithAck('conclusion:edit', { finishedId, latestId: finishedId, conclusion });
      expect(await edit('Freeze in July')).toEqual({ ok: true });
      expect(await edit('Freeze in August')).toEqual({
        ok: false,
        error: expect.stringMatching(/just changed the conclusion/),
      });
      expect(asItem(meeting.agenda[0]).conclusion).toBe('Freeze in July');
    });

    it('can empty a conclusion once the meeting is full, but not reword it', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);
      const edit = (conclusion: string) =>
        client.emitWithAck('conclusion:edit', { finishedId, latestId: finishedId, conclusion });
      expect(await edit('Freeze in July')).toEqual({ ok: false, error: expect.stringMatching(/size limit/) });
      expect(await edit('  ')).toEqual({ ok: true });
      expect(asItem(meeting.agenda[0])).not.toHaveProperty('conclusion');
    });
  });

  describe('a change that isn’t made', () => {
    // A chair on 2 devices, who signed in on the other one before changing
    // their name.
    const renamed = { ...TEST_USER, name: 'New Name' };
    const observer = githubUser({ id: 2, login: 'observer', name: '', organisation: '' });

    it.each([
      ['a conclusion saved as it was', 'conclusion:edit', { conclusion: 'Freeze in June' }, { ok: true }],
      ['a conclusion edit that is refused', 'conclusion:edit', { latestId: 'stale', conclusion: 'No' }, { ok: false }],
      ['an advance that is refused', 'meeting:nextAgendaItem', { nextItemId: 'no-such-item' }, { ok: false }],
    ] as const)('leaves everyone with the same record of its sender, for %s', async (_, event, payload, answer) => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const finishedId = finishCurrentItem(ctx.meetingManager, meeting.id, 'Freeze in June');
      const before = await joinMeeting(meeting.id);
      const since = await joinMeeting(meeting.id, renamed);
      const watching = await joinWithSurrogate(meeting.id, observer);
      const inStep = () => expect(normalise(watching.surrogate.state)).toEqual(normalise(meeting));
      // Whatever they did last says what they are called.
      const options = ['👍', '👎'].map((emoji) => ({ emoji, label: emoji }));
      expect(await before.emitWithAck('poll:start', { topic: '', options })).toEqual({ ok: true });
      await vi.waitFor(inStep);
      expect(meeting.users[CHAIR].name).toBe(TEST_USER.name);

      const { agendaItemId: currentAgendaItemId = null } = meeting.current;
      const sent =
        event === 'conclusion:edit'
          ? since.emitWithAck(event, { finishedId, latestId: finishedId, ...payload })
          : since.emitWithAck(event, { currentAgendaItemId, ...payload });
      expect(await sent).toMatchObject(answer);
      await vi.waitFor(inStep);
    });
  });

  describe('meeting:setTitle', () => {
    it('a chair sets the title, trimmed, and every client receives the delta', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<MeetingTitleSetDelta>(client, 'meeting:titleSet');
      client.emit('meeting:setTitle', { title: '  TC39 plenary  ' });
      const delta = await deltaPromise;

      expect(delta.value).toBe('TC39 plenary');
      expect(ctx.meetingManager.get(meeting.id)!.title).toBe('TC39 plenary');
    });

    it('an empty title resets it to the meeting ID, for every client', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER], 'TC39 plenary');
      const client = await joinMeeting(meeting.id);

      const deltaPromise = waitForEvent<MeetingTitleSetDelta>(client, 'meeting:titleSet');
      client.emit('meeting:setTitle', { title: '   ' });
      const delta = await deltaPromise;

      expect(delta.value).toBe(meeting.id);
      expect(ctx.meetingManager.get(meeting.id)!.title).toBe(meeting.id);
    });

    it('rejects a non-chair without changing or broadcasting anything', async () => {
      const meeting = ctx.meetingManager.create(
        [githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' })],
        'TC39 plenary',
      );
      const client = await joinMeeting(meeting.id);

      let broadcast = false;
      client.on('meeting:titleSet', () => {
        broadcast = true;
      });
      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('meeting:setTitle', { title: 'Hijacked' });

      expect(await errorPromise).toBe('Only chairs can rename the meeting.');
      await new Promise((r) => setTimeout(r, 100));
      expect(broadcast).toBe(false);
      expect(ctx.meetingManager.get(meeting.id)!.title).toBe('TC39 plenary');
    });
  });

  describe('queue:setClosed', () => {
    /**
     * Put the meeting into the in-progress state (an agenda item is current)
     * so that the closed-queue rule is what's under test. Without this, the
     * stricter no-agenda-item rule rejects first and these tests would pass
     * for the wrong reason (or, for the chair case, not pass at all).
     */
    function startMeeting(meetingId: string, presenter: ReturnType<typeof githubUser>) {
      ctx.meetingManager.addAgendaItem(meetingId, 'Item 1', [presenter]);
      ctx.meetingManager.nextAgendaItem(meetingId, CHAIR);
    }

    it('chair can close and open the queue', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      const client = await joinMeeting(meeting.id);

      // Close the queue
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:setClosed', { closed: true });
      let state = await statePromise;
      expect(state.queue.closed).toBe(true);

      // Re-open the queue
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:setClosed', { closed: false });
      state = await statePromise;
      expect(state.queue.closed).toBe(false);
    });

    it('rejects from non-chair', async () => {
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' }),
      ]);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:setClosed', { closed: true });
      const error = await errorPromise;

      expect(error).toMatch(/only chairs/i);
    });

    it('non-chair queue:add rejected when queue is closed', async () => {
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      startMeeting(meeting.id, chair);
      // Close the queue (starting the meeting reopens it)
      ctx.meetingManager.setQueueClosed(meeting.id, true);

      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'topic', topic: 'Should fail' });
      const error = await errorPromise;

      expect(error).toMatch(/queue is closed/i);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });

    it('non-chair queue:add rejected for every type when queue is closed', async () => {
      const chair = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
      const meeting = ctx.meetingManager.create([chair]);
      startMeeting(meeting.id, chair);
      ctx.meetingManager.setQueueClosed(meeting.id, true);

      const client = await joinMeeting(meeting.id);

      for (const type of ['topic', 'reply', 'question'] as const) {
        const errorPromise = waitForEvent<string>(client, 'error');
        client.emit('queue:add', { type, topic: 'Should fail' });
        const error = await errorPromise;
        expect(error).toMatch(/queue is closed/i);
      }
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });

    it('chair can add entries when queue is closed', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      startMeeting(meeting.id, owner);
      // Close the queue (starting the meeting reopens it)
      ctx.meetingManager.setQueueClosed(meeting.id, true);

      const client = await joinMeeting(meeting.id);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:add', { type: 'topic', topic: 'Chair entry' });
      const state = await statePromise;

      expect(state.queue.orderedIds).toHaveLength(1);
      expect(state.queue.entries[state.queue.orderedIds[0]].topic).toBe('Chair entry');
    });

    it('meeting:nextAgendaItem reopens the queue', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item 1', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item 2', [owner]);

      const client = await joinMeeting(meeting.id);

      // Start the meeting (advances to first agenda item)
      let statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: meeting.current.agendaItemId ?? null }, () => {});
      let state = await statePromise;
      expect(state.queue.closed).toBe(false);

      // Close the queue
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:setClosed', { closed: true });
      state = await statePromise;
      expect(state.queue.closed).toBe(true);

      // Advance to next agenda item — should reopen queue
      statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('meeting:nextAgendaItem', { currentAgendaItemId: state.current.agendaItemId ?? null }, () => {});
      state = await statePromise;
      expect(state.queue.closed).toBe(false);
    });

    it('queue is closed by default before meeting starts', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = ctx.meetingManager.create([owner]);

      await joinMeeting(meeting.id);
      const state = ctx.meetingManager.get(meeting.id)!;
      expect(state.queue.closed).toBe(true);
    });
  });

  // -- Nothing in the queue while no agenda item is current ---------------
  // New Topic / Clarifying Question / Reply presuppose something to discuss,
  // so they're rejected both before the meeting starts and after it has
  // concluded. Unlike the closed-queue rule this binds chairs too, and
  // Restore queue is no escape hatch. See issue #54.
  describe('queue:add with no current agenda item', () => {
    const OWNER = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
    const OTHER_CHAIR = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });

    /** A meeting that has been started and then advanced past its only item. */
    function concludedMeeting(chairs: ReturnType<typeof githubUser>[]) {
      const meeting = ctx.meetingManager.create(chairs);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Item 1', [chairs[0]]);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR); // start
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR); // conclude
      return meeting;
    }

    // The joining user (testuser, ghid: 1) is a chair in the OWNER meetings
    // and a plain participant in the OTHER_CHAIR ones, so each case below
    // covers both roles.
    const scenarios = [
      { role: 'chair', chairs: [OWNER] },
      { role: 'non-chair', chairs: [OTHER_CHAIR] },
    ] as const;

    for (const { role, chairs } of scenarios) {
      it(`rejects discussion entries from a ${role} before the meeting starts`, async () => {
        const meeting = ctx.meetingManager.create([...chairs]);
        // Explicitly open the queue: the rule must hold on its own, not as a
        // side effect of the created-closed default. This is the hole #54
        // reports — a chair opening the queue before starting.
        ctx.meetingManager.setQueueClosed(meeting.id, false);

        const client = await joinMeeting(meeting.id);

        for (const type of ['topic', 'reply', 'question'] as const) {
          const errorPromise = waitForEvent<string>(client, 'error');
          client.emit('queue:add', { type, topic: 'Should fail' });
          expect(await errorPromise).toMatch(/meeting hasn’t started/i);
        }
        expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
      });

      it(`rejects discussion entries from a ${role} once the meeting has concluded`, async () => {
        const meeting = concludedMeeting([...chairs]);

        const client = await joinMeeting(meeting.id);

        for (const type of ['topic', 'reply', 'question'] as const) {
          const errorPromise = waitForEvent<string>(client, 'error');
          client.emit('queue:add', { type, topic: 'Should fail' });
          expect(await errorPromise).toMatch(/meeting has concluded/i);
        }
        expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
      });
    }

    it('rejects Restore queue', async () => {
      // testuser (the joining user) is the chair here, so the only thing
      // standing between the restore and the queue is the no-agenda-item
      // rule.
      const meeting = ctx.meetingManager.create([OWNER]);

      const client = await joinMeeting(meeting.id);

      const ack = await restoreQueue(client, [{ type: 'topic', topic: 'Restored entry', asUsername: 'someoneelse' }]);
      expect(ack.ok).toBe(false);
      expect(ack.error).toMatch(/meeting hasn’t started/i);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });
  });

  // -- Gap detection and recovery ---------------------------------------
  // The delta-broadcast path's correctness rests on two invariants:
  //   1. Clients detect a missing delta (gap in the version sequence).
  //   2. On detection, the resync codepath repairs the divergence so
  //      the client converges to the server's state.
  // The surrogate tests below force a drop on the wire and then make
  // assertions about both halves.
  // -- Abuse limits: rate, connections, per-meeting caps, size budget --
  describe('limits', () => {
    const OTHER_CHAIR = githubUser({ id: 999, login: 'chairperson', name: 'Chair', organisation: '' });
    const EVENT_LIMIT = RATE_LIMITS.socketEvents.limit;

    /** Emit a `queue:add` and resolve with its ack. */
    function addToQueue(client: TypedClientSocket, topic: string): Promise<AdvanceResponse> {
      return new Promise((resolve) => client.emit('queue:add', { type: 'topic', topic }, resolve));
    }

    /** Connect a client and wait for the connection to open. */
    async function connected(): Promise<TypedClientSocket> {
      const client = makeClient();
      await new Promise<void>((r) => client.on('connect', r));
      return client;
    }

    it('drops events beyond the per-user rate limit, notifying once and answering acks', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      ctx.meetingManager.setQueueClosed(meeting.id, false);
      const client = await joinMeeting(meeting.id);
      const errors: string[] = [];
      client.on('error', (message) => errors.push(message));

      // Use up the budget with harmless resyncs, then go over.
      for (let i = 0; i < EVENT_LIMIT; i++) client.emit('state:resync');
      client.emit('state:resync');
      client.emit('state:resync');
      const ack = await addToQueue(client, 'One too many');

      expect(ack.ok).toBe(false);
      expect(ack.error).toMatch(/^You’re making changes too quickly\. Try again in \d+s\.$/);
      // Only the first rejection of the run raises an error toast.
      expect(errors).toEqual([expect.stringMatching(/too quickly/)]);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(0);
    });

    it('counts a long message as several', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      ctx.meetingManager.setQueueClosed(meeting.id, false);
      const client = await joinMeeting(meeting.id);
      const topic = 'a'.repeat(MAX_QUEUE_TOPIC_LENGTH);
      const cost = eventCost({ type: 'topic', topic });
      expect(cost).toBeGreaterThan(1);

      for (let sent = cost; sent <= EVENT_LIMIT; sent += cost) {
        expect((await addToQueue(client, topic)).ok).toBe(true);
      }
      expect((await addToQueue(client, topic)).error).toMatch(/too quickly/);
    });

    it('counts all of a user’s tabs together, and nobody else’s', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const first = await joinMeeting(meeting.id);
      const second = await joinMeeting(meeting.id);
      const other = await joinMeeting(meeting.id, githubUser({ id: 2, login: 'other', name: '', organisation: '' }));

      for (let i = 0; i < EVENT_LIMIT; i++) first.emit('state:resync');
      expect((await addToQueue(first, 'From the first tab')).error).toMatch(/too quickly/);
      expect((await addToQueue(second, 'From the second')).error).toMatch(/too quickly/);
      expect((await addToQueue(other, 'From somebody else')).ok).toBe(true);
    });

    it('refuses a topic nested too deeply, and carries on', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const client = await joinMeeting(meeting.id);

      const refused = waitForEvent<string>(client, 'error');
      client.emit('queue:add', { type: 'topic', topic: '>'.repeat(MAX_QUEUE_TOPIC_LENGTH) });
      expect(await refused).toBe(`Topic: Formatting can be nested at most ${MAX_MARKDOWN_DEPTH} levels deep.`);

      expect((await addToQueue(client, 'An ordinary topic')).ok).toBe(true);
      expect(ctx.meetingManager.get(meeting.id)!.queue.orderedIds).toHaveLength(1);
    });

    it('does not rate-limit admins', async () => {
      vi.stubEnv('ADMIN_USERNAMES', 'testuser');
      try {
        const meeting = createRunningMeeting([TEST_USER]);
        const client = await joinMeeting(meeting.id);
        for (let i = 0; i < EVENT_LIMIT + 5; i++) client.emit('state:resync');
        expect((await addToQueue(client, 'Still fine')).ok).toBe(true);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it(`refuses a user more than ${MAX_SOCKETS_PER_USER} simultaneous connections`, async () => {
      const open = await Promise.all(Array.from({ length: MAX_SOCKETS_PER_USER }, connected));

      const extra = makeClient();
      const error = await waitForEvent<string>(extra, 'error');
      expect(error).toMatch(/too many TCQ tabs or windows/i);
      await vi.waitFor(() => expect(extra.connected).toBe(false));

      // Somebody else can still connect.
      const other = makeClient(undefined, githubUser({ id: 2, login: 'other', name: '', organisation: '' }));
      await new Promise<void>((r) => other.on('connect', r));
      await new Promise((r) => setTimeout(r, 50));
      expect(other.connected).toBe(true);

      // Closing one connection frees a slot.
      open[0].disconnect();
      await new Promise((r) => setTimeout(r, 50));
      const again = await connected();
      await new Promise((r) => setTimeout(r, 50));
      expect(again.connected).toBe(true);
    });

    it('closes a connection that sends an event only Socket.IO may, rather than believing it', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const honest = await joinMeeting(meeting.id);
      const forger = await joinMeeting(meeting.id);
      expect(getActiveConnectionCount(meeting.id)).toBe(2);

      // Sent as a bare packet, as the client library refuses the name. Were
      // the event believed, the server would count this connection as gone
      // while it lasts, and again when it ends.
      (forger as any).packet({ type: 2, data: ['disconnect', 'forged'], options: {} });
      await vi.waitFor(() => expect(forger.connected).toBe(false));
      expect(getActiveConnectionCount(meeting.id)).toBe(1);
      expect(honest.connected).toBe(true);
    });

    it('refuses content-adding actions once a meeting is over its size budget, but still allows deletions', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const deletable = ctx.meetingManager.addAgendaItem(meeting.id, 'Deletable', [])!;
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'One more', presenters: [] });
      expect(await errorPromise).toMatch(/reached its size limit/);

      // An event sent with an ack is refused through it instead.
      expect(await addToQueue(client, 'Also refused')).toEqual({
        ok: false,
        error: expect.stringMatching(/size limit/),
      });

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:delete', { id: deletable.id });
      const state = await statePromise;
      expect(state.agenda.map((e) => e.id)).not.toContain(deletable.id);
    });

    it('refuses a +1 once over budget, but still lets a +1 be withdrawn', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const supported = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', OTHER_CHAIR)!;
      const unsupported = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Also support (EOM)', OTHER_CHAIR)!;
      ctx.meetingManager.setQueueEntrySupport(meeting.id, supported.id, TEST_USER, true);
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:support', { id: unsupported.id, supported: true });
      expect(await errorPromise).toMatch(/size limit/);

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:support', { id: supported.id, supported: false });
      const state = await statePromise;
      expect(state.queue.entries[supported.id]).not.toHaveProperty('supporters');
    });

    it("refuses a +1 past the meeting's +1 limit, but still lets a +1 be withdrawn", async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const full = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', OTHER_CHAIR)!;
      const another = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Also support (EOM)', OTHER_CHAIR)!;
      ctx.meetingManager.setQueueEntrySupport(meeting.id, full.id, TEST_USER, true);
      for (let i = 1; i < MAX_SUPPORTERS; i++) {
        ctx.meetingManager.setQueueEntrySupport(
          meeting.id,
          full.id,
          githubUser({ id: 7000 + i, login: `s${i}` }),
          true,
        );
      }
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('queue:support', { id: another.id, supported: true });
      expect(await errorPromise).toBe(
        `A meeting can hold at most ${MAX_SUPPORTERS.toLocaleString('en-US')} +1s at a time.`,
      );

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('queue:support', { id: full.id, supported: false });
      const state = await statePromise;
      expect(state.queue.entries[full.id].supporters).toHaveLength(MAX_SUPPORTERS - 1);
    });

    it('holds +1s on points of order to the same limit, and still lets one be withdrawn', async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      const full = ctx.meetingManager.raisePointOfOrder(meeting.id, OTHER_CHAIR, 'No sound')!;
      const another = ctx.meetingManager.raisePointOfOrder(
        meeting.id,
        githubUser({ id: 6999, login: 'raiser' }),
        'No video',
      )!;
      ctx.meetingManager.setPointOfOrderSupport(meeting.id, full.id, TEST_USER, true);
      for (let i = 1; i < MAX_SUPPORTERS; i++) {
        const supporter = githubUser({ id: 7000 + i, login: `s${i}` });
        ctx.meetingManager.setPointOfOrderSupport(meeting.id, full.id, supporter, true);
      }
      const client = await joinMeeting(meeting.id);

      const refused = waitForEvent<string>(client, 'error');
      client.emit('pointOfOrder:support', { id: another.id, supported: true });
      expect(await refused).toMatch(/can hold at most/);
      expect(another).not.toHaveProperty('supporters');

      const changed = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('pointOfOrder:support', { id: full.id, supported: false });
      expect((await changed).pointsOfOrder![0].supporters).toHaveLength(MAX_SUPPORTERS - 1);
    });

    it('refuses a conclusion once over budget, but lets the chair advance without one', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Next', []);
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const client = await joinMeeting(meeting.id);
      const advance = (conclusion?: string) =>
        new Promise<AdvanceResponse>((resolve) =>
          client.emit(
            'meeting:nextAgendaItem',
            { currentAgendaItemId: ctx.meetingManager.get(meeting.id)!.current.agendaItemId ?? null, conclusion },
            resolve,
          ),
        );

      expect(await advance('We decided things')).toEqual({ ok: false, error: expect.stringMatching(/size limit/) });
      expect(await advance()).toEqual({ ok: true });
    });

    it('refuses agenda items and sessions past the agenda limit', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      for (let i = 0; i < MAX_AGENDA_ENTRIES; i++) ctx.meetingManager.addSession(meeting.id, `S${i}`, 10);
      const client = await joinMeeting(meeting.id);
      const message = `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`;

      let errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'Item', presenters: [] });
      expect(await errorPromise).toBe(message);

      errorPromise = waitForEvent<string>(client, 'error');
      client.emit('session:add', { name: 'Session', capacity: 10 });
      expect(await errorPromise).toBe(message);

      expect(ctx.meetingManager.get(meeting.id)!.agenda).toHaveLength(MAX_AGENDA_ENTRIES);
    });

    it("refuses a non-chair's entry once they hold the most allowed", async () => {
      const meeting = createRunningMeeting([OTHER_CHAIR]);
      ctx.meetingManager.setQueueClosed(meeting.id, false);
      for (let i = 0; i < MAX_QUEUE_ENTRIES_PER_USER; i++) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', `Mine ${i}`, TEST_USER);
      }
      const client = await joinMeeting(meeting.id);

      expect(await addToQueue(client, 'One more')).toEqual({
        ok: false,
        error: `You can have at most ${MAX_QUEUE_ENTRIES_PER_USER} entries in the queue.`,
      });
    });

    it("does not cap a chair's own entries short of the queue limit", async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      for (let i = 0; i < MAX_QUEUE_ENTRIES_PER_USER; i++) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', `Mine ${i}`, TEST_USER);
      }
      const client = await joinMeeting(meeting.id);

      expect((await addToQueue(client, 'One more')).ok).toBe(true);
    });

    it('refuses any entry once the queue is full', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      for (let i = 0; i < MAX_QUEUE_ENTRIES; i++) {
        ctx.meetingManager.addQueueEntry(meeting.id, 'topic', `T${i}`, githubUser({ id: 2000 + i, login: `q${i}` }));
      }
      const client = await joinMeeting(meeting.id);

      expect(await addToQueue(client, 'One more')).toEqual({
        ok: false,
        error: `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.`,
      });
    });

    it('refuses to record new people past the users limit, but accepts people already in the meeting', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const state = ctx.meetingManager.get(meeting.id)!;
      for (let i = Object.keys(state.users).length; i < MAX_MEETING_USERS; i++) {
        ensureUser(state, githubUser({ id: 3000 + i, login: `known${i}` }));
      }
      const client = await joinMeeting(meeting.id);

      const errorPromise = waitForEvent<string>(client, 'error');
      client.emit('agenda:add', { name: 'New presenter', presenters: [{ handle: 'stranger' }] });
      expect(await errorPromise).toBe(
        `A meeting can involve at most ${MAX_MEETING_USERS.toLocaleString('en-US')} participants.`,
      );

      const statePromise = waitForChange(client, ctx.meetingManager, meeting.id);
      client.emit('agenda:add', { name: 'Known presenter', presenters: [{ handle: 'known5' }] });
      const after = await statePromise;
      expect(after.agenda.map((e) => e.name)).toEqual(['Known presenter']);

      // The authors of a saved queue count too.
      const { id } = ctx.meetingManager.addAgendaItem(meeting.id, 'Later', [])!;
      const saveQueueOf = (asUsername: string) =>
        client.emitWithAck('agenda:setSavedQueue', { id, entries: [{ type: 'topic', topic: 'A point', asUsername }] });
      expect(await saveQueueOf('stranger')).toEqual({
        ok: false,
        error: expect.stringMatching(/^A meeting can involve/),
      });
      expect(await saveQueueOf('known5')).toEqual({ ok: true });
    });

    it('caps the remaining-queue snapshot in the log at 100 entries', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'First', []);
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      ctx.meetingManager.nextAgendaItem(meeting.id, CHAIR);
      for (let i = 0; i < 105; i++) ctx.meetingManager.addQueueEntry(meeting.id, 'topic', `Topic ${i}`, TEST_USER);
      const client = await joinMeeting(meeting.id);

      const ack = await new Promise<AdvanceResponse>((resolve) =>
        client.emit(
          'meeting:nextAgendaItem',
          { currentAgendaItemId: ctx.meetingManager.get(meeting.id)!.current.agendaItemId ?? null },
          resolve,
        ),
      );
      expect(ack).toEqual({ ok: true });

      const finished = ctx.meetingManager.getLog(meeting.id).find((e) => e.type === 'agenda-item-finished');
      const lines = finished?.type === 'agenda-item-finished' ? (finished.remainingQueue?.split('\n') ?? []) : [];
      expect(lines).toHaveLength(101);
      expect(lines[99]).toBe('New Topic: Topic 99 (testuser)');
      expect(lines[100]).toBe('…and 5 more');
    });
  });

  describe('delta gap detection and resync', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    it('detects a missing delta and recovers via state:resync', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const { socket: observer, surrogate } = await joinWithSurrogate(meeting.id);

      // First mutation lands normally — surrogate applies it.
      driver.emit('agenda:add', { name: 'First', presenters: [{ handle: 'testuser' }] });
      await surrogate.waitForVersion(1);
      expect(surrogate.state?.agenda).toHaveLength(1);

      // Force the surrogate to silently drop the *next* delta.
      surrogate.options.dropNext = true;
      driver.emit('agenda:add', { name: 'Second', presenters: [{ handle: 'testuser' }] });
      // Wait until the drop has been recorded (events.length grows even
      // though no version is applied — the surrogate logs `[dropped]`).
      await surrogate.waitForNextEvent();
      expect(surrogate.lastSeenVersion).toBe(1); // didn't advance
      expect(surrogate.state?.agenda).toHaveLength(1); // still stale

      // A subsequent mutation triggers gap detection — version is now
      // lastSeen+2, surrogate emits state:resync, server replies with
      // a fresh state and the surrogate re-seeds.
      driver.emit('agenda:add', { name: 'Third', presenters: [{ handle: 'testuser' }] });
      // Convergence: the resync replays the full state with version 3.
      await surrogate.waitForVersion(3);

      expect(surrogate.resyncRequestCount).toBe(1);
      expect(surrogate.state?.agenda.map((e) => 'name' in e && e.name)).toEqual(['First', 'Second', 'Third']);
      // The state event from the resync should have arrived.
      expect(surrogate.events.some((e) => e.event === 'state' && e.version === 3)).toBe(true);

      surrogate.detach();
      observer.disconnect();
    });

    it('server tracks state:resync requests in its socket counters', async () => {
      const { resetSocketCounters, getSocketCounters } = await import('./socketCounters.js');
      resetSocketCounters();

      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const { socket: observer, surrogate } = await joinWithSurrogate(meeting.id);

      // Drop one and provoke a gap.
      surrogate.options.dropNext = true;
      driver.emit('agenda:add', { name: 'A', presenters: [{ handle: 'testuser' }] });
      await surrogate.waitForNextEvent();
      driver.emit('agenda:add', { name: 'B', presenters: [{ handle: 'testuser' }] });
      await surrogate.waitForVersion(2);

      expect(getSocketCounters().stateResyncs).toBeGreaterThanOrEqual(1);

      surrogate.detach();
      observer.disconnect();
    });

    it('resync converges even after multiple consecutive dropped deltas', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const { socket: observer, surrogate } = await joinWithSurrogate(meeting.id);

      // Drop the next two deltas in a row, then make a third mutation.
      surrogate.options.dropNext = true;
      driver.emit('agenda:add', { name: 'A', presenters: [{ handle: 'testuser' }] });
      await surrogate.waitForNextEvent();
      surrogate.options.dropNext = true;
      driver.emit('agenda:add', { name: 'B', presenters: [{ handle: 'testuser' }] });
      await surrogate.waitForNextEvent();
      driver.emit('agenda:add', { name: 'C', presenters: [{ handle: 'testuser' }] });

      // The third delta triggers gap detection (expected v2, got v3),
      // and the resync replays the full state with version 3 — both
      // missing items appear.
      await surrogate.waitForVersion(3);
      expect(surrogate.state?.agenda.map((e) => 'name' in e && e.name)).toEqual(['A', 'B', 'C']);

      surrogate.detach();
      observer.disconnect();
    });

    it('reconnect re-emits state and re-seeds the surrogate', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      // Apply a mutation before the observer joins, so the post-join
      // state is non-trivially different from the initial empty meeting.
      driver.emit('agenda:add', { name: 'Pre-join', presenters: [{ handle: 'testuser' }] });
      // Wait for the server-side mutation to land (emit is async).
      await new Promise<void>((resolve) => {
        const check = () => {
          if ((ctx.meetingManager.get(meeting.id)?.agenda.length ?? 0) > 0) resolve();
          else setTimeout(check, 10);
        };
        check();
      });

      const { socket: observer, surrogate } = await joinWithSurrogate(meeting.id);
      expect(surrogate.state?.agenda).toHaveLength(1);
      const versionBeforeDisconnect = surrogate.lastSeenVersion ?? 0;

      // Disconnect and apply more mutations while away.
      observer.disconnect();
      driver.emit('agenda:add', { name: 'During disconnect', presenters: [{ handle: 'testuser' }] });
      await new Promise<void>((resolve) => {
        const check = () => {
          if ((ctx.meetingManager.get(meeting.id)?.agenda.length ?? 0) === 2) resolve();
          else setTimeout(check, 10);
        };
        check();
      });

      // Reconnect, which joins the meeting again: the server emits a fresh
      // state event, and the surrogate re-seeds and now reflects the
      // away-period mutation.
      observer.connect();
      await surrogate.waitForVersion(versionBeforeDisconnect + 1);
      expect(surrogate.state?.agenda).toHaveLength(2);

      surrogate.detach();
      observer.disconnect();
    });
  });

  // -- Reducer/server equivalence ---------------------------------------
  // The strongest guarantee against silent client/server divergence is
  // that after every server mutation, the surrogate's state — produced
  // by applying the emitted delta through the real `applyDelta` from
  // `@tcq/shared` — is byte-equal to the canonical state on the server.
  // The test below sequences every supported mutation type through a
  // single connected surrogate and asserts equivalence after each one;
  // a reducer bug for any single delta type fails this test
  // immediately and pinpoints which step diverged.
  describe('reducer/server equivalence', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    /**
     * Each step of the sequence: emit a client-to-server action via the
     * driver, wait for the surrogate to see the resulting delta, and
     * assert byte-equivalence with the server's state.
     */
    async function runStep(
      label: string,
      driver: TypedClientSocket,
      surrogate: ReturnType<typeof createClientSurrogate>,
      meetingId: string,
      emit: () => void,
    ) {
      const versionBefore = surrogate.lastSeenVersion ?? 0;
      emit();
      await surrogate.waitForVersion(versionBefore + 1);
      const expected = normalise(ctx.meetingManager.get(meetingId)!);
      const actual = normalise(surrogate.state);
      // The label is included on the assertion message via the
      // third argument so a failure points at the offending mutation
      // (vitest's diff is preserved).
      expect(actual, `divergence after step "${label}"`).toEqual(expected);
    }

    it('surrogate state matches server state through the +1 lifecycle of an EOM entry', async () => {
      const author = githubUser({ id: 2, login: 'author', name: 'Author', organisation: '' });
      const meeting = openedBefore(createRunningMeeting([owner]));
      const entry = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', author)!;
      const driver = await joinMeeting(meeting.id);
      const observerSocket = makeClient({ meetingId: meeting.id });
      const surrogate = createClientSurrogate(observerSocket);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);

      const support = (supported: boolean) => () => driver.emit('queue:support', { id: entry.id, supported });
      await runStep('queue:supported (give)', driver, surrogate, meeting.id, support(true));
      await runStep('queue:edited (same text keeps +1s)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: entry.id, topic: 'Support (EOM)' });
      });
      await runStep('queue:edited (type change keeps +1s)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: entry.id, type: 'question' });
      });
      await runStep('queue:supported (withdraw)', driver, surrogate, meeting.id, support(false));
      await runStep('queue:supported (give again)', driver, surrogate, meeting.id, support(true));
      await runStep('queue:edited (new text drops +1s)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: entry.id, topic: 'Strong support (EOM)' });
      });
      await runStep('queue:supported (give after edit)', driver, surrogate, meeting.id, support(true));
      await runStep('speaker:advanced (carries +1s)', driver, surrogate, meeting.id, () => {
        const currentSpeakerEntryId = ctx.meetingManager.get(meeting.id)!.current.speaker?.id ?? null;
        driver.emit('queue:next', { currentSpeakerEntryId }, () => {});
      });
      expect(surrogate.state!.current.speaker?.supporters).toEqual([userKey(owner)]);
      await runStep('speaker:edited (same text keeps +1s)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: entry.id, topic: 'Strong support (EOM)' });
      });
      expect(surrogate.state!.current.speaker?.supporters).toEqual([userKey(owner)]);
      await runStep('speaker:advanced (undone, returning +1s)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:undoNext', { currentSpeakerEntryId: entry.id }, () => {});
      });
      expect(surrogate.state!.current.speaker).toBeUndefined();
      expect(surrogate.state!.queue.entries[entry.id].supporters).toEqual([userKey(owner)]);
    });

    it('surrogate state matches server state through the life of points of order', async () => {
      const other = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      const supporter = await joinMeeting(meeting.id, other);
      const observerSocket = makeClient({ meetingId: meeting.id });
      const surrogate = createClientSurrogate(observerSocket);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);
      const step = (label: string, emit: () => void) => runStep(label, driver, surrogate, meeting.id, emit);
      const points = () => ctx.meetingManager.get(meeting.id)!.pointsOfOrder!;

      await step('pointOfOrder:raised (pending)', () => driver.emit('pointOfOrder:raise', {}));
      const own = points()[0].id;
      await step('pointOfOrder:edited (written)', () =>
        driver.emit('pointOfOrder:edit', { id: own, reason: 'No sound' }),
      );
      await step('pointOfOrder:raised (a second, complete)', () =>
        supporter.emit('pointOfOrder:raise', { reason: 'No video' }),
      );
      for (const [label, supported] of [
        ['give', true],
        ['withdraw', false],
        ['give again', true],
      ] as const) {
        await step(`pointOfOrder:supported (${label})`, () =>
          supporter.emit('pointOfOrder:support', { id: own, supported }),
        );
      }
      await step('pointOfOrder:edited (same text keeps +1s)', () =>
        driver.emit('pointOfOrder:edit', { id: own, reason: 'No sound' }),
      );
      expect(surrogate.state!.pointsOfOrder![0].supporters).toEqual([userKey(other)]);
      await step('pointOfOrder:edited (new text drops +1s)', () =>
        driver.emit('pointOfOrder:edit', { id: own, reason: 'No sound at all' }),
      );
      const others = points()[1].id;
      await step('pointOfOrder:removed', () => driver.emit('pointOfOrder:remove', { id: own }));
      expect(surrogate.state!.pointsOfOrder!.map((p) => p.id)).toEqual([others]);
      await step('pointOfOrder:removed (the last)', () => driver.emit('pointOfOrder:remove', { id: others }));
      expect(surrogate.state).not.toHaveProperty('pointsOfOrder');
    });

    // The people in a meeting are offered as presenters and chairs, and named
    // in the exported log, so each page has to know of those who came later.
    describe('people who join after the page was opened', () => {
      const late = githubUser({ id: 2, login: 'late', name: 'Late Joiner', organisation: '' });

      it('are known to it', async () => {
        const meeting = openedBefore(ctx.meetingManager.create([owner]));
        const { surrogate } = await joinWithSurrogate(meeting.id);
        const joiner = await joinWithSurrogate(meeting.id, late);

        await vi.waitFor(() => expect(surrogate.state!.participantIds).toEqual([userKey(owner), userKey(late)]));
        expect(surrogate.state!.users[userKey(late)].name).toBe('Late Joiner');
        for (const page of [surrogate, joiner.surrogate]) {
          expect(normalise(page.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)!));
          expect(page.resyncRequestCount).toBe(0);
        }
      });

      it('are known by the name they have now, if they were in the meeting before', async () => {
        const meeting = ctx.meetingManager.create([owner, late]);
        const { surrogate } = await joinWithSurrogate(meeting.id);
        const first = await joinWithSurrogate(meeting.id, late);
        first.socket.disconnect();

        await joinWithSurrogate(meeting.id, { ...late, name: 'New Name' });
        await vi.waitFor(() => expect(surrogate.state!.users[userKey(late)].name).toBe('New Name'));
        expect(surrogate.state!.participantIds).toEqual([userKey(owner), userKey(late)]);
        expect(normalise(surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)!));
      });

      it('are not announced again for each tab they open', async () => {
        const meeting = openedBefore(ctx.meetingManager.create([owner]));
        const { surrogate } = await joinWithSurrogate(meeting.id);
        await joinWithSurrogate(meeting.id, late);
        const { version } = ctx.meetingManager.get(meeting.id)!.operational;
        await surrogate.waitForVersion(version);

        await joinWithSurrogate(meeting.id, late);
        expect(ctx.meetingManager.get(meeting.id)!.operational.version).toBe(version);
      });
    });

    it('surrogate state matches server state as an item is carried over with its queue', async () => {
      const author = githubUser({ id: 2, login: 'author', name: 'Author', organisation: '' });
      const meeting = openedBefore(createRunningMeeting([owner]));
      const first = meeting.current.agendaItemId!;
      const second = ctx.meetingManager.addAgendaItem(meeting.id, 'Second', [])!.id;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Third', []);
      const agreed = ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Agreed (EOM)', author)!;
      ctx.meetingManager.setQueueEntrySupport(meeting.id, agreed.id, owner, true);
      const { socket: driver, surrogate } = await joinWithSurrogate(meeting.id);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);
      const step = (label: string, emit: () => void) => runStep(label, driver, surrogate, meeting.id, emit);
      // Between the second and the third.
      const savedQueue = () => asItem(surrogate.state!.agenda[2]).savedQueue;

      await step('agenda:advanced (adds a continuation)', () => {
        const continuation = { afterId: second, duration: 10 };
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: first, continuation }, () => {});
      });
      const saved = [
        { type: 'topic', topic: 'Agreed', userId: userKey(author), eom: true, supporters: [userKey(owner)] },
      ];
      expect(savedQueue()).toEqual(saved);

      const { id } = surrogate.state!.agenda[2];
      const line = { type: 'topic', topic: 'Agreed (EOM)', asUsername: 'author' } as const;
      const entries = [line, { type: 'question', topic: 'By someone new', asUsername: 'newcomer' } as const];
      await step('agenda:edited (saved queue changed)', () => driver.emit('agenda:setSavedQueue', { id, entries }));
      expect(savedQueue()).toEqual([expect.objectContaining({ topic: 'By someone new' }), ...saved]);

      await step('agenda:advanced (restores the queue)', () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: second }, () => {});
      });
      expect(savedQueue()).toBeUndefined();
      expect(surrogate.state!.queue.orderedIds).toHaveLength(2);
    });

    it('surrogate state matches server state as a chair chooses which item comes next', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const addItem = (name: string) => ctx.meetingManager.addAgendaItem(meeting.id, name, [owner])!.id;
      ctx.meetingManager.addSession(meeting.id, 'Morning', 60);
      const a = addItem('A');
      addItem('B');
      ctx.meetingManager.addSession(meeting.id, 'Afternoon', 60);
      addItem('C');
      const d = addItem('D');
      const e = addItem('E');
      ctx.meetingManager.nextAgendaItem(meeting.id, userKey(owner));
      const { socket: driver, surrogate } = await joinWithSurrogate(meeting.id);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);
      const step = (label: string, payload: NextAgendaItemPayload) =>
        runStep(label, driver, surrogate, meeting.id, () => driver.emit('meeting:nextAgendaItem', payload, () => {}));
      const names = () => surrogate.state!.agenda.map((entry) => entry.name);

      await step('agenda:advanced (to the item chosen)', { currentAgendaItemId: a, nextItemId: d });
      expect(names()).toEqual(['Morning', 'A', 'D', 'B', 'Afternoon', 'C', 'E']);
      expect(surrogate.state!.current.agendaItemId).toBe(d);

      const continuation = { afterId: e, duration: 10 };
      await step('agenda:advanced (with a continuation after the item chosen)', {
        currentAgendaItemId: d,
        nextItemId: e,
        continuation,
      });
      expect(names()).toEqual(['Morning', 'A', 'D', 'E', 'Continuation: D', 'B', 'Afternoon', 'C']);
      expect(surrogate.state!.current.agendaItemId).toBe(e);
    });

    it('surrogate state matches server state through a pause between sessions', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const addItem = (name: string) => ctx.meetingManager.addAgendaItem(meeting.id, name, [owner])!.id;
      const morning = ctx.meetingManager.addSession(meeting.id, 'Morning', 60)!.id;
      const a = addItem('A');
      const b = addItem('B');
      ctx.meetingManager.addSession(meeting.id, 'Afternoon', 60);
      const c = addItem('C');
      ctx.meetingManager.nextAgendaItem(meeting.id, userKey(owner));
      ctx.meetingManager.nextAgendaItem(meeting.id, userKey(owner));
      const { socket: driver, surrogate } = await joinWithSurrogate(meeting.id);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);
      const step = (label: string, emit: () => void) => runStep(label, driver, surrogate, meeting.id, emit);
      const place = () => surrogate.state!.current.paused?.afterId;

      await step('agenda:advanced (pauses)', () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: b, conclusion: 'Agreed' }, () => {});
      });
      expect(place()).toBe(b);
      await step('agenda:reordered (the place stays put)', () => {
        driver.emit('agenda:reorder', { id: b, afterId: c });
      });
      expect(place()).toBe(a);
      await step('agenda:added (starts nothing)', () => {
        driver.emit('agenda:add', { name: 'Last', presenters: [] });
      });
      await step('agenda:deleted (the place stays put)', () => driver.emit('agenda:delete', { id: a }));
      expect(place()).toBe(morning);
      await step('agenda:deleted (session)', () => driver.emit('session:delete', { id: morning }));
      expect(place()).toBeNull();
      await step('agenda:advanced (resumes)', () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      });
      expect(surrogate.state!.current).toMatchObject({ agendaItemId: c });
      expect(surrogate.state!.current.paused).toBeUndefined();
    });

    it('surrogate state matches server state as a concluded meeting is added to, and resumes', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const a = ctx.meetingManager.addAgendaItem(meeting.id, 'A', [owner])!.id;
      ctx.meetingManager.nextAgendaItem(meeting.id, userKey(owner));
      const { socket: driver, surrogate } = await joinWithSurrogate(meeting.id);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);
      const step = (label: string, emit: () => void) => runStep(label, driver, surrogate, meeting.id, emit);

      await step('agenda:advanced (concludes)', () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: a }, () => {});
      });
      expect(meetingConcluded(surrogate.state!.current)).toBe(true);
      await step('agenda:added (pauses)', () => driver.emit('agenda:add', { name: 'C', presenters: [] }));
      expect(surrogate.state!.current.paused?.afterId).toBe(a);
      await step('agenda:added (before the first to come)', () => {
        driver.emit('agenda:add', { name: 'B', presenters: [], afterId: a });
      });
      await step('agenda:advanced (resumes)', () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      });
      expect(currentAgendaItem(surrogate.state!)?.name).toBe('B');
    });

    it('a profile that no page has been sent goes out with the next change, whatever that is', async () => {
      const someone = githubUser({ id: 3, login: 'someone', name: 'Someone', organisation: '' });
      const meeting = openedBefore(createRunningMeeting([owner]));
      const { socket, surrogate } = await joinWithSurrogate(meeting.id);
      ensureUser(meeting, someone);

      await runStep('poll:started', socket, surrogate, meeting.id, () => {
        socket.emit('poll:start', { options: samplePollOptions });
      });
      expect(surrogate.state!.users[userKey(someone)].name).toBe('Someone');
    });

    // Kept apart from the sequence below, which already sends close to the
    // per-user event rate limit's worth of events from its one driver.
    it('surrogate state matches server state through positioned agenda adds', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const first = ctx.meetingManager.addAgendaItem(meeting.id, 'First', [])!;
      ctx.meetingManager.addAgendaItem(meeting.id, 'Second', []);
      const driver = await joinMeeting(meeting.id);
      const observerSocket = makeClient({ meetingId: meeting.id });
      const surrogate = createClientSurrogate(observerSocket);
      await surrogate.waitForVersion(ctx.meetingManager.get(meeting.id)!.operational.version);

      await runStep('agenda:added (item at the start)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:add', { name: 'Zeroth', presenters: [], afterId: null });
      });
      await runStep('agenda:added (session after an item)', driver, surrogate, meeting.id, () => {
        driver.emit('session:add', { name: 'Afternoon Session', capacity: 30, afterId: first.id });
      });
      expect(surrogate.state!.agenda.map((e) => e.name)).toEqual(['Zeroth', 'First', 'Afternoon Session', 'Second']);
    });

    it('surrogate state matches server state byte-for-byte after every mutation type', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const observerSocket = makeClient({ meetingId: meeting.id });
      const surrogate = createClientSurrogate(observerSocket);
      await surrogate.waitForVersion(0);

      // Capture ids as the test creates entries — needed for the
      // edit/delete/reorder steps below.
      const itemIds: string[] = [];
      const sessionIds: string[] = [];
      const queueIds: string[] = [];

      // Set up an ack-collecting helper so adds can return us the new id.
      // The server's responses are async, but the surrogate's
      // waitForVersion is sufficient — we read the new id off the
      // current state via `meetingManager.get` after each step.

      // --- agenda:added (chair-only) ---
      await runStep('agenda:added (item)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:add', { name: 'First', presenters: [{ handle: 'testuser' }] });
      });
      itemIds.push(ctx.meetingManager.get(meeting.id)!.agenda.at(-1)!.id);

      // --- agenda:added (session header) ---
      await runStep('agenda:added (session)', driver, surrogate, meeting.id, () => {
        driver.emit('session:add', { name: 'Morning Session', capacity: 60 });
      });
      sessionIds.push(ctx.meetingManager.get(meeting.id)!.agenda.at(-1)!.id);

      // --- agenda:added (item, used later for reorder/delete) ---
      await runStep('agenda:added (item 2)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:add', { name: 'Second', presenters: [{ handle: 'testuser' }] });
      });
      itemIds.push(ctx.meetingManager.get(meeting.id)!.agenda.at(-1)!.id);

      // --- agenda:edited ---
      await runStep('agenda:edited (item)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:edit', { id: itemIds[0], name: 'First (edited)' });
      });

      // --- agenda:edited (session) ---
      await runStep('agenda:edited (session)', driver, surrogate, meeting.id, () => {
        driver.emit('session:edit', { id: sessionIds[0], capacity: 90 });
      });

      // --- agenda:reordered ---
      await runStep('agenda:reordered', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:reorder', { id: itemIds[1], afterId: null });
      });

      // --- agenda:deleted (session) ---
      await runStep('agenda:deleted (session)', driver, surrogate, meeting.id, () => {
        driver.emit('session:delete', { id: sessionIds[0] });
      });

      // --- chairs:updated ---
      await runStep('chairs:updated', driver, surrogate, meeting.id, () => {
        driver.emit('meeting:addChair', { user: { handle: 'other' } });
      });

      // --- agenda:advanced (start the meeting → first item is current) ---
      await runStep('agenda:advanced (start)', driver, surrogate, meeting.id, () => {
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});
      });

      // --- queue:added ---
      await runStep('queue:added', driver, surrogate, meeting.id, () => {
        driver.emit('queue:add', { type: 'topic', topic: 'My topic' });
      });
      queueIds.push(ctx.meetingManager.get(meeting.id)!.queue.orderedIds.at(-1)!);

      // --- queue:added (second, for reorder later) ---
      await runStep('queue:added (2)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:add', { type: 'topic', topic: 'Another topic <EOM>' });
      });
      queueIds.push(ctx.meetingManager.get(meeting.id)!.queue.orderedIds.at(-1)!);

      // --- queue:edited ---
      await runStep('queue:edited', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: queueIds[0], topic: 'My topic (edited) (EOM)' });
      });

      // --- queue:reordered ---
      await runStep('queue:reordered', driver, surrogate, meeting.id, () => {
        driver.emit('queue:reorder', { id: queueIds[1], afterId: null, type: 'topic' });
      });

      // --- queue:reordered, from a type change that moves the entry ---
      await runStep('queue:reordered (retype)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: queueIds[0], type: 'question' });
      });

      // --- queue:closedChanged ---
      await runStep('queue:closedChanged (close)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:setClosed', { closed: true });
      });
      await runStep('queue:closedChanged (open)', driver, surrogate, meeting.id, () => {
        driver.emit('queue:setClosed', { closed: false });
      });

      // --- queue:removed ---
      await runStep('queue:removed', driver, surrogate, meeting.id, () => {
        driver.emit('queue:remove', { id: queueIds[0] });
      });

      // --- speaker:advanced (queue:next pops the head into current) ---
      await runStep('speaker:advanced', driver, surrogate, meeting.id, () => {
        const currentSpeakerEntryId = ctx.meetingManager.get(meeting.id)!.current.speaker?.id ?? null;
        driver.emit('queue:next', { currentSpeakerEntryId }, () => {});
      });

      // --- speaker:edited (queue:edit on the entry just called) ---
      await runStep('speaker:edited', driver, surrogate, meeting.id, () => {
        driver.emit('queue:edit', { id: queueIds[1], topic: 'Reworded on the floor' });
      });

      // --- poll:started ---
      await runStep('poll:started', driver, surrogate, meeting.id, () => {
        driver.emit('poll:start', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
          topic: 'Continue?',
          multiSelect: true,
        });
      });

      // --- poll:reacted ---
      await runStep('poll:reacted', driver, surrogate, meeting.id, () => {
        const optionId = ctx.meetingManager.get(meeting.id)!.poll!.options[0].id;
        driver.emit('poll:react', { optionId, reacted: true });
      });

      // --- poll:stopped ---
      await runStep('poll:stopped', driver, surrogate, meeting.id, () => {
        driver.emit('poll:stop');
      });

      // Poll-request events are unversioned (chairs + requester only), so
      // those steps wait for the surrogate's next event rather than a
      // version bump. The driver and observer share the chair session, so
      // the observer receives them. They don't carry the time of the activity,
      // which clients have again from the next delta.
      async function runUnversionedStep(label: string, emit: () => void) {
        const marker = surrogate.events.length;
        emit();
        await surrogate.waitForNextEvent(marker);
        const expected = normalise(ctx.meetingManager.get(meeting.id)!)!;
        const operational = { ...expected.operational, lastActivityTime: expect.any(String) };
        expect(normalise(surrogate.state), `divergence after step "${label}"`).toEqual({ ...expected, operational });
      }

      // --- poll:requested (the driver is a chair, but requesting is
      // open to everyone — the reducer path is identical) ---
      await runUnversionedStep('poll:requested', () => {
        driver.emit('poll:request', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
          topic: 'Temp check?',
          multiSelect: false,
        });
      });

      // --- poll:requested (replacement by the same requester) ---
      await runUnversionedStep('poll:requested (replace)', () => {
        driver.emit('poll:request', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
        });
      });

      // --- poll:requestRemoved ---
      await runUnversionedStep('poll:requestRemoved', () => {
        const id = ctx.meetingManager.get(meeting.id)!.pollRequests![0].id;
        driver.emit('poll:dismissRequest', { id });
      });

      // --- poll:started via approval (carries requestId; consumes the request) ---
      await runUnversionedStep('poll:requested (for approval)', () => {
        driver.emit('poll:request', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
          topic: 'Approve me',
        });
      });
      await runStep('poll:started (approved)', driver, surrogate, meeting.id, () => {
        const id = ctx.meetingManager.get(meeting.id)!.pollRequests![0].id;
        driver.emit('poll:approveRequest', { id });
      });
      await runStep('poll:stopped (approved)', driver, surrogate, meeting.id, () => {
        driver.emit('poll:stop');
      });

      // --- poll:requested (left pending so agenda:advanced clears it) ---
      await runUnversionedStep('poll:requested (pending across advance)', () => {
        driver.emit('poll:request', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
        });
      });

      // --- poll:started (left running so agenda:advanced closes it) ---
      await runStep('poll:started (running across advance)', driver, surrogate, meeting.id, () => {
        driver.emit('poll:start', {
          options: [
            { emoji: '👍', label: 'Yes' },
            { emoji: '👎', label: 'No' },
          ],
        });
      });

      // --- agenda:advanced (advance past first → second item) ---
      await runStep('agenda:advanced (advance)', driver, surrogate, meeting.id, () => {
        const currentAgendaItemId = ctx.meetingManager.get(meeting.id)!.current.agendaItemId ?? null;
        driver.emit('meeting:nextAgendaItem', { currentAgendaItemId }, () => {});
      });
      expect(ctx.meetingManager.get(meeting.id)!.pollRequests).toBeUndefined();
      expect(ctx.meetingManager.get(meeting.id)!.poll).toBeUndefined();

      // --- agenda:deleted (item) ---
      // Add a third item then delete it, as the current item can't be.
      await runStep('agenda:added (item 3)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:add', { name: 'Third', presenters: [{ handle: 'testuser' }] });
      });
      const thirdItemId = ctx.meetingManager.get(meeting.id)!.agenda.at(-1)!.id;
      await runStep('agenda:deleted (item)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:delete', { id: thirdItemId });
      });

      // --- agenda:prologueSet (set, then clear) ---
      await runStep('agenda:prologueSet (set)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:setPrologue', { prologue: '# welcome\n\n- one\n- two' });
      });
      await runStep('agenda:prologueSet (clear)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:setPrologue', { prologue: '' });
      });

      // --- agenda:epilogueSet (set, then clear) ---
      await runStep('agenda:epilogueSet (set)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:setEpilogue', { epilogue: 'thanks **everyone**' });
      });
      await runStep('agenda:epilogueSet (clear)', driver, surrogate, meeting.id, () => {
        driver.emit('agenda:setEpilogue', { epilogue: '' });
      });

      // --- meeting:titleSet (set, then reset to the ID) ---
      await runStep('meeting:titleSet (set)', driver, surrogate, meeting.id, () => {
        driver.emit('meeting:setTitle', { title: 'TC39 plenary' });
      });
      await runStep('meeting:titleSet (reset)', driver, surrogate, meeting.id, () => {
        driver.emit('meeting:setTitle', { title: '' });
      });

      surrogate.detach();
      observerSocket.disconnect();

      // Final sanity: the version cursor advanced exactly once per
      // versioned mutation step. 34 were emitted above (23 original + the
      // retype that moves its entry + the called entry's edit + 2 prologue +
      // 2 epilogue + 2 title + the approved poll's start/stop + the start of
      // the poll that the advance closes); the 5 poll-request steps are
      // unversioned, and the bootstrap `state` doesn't bump the counter, so
      // the surrogate ends at 34.
      expect(surrogate.lastSeenVersion).toBe(34);
    });
  });

  // -- Multi-client convergence ----------------------------------------
  // The delta architecture's correctness depends on every connected
  // socket receiving the same delta in the same order. A bug that
  // emitted with `socket.emit` instead of `io.to(roomId).emit`, or one
  // that dropped a delta for a specific socket, would let two clients
  // diverge while neither's gap detection fires. The tests below
  // connect multiple surrogate observers, drive mutations from one
  // client, and assert every observer ends up byte-equal to the
  // server's state and to each other.
  describe('multi-client convergence', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    it('three surrogates converge after a sequence of mutations', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);
      const b = await joinWithSurrogate(meeting.id);
      const c = await joinWithSurrogate(meeting.id);

      // Drive a sequence of mutations of different types.
      driver.emit('agenda:add', { name: 'Item 1', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'Item 2', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: true });
      driver.emit('queue:setClosed', { closed: false });

      // Wait for every observer to have applied all four deltas.
      await Promise.all([a.surrogate.waitForVersion(4), b.surrogate.waitForVersion(4), c.surrogate.waitForVersion(4)]);

      const expected = normalise(ctx.meetingManager.get(meeting.id));
      expect(normalise(a.surrogate.state)).toEqual(expected);
      expect(normalise(b.surrogate.state)).toEqual(expected);
      expect(normalise(c.surrogate.state)).toEqual(expected);

      a.surrogate.detach();
      b.surrogate.detach();
      c.surrogate.detach();
      a.socket.disconnect();
      b.socket.disconnect();
      c.socket.disconnect();
    });

    it('a delta dropped on one socket does not affect convergence on others', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);
      const b = await joinWithSurrogate(meeting.id);

      // Drop the next delta on `a` only — `b` should still apply it
      // normally and never need a resync.
      a.surrogate.options.dropNext = true;

      driver.emit('agenda:add', { name: 'Skipped on a', presenters: [{ handle: 'testuser' }] });
      // `a` records the drop; `b` records the apply.
      await Promise.all([a.surrogate.waitForNextEvent(), b.surrogate.waitForVersion(1)]);
      expect(b.surrogate.state?.agenda).toHaveLength(1);
      expect(a.surrogate.lastSeenVersion).toBe(0); // dropped, didn't advance

      // Subsequent mutation: `a` detects a gap and resyncs; `b` applies
      // the delta normally. Both end up at version 2 and equivalent.
      driver.emit('agenda:add', { name: 'Triggers a resync', presenters: [{ handle: 'testuser' }] });
      await Promise.all([a.surrogate.waitForVersion(2), b.surrogate.waitForVersion(2)]);

      expect(a.surrogate.resyncRequestCount).toBe(1);
      expect(b.surrogate.resyncRequestCount).toBe(0);

      const expected = normalise(ctx.meetingManager.get(meeting.id));
      expect(normalise(a.surrogate.state)).toEqual(expected);
      expect(normalise(b.surrogate.state)).toEqual(expected);

      a.surrogate.detach();
      b.surrogate.detach();
      a.socket.disconnect();
      b.socket.disconnect();
    });

    it('surrogates that join late see post-mutation state via bootstrap', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);

      // Apply some mutations before the late observer joins.
      driver.emit('agenda:add', { name: 'Pre-join 1', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'Pre-join 2', presenters: [{ handle: 'testuser' }] });
      // Wait for the second mutation to land on the server before the
      // late observer joins, otherwise the bootstrap state would be
      // empty and any incoming delta would arrive in-flight.
      await new Promise<void>((resolve) => {
        const check = () => {
          if ((ctx.meetingManager.get(meeting.id)?.agenda.length ?? 0) >= 2) resolve();
          else setTimeout(check, 10);
        };
        check();
      });

      const late = await joinWithSurrogate(meeting.id);
      expect(late.surrogate.state?.agenda).toHaveLength(2);
      expect(late.surrogate.lastSeenVersion).toBe(2);

      // After joining, a further mutation arrives as a delta and applies
      // on top of the bootstrapped state.
      driver.emit('agenda:add', { name: 'Post-join', presenters: [{ handle: 'testuser' }] });
      await late.surrogate.waitForVersion(3);
      expect(late.surrogate.state?.agenda).toHaveLength(3);

      late.surrogate.detach();
      late.socket.disconnect();
    });
  });

  // -- Out-of-order delivery -------------------------------------------
  // Production sockets deliver in order, so the only way to reach the
  // application layer with deltas in a non-version order is via a
  // failure further down (a buggy proxy, a stalled connection, a
  // socket.io transport quirk, a future `transport: ['polling']`
  // fallback). The client's gap detector is the load-bearing defence:
  // if any delta arrives out of sequence, it must trigger a resync
  // and the surrogate must converge to the canonical server state.
  //
  // The tests below use the surrogate's `reorderNext` hook to
  // synthesise out-of-order arrival, then assert convergence. The
  // exact resync count is part of the assertion where it pins down a
  // useful invariant (e.g. only the gapped deltas trigger resync).
  describe('out-of-order delivery', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    it('stale agenda:reorder applied after newer one — converges via resync', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Build up a 3-item agenda that the observer can apply normally.
      driver.emit('agenda:add', { name: 'A', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'B', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'C', presenters: [{ handle: 'testuser' }] });
      await a.surrogate.waitForVersion(3);
      const idB = ctx.meetingManager.get(meeting.id)!.agenda[1].id;
      const idC = ctx.meetingManager.get(meeting.id)!.agenda[2].id;

      // The next two reorders arrive on the wire in reverse, so the
      // observer sees the newer reorder first (gap → resync) and then
      // the older one as a duplicate that gets applied by version
      // and immediately superseded when the resync state arrives.
      a.surrogate.reorderNext(2);
      driver.emit('agenda:reorder', { id: idB, afterId: null });
      driver.emit('agenda:reorder', { id: idC, afterId: null });

      await a.surrogate.waitForVersion(5);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      // Only the out-of-order delta triggered a gap; the in-order one
      // matched its expected version and applied without resync.
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('stale queue:reorder applied after newer one — converges via resync', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Two queue entries, then two reorders.
      driver.emit('queue:add', { type: 'topic', topic: 'first' });
      driver.emit('queue:add', { type: 'topic', topic: 'second' });
      await a.surrogate.waitForVersion(2);
      const ids = ctx.meetingManager.get(meeting.id)!.queue.orderedIds;

      a.surrogate.reorderNext(2);
      driver.emit('queue:reorder', { id: ids[1], afterId: null, type: 'topic' });
      driver.emit('queue:reorder', { id: ids[0], afterId: null, type: 'topic' });

      await a.surrogate.waitForVersion(4);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('stale chairs:updated applied after newer one — converges via resync', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Two chairs added back-to-back, so that the wrong order would
      // visibly diverge state.
      a.surrogate.reorderNext(2);
      driver.emit('meeting:addChair', { user: { handle: 'second' } });
      driver.emit('meeting:addChair', { user: { handle: 'third' } });

      await a.surrogate.waitForVersion(2);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      expect(a.surrogate.state?.chairIds).toHaveLength(3);
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('queue:next arrives before its prerequisite queue:add — converges via resync', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // The advance references a speaker the surrogate hasn't seen
      // added yet (in wire order). The gap detector is the only thing
      // that can save state here — applying the advance before the add
      // would mean operating on a queue entry the reducer doesn't know
      // about.
      a.surrogate.reorderNext(2);
      driver.emit('queue:add', { type: 'topic', topic: 'topic to advance to' });
      driver.emit('queue:next', { currentSpeakerEntryId: null }, () => {});

      await a.surrogate.waitForVersion(2);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      expect(a.surrogate.state?.current.speaker).toMatchObject({ topic: 'topic to advance to' });
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('after a reorder-induced resync, subsequent in-order deltas apply normally', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Step 1: induce a resync via reorder.
      a.surrogate.reorderNext(2);
      driver.emit('agenda:add', { name: 'A', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'B', presenters: [{ handle: 'testuser' }] });
      await a.surrogate.waitForVersion(2);
      expect(a.surrogate.resyncRequestCount).toBe(1);

      // Step 2: a follow-up delta should apply without another resync.
      // This pins down that the resync codepath leaves the surrogate
      // in a clean state — `lastSeenVersion` matches the server's, so
      // the next delta lands on `expected` rather than producing yet
      // another gap.
      driver.emit('agenda:add', { name: 'C', presenters: [{ handle: 'testuser' }] });
      await a.surrogate.waitForVersion(3);
      expect(a.surrogate.resyncRequestCount).toBe(1); // unchanged
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('reorder around a precondition-protected event — converges via resync', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Establish a queue entry first (in-order on the surrogate).
      driver.emit('queue:add', { type: 'topic', topic: 'first' });
      await a.surrogate.waitForVersion(1);

      // Now reorder a queue:add with a queue:next that depends on the
      // current speaker precondition. The advance arrives first on the
      // wire, but the gap detector forces a resync so we never apply
      // the advance against a stale queue.
      a.surrogate.reorderNext(2);
      driver.emit('queue:add', { type: 'topic', topic: 'second' });
      driver.emit('queue:next', { currentSpeakerEntryId: null }, () => {});

      await a.surrogate.waitForVersion(3);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      // Server should have advanced — the precondition matched at
      // emit time on the driver side (current speaker was null).
      expect(a.surrogate.state?.current.speaker).toMatchObject({ topic: 'first' });
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('three surrogates with divergent reorderings all converge to server state', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);
      const b = await joinWithSurrogate(meeting.id);
      const c = await joinWithSurrogate(meeting.id);

      // Three different permutations of the next four deltas. Each
      // surrogate's resync count varies (depending on how many gaps
      // its permutation produces) but all must converge to the same
      // final state. This is the strongest version of the convergence
      // claim: order-independence under arbitrary wire-order
      // scrambling.
      a.surrogate.reorderNext(4); // default: full reverse
      b.surrogate.reorderNext(4, [1, 3, 0, 2]);
      c.surrogate.reorderNext(4, [0, 2, 1, 3]);

      driver.emit('agenda:add', { name: 'I1', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'I2', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: true });
      driver.emit('queue:setClosed', { closed: false });

      await Promise.all([a.surrogate.waitForVersion(4), b.surrogate.waitForVersion(4), c.surrogate.waitForVersion(4)]);

      const expected = normalise(ctx.meetingManager.get(meeting.id));
      expect(normalise(a.surrogate.state)).toEqual(expected);
      expect(normalise(b.surrogate.state)).toEqual(expected);
      expect(normalise(c.surrogate.state)).toEqual(expected);
      // Each permutation produces at least one out-of-order arrival
      // (the first delivered delta has version > expected), so each
      // surrogate triggers at least one resync.
      expect(a.surrogate.resyncRequestCount).toBeGreaterThanOrEqual(1);
      expect(b.surrogate.resyncRequestCount).toBeGreaterThanOrEqual(1);
      expect(c.surrogate.resyncRequestCount).toBeGreaterThanOrEqual(1);

      a.surrogate.detach();
      b.surrogate.detach();
      c.surrogate.detach();
      a.socket.disconnect();
      b.socket.disconnect();
      c.socket.disconnect();
    });

    it('mixed-type reorder (agenda:add and meeting:nextAgendaItem) — converges via resync', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      // Create an initial agenda item the meeting can advance into.
      driver.emit('agenda:add', { name: 'I1', presenters: [{ handle: 'testuser' }] });

      const a = await joinWithSurrogate(meeting.id);
      // Surrogate joined after the first add — bootstrap seeds at v1.
      // Reorder the next two deltas (a second add and an advance).
      a.surrogate.reorderNext(2);
      driver.emit('agenda:add', { name: 'I2', presenters: [{ handle: 'testuser' }] });
      driver.emit('meeting:nextAgendaItem', { currentAgendaItemId: null }, () => {});

      await a.surrogate.waitForVersion(3);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));
      // Confirm the advance landed: agenda is no longer un-started.
      expect(a.surrogate.state?.current.agendaItemId).toEqual(expect.any(String));
      expect(a.surrogate.resyncRequestCount).toBe(1);

      a.surrogate.detach();
      a.socket.disconnect();
    });
  });

  // -- Delay / latency -------------------------------------------------
  // Drops and significant delays look the same to the gap detector
  // until enough time has passed: a delta that takes 5 s to arrive is
  // indistinguishable from a delta that's gone for the first 4.999 s.
  // The tests below distinguish the two by actually delivering the
  // late delta and asserting how the surrogate handles it.
  //
  // Three scenarios that *can't* easily be tested through the live
  // socket and are intentionally absent:
  //
  //   - **Bootstrap state arriving after deltas.** The server sends
  //     `state` as a socket joins, before any delta is broadcast
  //     to it, so a real wire can't produce this
  //     ordering without a custom transport.
  //
  //   - **Optimistic UI under delayed acks.** The client doesn't
  //     paint optimistic state for queue:add or any other emit — the
  //     UI waits for the broadcast — so there is no optimistic codepath
  //     to delay-test.
  //
  //   - **Surrogate-driven reconnect on long partition.** The
  //     surrogate's `partition` hook just buffers; it doesn't model a
  //     resync threshold. The reconnect-and-rejoin codepath is
  //     covered by the existing "reconnect re-emits state and re-seeds
  //     the surrogate" test in the gap-detection block above.
  describe('premium-tier stamping on broadcast', () => {
    it('marks premium users with isPremium:true and omits the field for non-premium users', async () => {
      // The connecting user (TEST_USER, ghUsername=testuser) is premium; the
      // second chair is not. The emitted state should carry isPremium:true
      // on the premium user and have no isPremium key at all on the other,
      // so absence stays the bandwidth-saving default.
      await ctx.appSettings.addPremiumUsername('testuser');
      const otherChair: User = githubUser({ id: 5, login: 'plainuser', name: 'Plain User', organisation: '' });
      const meeting = ctx.meetingManager.create([TEST_USER, otherChair]);

      const client = makeClient({ meetingId: meeting.id });
      const state = await waitForEvent<MeetingState>(client, 'state');

      expect(state.users[userKey(TEST_USER)].isPremium).toBe(true);
      expect('isPremium' in state.users[userKey(otherChair)]).toBe(false);
    });

    it('stamps the records that a delta carries', async () => {
      await ctx.appSettings.addPremiumUsername('testuser');
      const meeting = ctx.meetingManager.create([
        githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' }),
      ]);
      const { surrogate } = await joinWithSurrogate(meeting.id, meeting.users[meeting.chairIds[0]]);
      await joinMeeting(meeting.id);
      await vi.waitFor(() => expect(surrogate.state!.users[userKey(TEST_USER)]).toMatchObject({ isPremium: true }));
      expect(surrogate.state!.users[meeting.chairIds[0]]).not.toHaveProperty('isPremium');
    });

    it('broadcastPremiumChange re-emits state to rooms where the affected user is present', async () => {
      // Simulates an admin adding a username to the premium list: only
      // meetings whose users map contains that username should receive a
      // fresh `state` event. We hook the io.to(...).emit machinery so we
      // can count emissions per room without depending on a second
      // connected client per meeting.
      const otherUser: User = githubUser({ id: 6, login: 'about-to-be-premium', name: 'P', organisation: '' });
      const containingMeeting = ctx.meetingManager.create([TEST_USER, otherUser]);
      const unrelatedMeeting = ctx.meetingManager.create([TEST_USER]);

      const emitsPerRoom = new Map<string, number>();
      const origTo = ctx.io.to.bind(ctx.io);
      vi.spyOn(ctx.io, 'to').mockImplementation((room: string | string[]) => {
        // BroadcastOperator.to accepts string|string[]; the broadcast
        // helper only ever passes a single room id, but we narrow here
        // to satisfy the typed signature.
        const roomId = Array.isArray(room) ? room.join(',') : room;
        const real = origTo(room);
        return new Proxy(real, {
          get(target, prop, recv) {
            if (prop === 'emit') {
              return (event: string, ..._args: unknown[]) => {
                if (event === 'state') emitsPerRoom.set(roomId, (emitsPerRoom.get(roomId) ?? 0) + 1);
                return true;
              };
            }
            return Reflect.get(target, prop, recv);
          },
        });
      });

      const { broadcastPremiumChange } = await import('./socket.js');
      // broadcastPremiumChange takes a bare GitHub handle (what
      // AppSettingsManager.add/removePremiumUsername returns), since premium
      // membership is matched by handle.
      broadcastPremiumChange(ctx.io, ctx.meetingManager, ctx.appSettings, otherUser.handle!);

      expect(emitsPerRoom.get(containingMeeting.id) ?? 0).toBe(1);
      expect(emitsPerRoom.get(unrelatedMeeting.id) ?? 0).toBe(0);
    });
  });

  describe('delay and partition', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    it('a single delayed delta eventually applies and produces no resync', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      a.surrogate.delayNext('agenda:added', 100);
      driver.emit('agenda:add', { name: 'late but only one', presenters: [{ handle: 'testuser' }] });

      // Synchronously after the emit, the surrogate hasn't processed
      // the broadcast yet — the delta is parked in the delay timer.
      expect(a.surrogate.lastSeenVersion).toBe(0);

      // Wait for the timer to fire and the delta to apply normally.
      await a.surrogate.waitForVersion(1);
      // No gap was ever seen — the in-order delta arrived late but
      // alone, so there's nothing to resync from.
      expect(a.surrogate.resyncRequestCount).toBe(0);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('a delayed delta followed by a fresh one triggers gap detection on the fresh one', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Hold the next agenda:added for long enough that the follow-up
      // mutation arrives first and forces a resync.
      a.surrogate.delayNext('agenda:added', 200);
      driver.emit('agenda:add', { name: 'held', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: true });

      // The closed-changed delta is processed immediately and gaps
      // (expected v1, got v2). Resync repairs the divergence.
      await a.surrogate.waitForVersion(2);
      expect(a.surrogate.resyncRequestCount).toBe(1);
      const stateAfterResync = a.surrogate.state;
      expect(normalise(stateAfterResync)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));

      // Wait long enough that the held delta's timer has definitely
      // fired. The processDelta call on it should classify it as a
      // late duplicate (delta.version <= lastSeenVersion) and silently
      // drop it without disturbing state or counters.
      await new Promise((r) => setTimeout(r, 250));
      expect(a.surrogate.lastSeenVersion).toBe(2);
      expect(a.surrogate.resyncRequestCount).toBe(1);
      expect(normalise(a.surrogate.state)).toEqual(normalise(stateAfterResync));

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('partition flushes a buffered burst in arrival order without resyncing', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Block delivery long enough to capture the whole burst, then
      // drive five mutations of mixed types. Server processes them
      // serially on the driver's socket, so they reach the observer
      // in version order — the partition holds them while they pile
      // up.
      a.surrogate.partition(150);
      driver.emit('agenda:add', { name: 'A', presenters: [{ handle: 'testuser' }] });
      driver.emit('agenda:add', { name: 'B', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: true });
      driver.emit('agenda:add', { name: 'C', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: false });

      // Mid-partition: buffer is filling but nothing has been processed.
      await new Promise((r) => setTimeout(r, 50));
      expect(a.surrogate.lastSeenVersion).toBe(0);
      expect(a.surrogate.resyncRequestCount).toBe(0);

      // After the partition timer fires, the buffer is flushed in
      // arrival order. Every delta hits processDelta with the
      // expected version, so none triggers a gap.
      await a.surrogate.waitForVersion(5);
      expect(a.surrogate.resyncRequestCount).toBe(0);
      expect(normalise(a.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));

      a.surrogate.detach();
      a.socket.disconnect();
    });

    it('a stale delayed delta arriving after a resync is discarded as a late duplicate', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      const driver = await joinMeeting(meeting.id);
      const a = await joinWithSurrogate(meeting.id);

      // Hold v1 well past the point at which v2 arrives, gaps, and
      // the resync state event lands. By the time the timer for v1
      // fires, the surrogate's lastSeenVersion has already been
      // bumped to >= 2 by the resync, so v1 must be treated as a
      // late duplicate.
      a.surrogate.delayNext('agenda:added', 200);
      driver.emit('agenda:add', { name: 'held', presenters: [{ handle: 'testuser' }] });
      driver.emit('queue:setClosed', { closed: true });
      await a.surrogate.waitForVersion(2);

      const eventCountBeforeLate = a.surrogate.events.length;
      const versionAfterResync = a.surrogate.lastSeenVersion;
      const resyncCountAfterResync = a.surrogate.resyncRequestCount;

      // Wait through the timer. processDelta runs on the held delta
      // but takes the silent-drop branch — no events.push, no
      // state:resync, no state mutation.
      await new Promise((r) => setTimeout(r, 250));
      expect(a.surrogate.events.length).toBe(eventCountBeforeLate);
      expect(a.surrogate.lastSeenVersion).toBe(versionAfterResync);
      expect(a.surrogate.resyncRequestCount).toBe(resyncCountAfterResync);

      a.surrogate.detach();
      a.socket.disconnect();
    });
  });

  // -- Concurrent emits ------------------------------------------------
  // The existing precondition-guard tests in this file simulate
  // contention by sequencing operations server-side: chair A's mutation
  // is invoked directly via the meeting manager, then chair B emits
  // through a real socket carrying a now-stale precondition. That
  // proves the guard's logical correctness, but the actual JS event
  // loop interleaving — what the server sees when two emits arrive on
  // separate sockets at the same instant — is never exercised. The
  // tests below close that gap. Each one fires N emits on N sockets
  // through `Promise.all`, so the server's I/O dispatch picks the
  // ordering, and the precondition guards must hold under that real
  // interleaving rather than a contrived sequence.
  //
  // What is *not* covered here:
  //
  //   - **3.7 (chairs:update vs advance).** This requires two
  //     distinct authenticated identities on the same server; the
  //     test scaffolding currently authenticates every socket as the
  //     same `TEST_USER` via session middleware. Adding multi-user
  //     auth is non-trivial (it would touch `createTestServer` and
  //     the socket connection helper) and the resulting test would
  //     duplicate per-event permission checks already covered
  //     elsewhere. Left out deliberately.
  describe('concurrent emits', () => {
    const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });

    /** Convenience: emit with an ack and resolve with the response. */
    function emitWithAck(
      socket: TypedClientSocket,
      event: 'queue:next',
      payload: { currentSpeakerEntryId: string | null },
    ) {
      return new Promise<{ ok: boolean; error?: string }>((resolve) => {
        socket.emit(event, payload, resolve);
      });
    }

    /** Same shape for meeting:nextAgendaItem. */
    function emitAdvanceAgenda(socket: TypedClientSocket, currentAgendaItemId: string | null) {
      return new Promise<{ ok: boolean; error?: string }>((resolve) => {
        socket.emit('meeting:nextAgendaItem', { currentAgendaItemId }, resolve);
      });
    }

    it('two concurrent queue:next emits — exactly one wins via the precondition guard', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'First', owner);
      ctx.meetingManager.addQueueEntry(meeting.id, 'topic', 'Second', owner);

      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);

      // Both sockets see no current speaker, so both ack with the
      // same precondition. The server's per-emit handler must
      // serialise them: the first lands and updates state, the
      // second sees a now-stale precondition and rejects.
      const [r1, r2] = await emitInParallel(
        () => emitWithAck(a, 'queue:next', { currentSpeakerEntryId: null }),
        () => emitWithAck(b, 'queue:next', { currentSpeakerEntryId: null }),
      );

      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      // The loser is turned down without a reason, and sent the meeting.
      expect(failures[0]).toEqual({ ok: false });

      // Speaker advanced exactly once: head of the queue is now
      // current, queue still holds the other entry.
      const after = ctx.meetingManager.get(meeting.id)!;
      expect(after.current.speaker?.topic).toBe('First');
      expect(after.queue.orderedIds).toHaveLength(1);
    });

    it('two concurrent meeting:nextAgendaItem emits — exactly one wins via the precondition guard', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      ctx.meetingManager.addAgendaItem(meeting.id, 'I1', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'I2', [owner]);

      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);

      const [r1, r2] = await emitInParallel(
        () => emitAdvanceAgenda(a, null),
        () => emitAdvanceAgenda(b, null),
      );

      const successes = [r1, r2].filter((r) => r.ok);
      const failures = [r1, r2].filter((r) => !r.ok);
      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].error).toMatch(/another chair just did/);

      const after = ctx.meetingManager.get(meeting.id)!;
      expect(after.current.agendaItemId).toBe(after.agenda[0].id);
    });

    it('two concurrent agenda:reorder emits on different items — both succeed and observers converge', async () => {
      const meeting = openedBefore(ctx.meetingManager.create([owner]));
      ctx.meetingManager.addAgendaItem(meeting.id, 'A', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'B', [owner]);
      ctx.meetingManager.addAgendaItem(meeting.id, 'C', [owner]);

      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);
      const observer = await joinWithSurrogate(meeting.id);

      const seed = ctx.meetingManager.get(meeting.id)!;
      const idB = seed.agenda[1].id;
      const idC = seed.agenda[2].id;

      // Both reorders move different items. agenda:reorder has no
      // ack and no version-style precondition, so both should land
      // and the server's serialisation order determines the final
      // arrangement. The strong assertion is convergence: an
      // observer surrogate ends byte-equal to the canonical state.
      a.emit('agenda:reorder', { id: idB, afterId: null });
      b.emit('agenda:reorder', { id: idC, afterId: null });

      await observer.surrogate.waitForVersion(2);
      expect(normalise(observer.surrogate.state)).toEqual(normalise(ctx.meetingManager.get(meeting.id)));

      observer.surrogate.detach();
      observer.socket.disconnect();
    });

    it('two concurrent queue:add emits — both entries land and observers converge', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);
      const observer = await joinWithSurrogate(meeting.id);

      // queue:add of `topic` type has no precondition; concurrent
      // adds should not interfere with each other. This is the
      // "false positive" half of the guard: a guard that rejected
      // both would silently lose an entry.
      a.emit('queue:add', { type: 'topic', topic: 'from a' });
      b.emit('queue:add', { type: 'topic', topic: 'from b' });

      await observer.surrogate.waitForVersion(2);
      const final = ctx.meetingManager.get(meeting.id)!;
      expect(final.queue.orderedIds).toHaveLength(2);
      const topics = final.queue.orderedIds.map((id) => final.queue.entries[id].topic).sort();
      expect(topics).toEqual(['from a', 'from b']);
      expect(normalise(observer.surrogate.state)).toEqual(normalise(final));

      observer.surrogate.detach();
      observer.socket.disconnect();
    });

    /** Seed a meeting's queue via real emits, and wait for them all to land. */
    async function seedQueue(driver: TypedClientSocket, meetingId: string, topics: string[]) {
      for (const topic of topics) driver.emit('queue:add', { type: 'topic', topic });
      await new Promise<void>((resolve) => {
        const check = () => {
          if ((ctx.meetingManager.get(meetingId)?.queue.orderedIds.length ?? 0) >= topics.length) resolve();
          else setTimeout(check, 5);
        };
        check();
      });
    }

    it('concurrent queue:add and queue:next — final state is internally consistent', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      // Seed via real emit so the user record on `meeting.users` matches
      // what the session-driven mutations below will produce.
      await seedQueue(driver, meeting.id, ['pre-existing']);

      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);
      const observer = await joinWithSurrogate(meeting.id);

      // Whichever lands first determines the outcome:
      //   - add then advance: queue has the new entry, speaker is
      //     the pre-existing one.
      //   - advance then add: speaker is the pre-existing one,
      //     queue has the new entry.
      // Either way: speaker is the pre-existing entry, queue holds
      // exactly the new entry. Pin that down.
      a.emit('queue:add', { type: 'topic', topic: 'added concurrently' });
      const advanceAck = emitWithAck(b, 'queue:next', { currentSpeakerEntryId: null });

      const ack = await advanceAck;
      // The advance always succeeds — there's a queue entry to pop
      // (either pre-existing alone, or with the new entry behind it).
      expect(ack.ok).toBe(true);

      // Bootstrap is at v1 (after the seed emit). Add and advance
      // produce v2 and v3.
      await observer.surrogate.waitForVersion(3);
      const final = ctx.meetingManager.get(meeting.id)!;
      expect(final.current.speaker?.topic).toBe('pre-existing');
      expect(final.queue.orderedIds).toHaveLength(1);
      expect(final.queue.entries[final.queue.orderedIds[0]].topic).toBe('added concurrently');
      expect(normalise(observer.surrogate.state)).toEqual(normalise(final));

      observer.surrogate.detach();
      observer.socket.disconnect();
    });

    it('concurrent queue:next and queue:edit on a non-head entry — both succeed, no lost edit', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);
      await seedQueue(driver, meeting.id, ['head', 'second']);
      const seedQueueIds = ctx.meetingManager.get(meeting.id)!.queue.orderedIds;
      const secondId = seedQueueIds[1];

      const a = await joinMeeting(meeting.id);
      const b = await joinMeeting(meeting.id);
      const observer = await joinWithSurrogate(meeting.id);

      // Advance pops the head; edit modifies the second entry's
      // topic. The two operations target disjoint state so neither
      // should clobber the other regardless of order.
      const [advance] = await emitInParallel(
        () => emitWithAck(a, 'queue:next', { currentSpeakerEntryId: null }),
        () =>
          new Promise<void>((resolve) => {
            b.emit('queue:edit', { id: secondId, topic: 'second (edited)' });
            // queue:edit has no ack; resolve once the server has had
            // a chance to process it. Convergence on the observer
            // pins down whether the edit actually landed.
            setImmediate(resolve);
          }),
      );

      expect(advance.ok).toBe(true);
      // Bootstrap is at v2 (after two seed emits). Advance and edit
      // produce v3 and v4.
      await observer.surrogate.waitForVersion(4);
      const final = ctx.meetingManager.get(meeting.id)!;
      expect(final.current.speaker?.topic).toBe('head');
      expect(final.queue.orderedIds).toEqual([secondId]);
      expect(final.queue.entries[secondId].topic).toBe('second (edited)');
      expect(normalise(observer.surrogate.state)).toEqual(normalise(final));

      observer.surrogate.detach();
      observer.socket.disconnect();
    });

    it('storm: ten concurrent queue:add emits — all land, version sequence is contiguous', async () => {
      const meeting = openedBefore(createRunningMeeting([owner]));
      const observer = await joinWithSurrogate(meeting.id);

      // Ten distinct sockets, each firing a queue:add at the same
      // microtask tick. The server processes them serially but in
      // arbitrary order. Final queue size must be exactly ten, and
      // the observer's lastSeenVersion must be exactly ten — a
      // dropped or merged delta would surface as a wrong count or
      // a contiguity gap.
      const sockets = await Promise.all(Array.from({ length: 10 }, () => joinMeeting(meeting.id)));
      const thunks = sockets.map(
        (s, i) => () =>
          new Promise<void>((resolve) => {
            s.emit('queue:add', { type: 'topic', topic: `entry ${i}` });
            setImmediate(resolve);
          }),
      );
      await emitInParallel(...thunks);

      await observer.surrogate.waitForVersion(10);
      const final = ctx.meetingManager.get(meeting.id)!;
      expect(final.queue.orderedIds).toHaveLength(10);
      expect(final.operational.version).toBe(10);
      // Surrogate's events log every applied delta with its version;
      // contiguity from v1..v10 means no broadcast was lost.
      const appliedVersions = observer.surrogate.events.filter((e) => e.event === 'queue:added').map((e) => e.version);
      expect(appliedVersions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(normalise(observer.surrogate.state)).toEqual(normalise(final));

      observer.surrogate.detach();
      observer.socket.disconnect();
    });
  });

  describe('logging what became of an event', () => {
    let capture: ReturnType<typeof captureLog>;
    beforeEach(() => void (capture = captureLog()));
    afterEach(() => capture.restore());

    const participant = githubUser({ id: 2, login: 'participant' });
    const refusals = () => capture.entries('socket_event_refused');

    it('says which event was refused, whose it was, and why, with or without an ack', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id, participant);
      await client.emitWithAck('meeting:setTitle', { title: 'Mine' });
      const refused = waitForEvent<string>(client, 'error');
      client.emit('queue:setClosed', { closed: true });
      await refused;

      const common = { severity: 'INFO', meetingId: meeting.id, user: { accountId: '2', handle: 'participant' } };
      expect(refusals()).toMatchObject([
        { ...common, event: 'meeting:setTitle', reason: 'Only chairs can rename the meeting.' },
        { ...common, event: 'queue:setClosed', reason: 'Only chairs can open or close the queue.' },
      ]);
      // Each follows the entry for its event, and names the same connection.
      expect(refusals().map((e) => e.socketId)).toEqual(capture.entries('socket_event').map((e) => e.socketId));
    });

    // Refusals that depend on the state of the meeting, for events without an ack.
    it('logs why each event that asks for what can’t be done was refused', async () => {
      const { meetingManager } = ctx;
      const meeting = createRunningMeeting([TEST_USER]);
      const chair = await joinMeeting(meeting.id);
      const client = await joinMeeting(meeting.id, participant);
      const ownEom = meetingManager.addQueueEntry(meeting.id, 'reply', 'Agreed (EOM)', participant)!.id;
      const chairsEom = meetingManager.addQueueEntry(meeting.id, 'reply', 'Agreed (EOM)', TEST_USER)!.id;
      const chairsTopic = meetingManager.addQueueEntry(meeting.id, 'topic', 'A topic', TEST_USER)!.id;
      const options = [
        { emoji: '👍', label: 'Yes' },
        { emoji: '👎', label: 'No' },
      ];
      const chairsRequest = meetingManager.requestPoll(meeting.id, options, TEST_USER, 'A poll', true)!.id;

      /** Send an event that is refused, and check that its sender is told the reason that is logged. */
      const expectRefusal = async (
        sender: typeof client,
        event:
          'agenda:delete' | 'session:delete' | 'queue:support' | 'queue:remove' | 'poll:react' | 'poll:dismissRequest',
        payload: object,
        reason: string,
      ) => {
        const refused = waitForEvent<string>(sender, 'error');
        (sender.emit as (event: string, payload: object) => void)(event, payload);
        expect(await refused).toBe(reason);
        expect(refusals().at(-1)).toMatchObject({ severity: 'INFO', meetingId: meeting.id, event, reason });
      };

      const currentItem = { id: meeting.current.agendaItemId };
      const gone = { id: 'gone' };
      await expectRefusal(chair, 'agenda:delete', currentItem, 'You can’t delete the current agenda item.');
      await expectRefusal(chair, 'agenda:delete', gone, 'Couldn’t delete the item, as another chair already has.');
      await expectRefusal(chair, 'session:delete', gone, 'Couldn’t delete the session, as another chair already has.');

      const support = (id: string) => ({ id, supported: true });
      const supportGone = 'Couldn’t do that, as the entry is no longer in the queue.';
      await expectRefusal(client, 'queue:support', support('gone'), supportGone);
      await expectRefusal(client, 'queue:support', support(chairsTopic), 'You can only +1 an EOM entry.');
      await expectRefusal(client, 'queue:support', support(ownEom), 'You can’t +1 your own queue entry.');
      const full = vi
        .spyOn(meetingManager, 'capacityError')
        .mockReturnValueOnce('This meeting has all the +1s it can.');
      onTestFinished(() => full.mockRestore());
      await expectRefusal(client, 'queue:support', support(chairsEom), 'This meeting has all the +1s it can.');

      const removeGone = 'Couldn’t delete the entry, as it’s no longer in the queue.';
      await expectRefusal(client, 'queue:remove', gone, removeGone);
      await expectRefusal(client, 'queue:remove', { id: chairsTopic }, 'You can only delete your own queue entries.');

      const vote = { optionId: 'gone', reacted: true };
      await expectRefusal(client, 'poll:react', vote, 'Couldn’t count your vote, as the poll has closed.');
      const requestGone = 'Couldn’t do that, as the request just changed.';
      await expectRefusal(client, 'poll:dismissRequest', gone, requestGone);
      const chairsOnly = 'Only chairs can dismiss a poll request.';
      await expectRefusal(client, 'poll:dismissRequest', { id: chairsRequest }, chairsOnly);
    });

    it('still names the event once the handler has waited for something', async () => {
      vi.stubEnv('GITHUB_CLIENT_ID', 'test-client-id');
      vi.stubEnv('GITHUB_CLIENT_SECRET', 'test-client-secret');
      let finishLookup!: (user: User) => void;
      const lookedUp = vi
        .spyOn(githubProvider, 'resolveByHandle')
        .mockReturnValue(new Promise((resolve) => (finishLookup = resolve)));
      onTestFinished(() => {
        lookedUp.mockRestore();
        vi.unstubAllEnvs();
        resetKnownUsersForTesting();
      });
      const meeting = ctx.meetingManager.create([TEST_USER, participant]);
      const client = await joinMeeting(meeting.id);
      const refused = waitForEvent<string>(client, 'error');
      client.emit('meeting:addChair', { user: { handle: 'looked-up-slowly' } });
      await vi.waitFor(() => expect(lookedUp).toHaveBeenCalled());

      // Another event comes and goes, and the sender stops being a chair, meanwhile.
      await client.emitWithAck('meeting:setTitle', { title: 'Renamed' });
      ctx.meetingManager.removeChair(meeting.id, userKey(TEST_USER));
      finishLookup(githubUser({ id: 501, login: 'looked-up-slowly' }));
      await refused;
      expect(refusals()).toMatchObject([
        { event: 'meeting:addChair', reason: 'Only chairs or admins can change the chairs.' },
      ]);
    });

    it('notes an advance that another chair’s beat, which its sender is given no reason for', async () => {
      const meeting = createRunningMeeting([TEST_USER]);
      const client = await joinMeeting(meeting.id);
      const answer = await client.emitWithAck('queue:next', { currentSpeakerEntryId: 'out-of-date' });
      expect(answer).toEqual({ ok: false });
      expect(refusals()).toMatchObject([{ event: 'queue:next', reason: expect.stringMatching(/out of date/) }]);
    });

    it('warns of a meeting that is over its size budget, and can’t be added to', async () => {
      const meeting = ctx.meetingManager.create([TEST_USER]);
      const client = await joinMeeting(meeting.id);
      ctx.meetingManager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      await client.emitWithAck('agenda:add', { name: 'One more', presenters: [] });
      expect(refusals()).toMatchObject([
        {
          severity: 'WARNING',
          event: 'agenda:add',
          meetingId: meeting.id,
          reason: expect.stringMatching(/size limit/),
        },
      ]);
    });
  });

  // -- Emit semantics: deliberate at-least-once -----------------------
  // The protocol does NOT guarantee exactly-once delivery for
  // client-to-server emits. There are no idempotency keys and no
  // server-side request-ID dedup; each emit handler runs once per
  // packet and creates whatever state it creates. For
  // precondition-guarded events (queue:next, meeting:nextAgendaItem)
  // and natural state-setters (queue:edit, queue:closedChanged,
  // meeting:addChair) this is invisible — duplicate emits collapse
  // via stale preconditions or overwrite-with-the-same-value. For
  // *append* events like queue:add it isn't: two emits create two
  // entries. The protection against accidental double-submits is
  // client-side (forms close on submit, advance buttons debounce) —
  // not a wire-level guarantee.
  //
  // The test below pins this design choice down. If a future change
  // adds server-side dedup (idempotency keys, request IDs, content
  // hashing), this test will fail and force a deliberate update —
  // which is the point. It's a tripwire, not a behaviour we're
  // celebrating.
  describe('at-least-once emit semantics', () => {
    it('two queue:add emits on the same socket create two distinct entries', async () => {
      const owner = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: 'Test Org' });
      const meeting = openedBefore(createRunningMeeting([owner]));
      const driver = await joinMeeting(meeting.id);

      // Same socket, same payload, fired back-to-back without any
      // intervening await. Socket.IO processes them serially and the
      // queue:add handler is invoked twice, each creating its own
      // UUID-keyed entry.
      driver.emit('queue:add', { type: 'topic', topic: 'duplicate' });
      driver.emit('queue:add', { type: 'topic', topic: 'duplicate' });

      // Wait until both have landed server-side. Polling here rather
      // than relying on a surrogate keeps the test focused on the
      // server's at-least-once semantics — what reaches the meeting
      // state is the assertion that pins down the design.
      await new Promise<void>((resolve) => {
        const check = () => {
          if ((ctx.meetingManager.get(meeting.id)?.queue.orderedIds.length ?? 0) >= 2) resolve();
          else setTimeout(check, 5);
        };
        check();
      });

      const final = ctx.meetingManager.get(meeting.id)!;
      // Both emits produced an entry — they are distinguishable only
      // by their server-assigned UUIDs.
      expect(final.queue.orderedIds).toHaveLength(2);
      const topics = final.queue.orderedIds.map((id) => final.queue.entries[id].topic);
      expect(topics).toEqual(['duplicate', 'duplicate']);
      expect(final.queue.orderedIds[0]).not.toBe(final.queue.orderedIds[1]);
    });
  });
});
