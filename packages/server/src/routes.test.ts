import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import session from 'express-session';
import type { AgendaDocumentEntry, AgendaItem, CurrentContext, MyMeetingSummary, User } from '@tcq/shared';
import {
  asUserKey,
  MS_PER_MINUTE,
  userKey,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_FILE_BYTES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_CLIENT_ERROR_EVENT_BYTES,
  MAX_MEETING_TITLE_LENGTH,
  MAX_PRESENTERS_PER_ITEM,
  MAX_USER_HANDLE_LENGTH,
} from '@tcq/shared';
import { MeetingManager, MAX_MEETING_USERS, MEETING_SIZE_BUDGET_BYTES } from './meetings.js';
import { providerById } from './auth/registry.js';
import { RATE_LIMITS } from './rateLimit.js';
import { setPublicFetchForTesting, PublicFetchError } from './publicFetch.js';
import { getErrorCount } from './errorBuffer.js';
import { errorHandler } from './errorHandler.js';
import { githubProvider } from './auth/github.js';
import { githubUser } from './auth/githubUser.js';
import { googleUser } from './auth/googleUser.js';
import { mockUserFromLogin } from './mockUser.js';
import { createMeetingRoutes } from './routes.js';
import { toSessionUser } from './session.js';
import { setFetchForTesting, resetDirectoryForTesting } from './githubDirectory.js';
import { captureLog } from './test/captureLog.js';
import { InMemoryStore } from './test/inMemoryStore.js';
import { AppSettingsManager } from './appSettingsManager.js';
import { InMemoryAppSettingsStore } from './test/inMemoryAppSettingsStore.js';
import * as socket from './socket.js';

/** Shared no-op AppSettingsManager for tests that don't exercise premium flow. */
function emptyAppSettings(): AppSettingsManager {
  return new AppSettingsManager(new InMemoryAppSettingsStore());
}

/**
 * Helper: make a request to the Express app without starting a real HTTP server.
 * Uses the built-in fetch against a dynamically assigned port.
 */
const TEST_USER: User = githubUser({ id: 1, login: 'testuser', name: 'Test User', organisation: '' });
const CHAIR = userKey(TEST_USER);

/** POST `body` to one of a meeting's endpoints for importing an agenda. */
function postImport(
  baseUrl: string,
  meetingId: string,
  endpoint: 'read-agenda' | 'read-agenda-file' | 'import-agenda',
  body: object,
): Promise<Response> {
  return fetch(`${baseUrl}/api/meetings/${meetingId}/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * Import everything in the agenda at a URL, or in a file, as the app does for a
 * chair who keeps every entry: read it, then add what that found. Returns the
 * answer to the second request, or to the first if it was refused.
 */
async function importWhole(
  baseUrl: string,
  meetingId: string,
  document: { url: string } | { source: string },
  options: { slotIntoSessions?: boolean } = {},
): Promise<Response> {
  const read = await postImport(baseUrl, meetingId, 'url' in document ? 'read-agenda' : 'read-agenda-file', document);
  if (!read.ok) return read;
  const { entries } = await read.json();
  return postImport(baseUrl, meetingId, 'import-agenda', { entries, ...options });
}

function createTestApp(meetingManager: MeetingManager, user: User = TEST_USER) {
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
  app.use((req, _res, next) => {
    if (!req.session.user) req.session.user = toSessionUser(user);
    next();
  });
  app.use(
    '/api',
    createMeetingRoutes(
      meetingManager,
      {
        to: () => ({ emit: () => {} }),
        in: () => ({ disconnectSockets: () => {} }),
      } as any,
      emptyAppSettings(),
    ),
  );
  return app;
}

/** Start the app on a random port and return the base URL + close function. */
async function listen(app: express.Express): Promise<{ baseUrl: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://localhost:${port}`,
        close: () => server.close(),
      });
    });
  });
}

describe('Meeting REST routes', () => {
  let manager: MeetingManager;
  let baseUrl: string;
  let close: () => void;

  beforeEach(async () => {
    manager = new MeetingManager(new InMemoryStore());
    const app = createTestApp(manager);
    ({ baseUrl, close } = await listen(app));

    // Return a cleanup that closes the server
    return () => close();
  });

  describe('GET /api/me', () => {
    it('returns the mock user', async () => {
      const res = await fetch(`${baseUrl}/api/me`);
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.handle).toBe('testuser');
      expect(body.name).toBe('Test User');
    });
  });

  describe('POST /api/meetings', () => {
    it('creates a meeting and returns it with a word-based ID', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: 'testuser' }] }),
      });

      expect(res.status).toBe(201);

      const body = await res.json();
      expect(body.id).toMatch(/^[a-z]+(-[a-z]+)+$/);
      expect(body.chairIds).toHaveLength(1);
      // The lone chair `testuser` matches the session user, so the stored
      // key is the session user's numeric-id key.
      expect(body.chairIds[0]).toBe(userKey(TEST_USER));
      expect(body.agenda).toEqual([]);
      expect(body.queue.orderedIds).toEqual([]);
    });

    it('logs which meeting was created, and by whom', async () => {
      const capture = captureLog();
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: 'testuser' }] }),
      });
      capture.restore();
      expect(capture.entries('meeting_created')).toEqual([
        expect.objectContaining({
          severity: 'INFO',
          meetingId: (await res.json()).id,
          user: expect.objectContaining({ accountId: '1', handle: 'testuser' }),
        }),
      ]);
    });

    it('returns 400 when chairs is missing', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(400);
    });

    it('returns 400 when chairs is empty', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [] }),
      });

      expect(res.status).toBe(400);
    });

    // Users may copy GitHub-style `@handle` strings into the chair input;
    // the schema strips a leading `@` and surrounding whitespace so the
    // resolved chair matches the bare username.
    it('accepts a leading @ and surrounding whitespace on chair usernames', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: ' @testuser ' }, { handle: '@ alice' }] }),
      });

      expect(res.status).toBe(201);
      const body = await res.json();
      // `testuser` resolves to the session user; `alice` (not the session
      // user, mock-auth mode) resolves via the seed-aware mock helper to a
      // numeric-id key.
      expect(body.chairIds).toEqual([userKey(TEST_USER), userKey(mockUserFromLogin('alice'))]);
    });

    it('stores a trimmed title when one is given', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: 'testuser' }], title: '  TC39 plenary  ' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.title).toBe('TC39 plenary');
      expect(manager.get(body.id)?.title).toBe('TC39 plenary');
    });

    it('titles a meeting with its ID when the title is blank or missing', async () => {
      for (const extra of [{ title: '   ' }, {}]) {
        const res = await fetch(`${baseUrl}/api/meetings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chairs: [{ handle: 'testuser' }], ...extra }),
        });

        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.title).toBe(body.id);
      }
    });

    it('returns 400 when the title is too long', async () => {
      const res = await fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: 'testuser' }], title: 'a'.repeat(MAX_MEETING_TITLE_LENGTH + 1) }),
      });

      expect(res.status).toBe(400);
      expect(manager.listAll()).toEqual([]);
    });
  });

  // Someone may type an ID that they were read out, or a phone may capitalise
  // it, and one that is all capitals makes a smaller QR code.
  it('finds a meeting by its ID in any letter case', async () => {
    const meeting = manager.create([TEST_USER]);
    const id = meeting.id.toUpperCase();
    expect((await fetch(`${baseUrl}/api/meetings/${id}/log`)).status).toBe(200);

    const imported = await importWhole(baseUrl, id, { source: JSON.stringify([{ type: 'topic', name: 'Imported' }]) });
    expect(imported.status).toBe(200);
    expect(meeting.agenda).toHaveLength(1);
  });

  describe('GET /api/my-meetings', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('returns 401 when unauthenticated', async () => {
      // Build a parallel app without the auto-login middleware so the
      // session has no user attached.
      const app = express();
      app.use(express.json());
      app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
      app.use(
        '/api',
        createMeetingRoutes(
          manager,
          {
            to: () => ({ emit: () => {} }),
            in: () => ({ disconnectSockets: () => {} }),
          } as any,
          emptyAppSettings(),
        ),
      );
      const { baseUrl: noAuthUrl, close: noAuthClose } = await listen(app);
      try {
        const res = await fetch(`${noAuthUrl}/api/my-meetings`);
        expect(res.status).toBe(401);
      } finally {
        noAuthClose();
      }
    });

    it('returns meetings where the caller is a chair', async () => {
      const meeting = manager.create([TEST_USER]);
      const res = await fetch(`${baseUrl}/api/my-meetings`);
      expect(res.status).toBe(200);
      const body = await res.json();
      // Creating the meeting is its first activity.
      expect(body).toEqual([
        {
          id: meeting.id,
          title: meeting.id,
          lastActivity: meeting.createdAt,
          currentConnections: 0,
          status: 'not-started',
          role: 'chair',
        },
      ]);
    });

    it('returns meetings where the caller appears only in meeting.users (e.g. as a presenter)', async () => {
      // A different user is the chair; the caller is added separately to
      // `users` to model "named on an agenda item" without ever joining.
      const other: User = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      const meeting = manager.create([other]);
      meeting.users[userKey(TEST_USER)] = TEST_USER;

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([
        {
          id: meeting.id,
          title: meeting.id,
          lastActivity: meeting.createdAt,
          currentConnections: 0,
          status: 'not-started',
        },
      ]);
    });

    it('returns meetings where the caller appears only in participantIds', async () => {
      // Caller is not in `users` (so not a chair/presenter/queued user) but
      // is recorded as having joined via socket. Guarantees the
      // participantIds branch of the filter is exercised.
      const other: User = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      const meeting = manager.create([other]);
      meeting.participantIds.push(userKey(TEST_USER));

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([
        {
          id: meeting.id,
          title: meeting.id,
          lastActivity: meeting.createdAt,
          currentConnections: 0,
          status: 'not-started',
        },
      ]);
    });

    it('excludes meetings where the caller is unrelated', async () => {
      const other: User = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      manager.create([other]);

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([]);
    });

    it('reports the last activity alongside the live count while sockets are connected', async () => {
      const meeting = manager.create([TEST_USER]);
      meeting.operational.lastActivityTime = '2026-01-02T03:04:05.000Z';
      vi.spyOn(socket, 'getActiveConnectionCount').mockImplementation((id) => (id === meeting.id ? 3 : 0));

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([
        {
          id: meeting.id,
          title: meeting.id,
          lastActivity: '2026-01-02T03:04:05.000Z',
          currentConnections: 3,
          status: 'not-started',
          role: 'chair',
        },
      ]);
    });

    it('reports the last activity rather than the last connection', async () => {
      const meeting = manager.create([TEST_USER]);
      meeting.operational.lastActivityTime = '2026-01-02T03:04:05.000Z';
      meeting.operational.lastConnectionTime = '2026-03-04T05:06:07.000Z';

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([
        {
          id: meeting.id,
          title: meeting.id,
          lastActivity: '2026-01-02T03:04:05.000Z',
          currentConnections: 0,
          status: 'not-started',
          role: 'chair',
        },
      ]);
    });

    it("reports the meeting's title and the name of the agenda item under discussion", async () => {
      const meeting = manager.create([TEST_USER], 'TC39 plenary');
      meeting.agenda.push(
        { kind: 'item', id: 'item-1', name: 'Iterator helpers', presenterIds: [] },
        { kind: 'item', id: 'item-2', name: '**Decimal** for Stage 2', presenterIds: [] },
      );
      meeting.current.startedAt = '2026-01-02T03:04:05.000Z';
      meeting.current.agendaItemId = 'item-2';

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body).toEqual([
        {
          id: meeting.id,
          title: 'TC39 plenary',
          lastActivity: meeting.createdAt,
          currentConnections: 0,
          status: 'in-progress',
          currentAgendaItemName: '**Decimal** for Stage 2',
          role: 'chair',
        },
      ]);
    });

    it("reports the caller's role: chair over presenter, and none for anyone who only joined", async () => {
      const key = userKey(TEST_USER);
      const other: User = githubUser({ id: 2, login: 'other', name: 'Other', organisation: '' });
      const presentedByCaller = (): AgendaItem => ({
        kind: 'item',
        id: 'item-1',
        name: 'Iterator helpers',
        presenterIds: [key],
      });
      // Chaired by the caller, who also presents its item.
      const chaired = manager.create([TEST_USER]);
      chaired.agenda.push(presentedByCaller());
      const presented = manager.create([other]);
      presented.users[key] = TEST_USER;
      presented.agenda.push(presentedByCaller());
      const joined = manager.create([other]);
      joined.participantIds.push(key);

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body: { id: string; role?: string }[] = await res.json();
      const byId = new Map(body.map((m) => [m.id, m]));
      expect(byId.get(chaired.id)?.role).toBe('chair');
      expect(byId.get(presented.id)?.role).toBe('presenter');
      expect(byId.get(joined.id)).not.toHaveProperty('role');
    });

    it('reports whether each meeting has started, is in progress, or has concluded', async () => {
      const create = (current: Partial<CurrentContext>) => {
        const meeting = manager.create([TEST_USER]);
        meeting.agenda.push({ kind: 'item', id: 'item-1', name: 'Iterator helpers', presenterIds: [] });
        Object.assign(meeting.current, current);
        return meeting.id;
      };
      const startedAt = '2026-01-02T03:04:05.000Z';
      const notStarted = create({});
      const discussing = create({ startedAt, agendaItemId: 'item-1' });
      // No item is current during a pause, as before the start and after the
      // end, but the meeting is still under way.
      const paused = create({ startedAt, paused: { afterId: 'item-1', since: '2026-01-02T04:04:05.000Z' } });
      // Started, but with no item current: past the final one.
      const concluded = create({ startedAt });

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body: MyMeetingSummary[] = await res.json();
      expect(Object.fromEntries(body.map((m) => [m.id, m.status]))).toEqual({
        [notStarted]: 'not-started',
        [discussing]: 'in-progress',
        [paused]: 'in-progress',
        [concluded]: 'concluded',
      });
    });

    it('hides soft-deleted meetings even when the caller is associated with them', async () => {
      // A meeting the caller chairs disappears from My Meetings the
      // instant it is soft-deleted by an admin.
      const live = manager.create([TEST_USER]);
      const deleted = manager.create([TEST_USER]);
      await manager.softDelete(deleted.id);

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body.map((m: { id: string }) => m.id)).toEqual([live.id]);
    });

    it('sorts by last activity, most recent first, regardless of live connections', async () => {
      const stale = manager.create([TEST_USER]);
      stale.operational.lastActivityTime = '2026-01-01T00:00:00.000Z';
      const recent = manager.create([TEST_USER]);
      recent.operational.lastActivityTime = '2026-03-01T00:00:00.000Z';
      // Connected, and connected more recently than anyone else, but with
      // activity older than `recent`'s.
      const connected = manager.create([TEST_USER]);
      connected.operational.lastActivityTime = '2026-02-01T00:00:00.000Z';
      connected.operational.lastConnectionTime = '2026-04-01T00:00:00.000Z';
      vi.spyOn(socket, 'getActiveConnectionCount').mockImplementation((id) => (id === connected.id ? 2 : 0));

      const res = await fetch(`${baseUrl}/api/my-meetings`);
      const body = await res.json();
      expect(body.map((m: { id: string }) => m.id)).toEqual([recent.id, connected.id, stale.id]);
    });
  });

  describe('GET /api/meetings/:id/log', () => {
    it('returns 404 for a non-existent meeting', async () => {
      const res = await fetch(`${baseUrl}/api/meetings/no-such-meeting/log`);
      expect(res.status).toBe(404);
    });

    it('returns 404 for a soft-deleted meeting', async () => {
      const meeting = manager.create([TEST_USER]);
      await manager.softDelete(meeting.id);

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log`);
      expect(res.status).toBe(404);
    });

    it('reads a log that isn’t in memory', async () => {
      const meeting = manager.create([TEST_USER]);
      const entry = manager.appendLog(meeting.id, {
        type: 'meeting-started',
        timestamp: new Date().toISOString(),
        chairId: userKey(TEST_USER),
      });
      await manager.flush();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
      manager.unloadIdleLogs();
      clock.mockRestore();
      expect(manager.isLogLoaded(meeting.id)).toBe(false);

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log`);
      expect(await res.json()).toEqual([entry]);
    });

    it('returns the empty array and an empty log’s ETag for a meeting with no log entries', async () => {
      const meeting = manager.create([githubUser({ id: 10, login: 'a', name: 'A', organisation: '' })]);
      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log`);
      expect(res.status).toBe(200);
      expect(res.headers.get('ETag')).toBe('""');
      expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
      const body = await res.json();
      expect(body).toEqual([]);
    });

    it('returns all entries on a fresh fetch and exposes the latest id as the ETag', async () => {
      const meeting = manager.create([githubUser({ id: 10, login: 'a', name: 'A', organisation: '' })]);
      const e1 = manager.appendLog(meeting.id, {
        type: 'meeting-started',
        timestamp: '2026-01-01T00:00:00.000Z',
        chairId: asUserKey('a'),
      });
      const e2 = manager.appendLog(meeting.id, {
        type: 'agenda-item-started',
        timestamp: '2026-01-01T00:01:00.000Z',
        chairId: asUserKey('a'),
        itemName: 'First',
        itemPresenterIds: [asUserKey('a')],
      });

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log`);
      expect(res.status).toBe(200);
      expect(res.headers.get('ETag')).toBe(`"${e2!.id}"`);
      const body = await res.json();
      expect(body).toHaveLength(2);
      expect(body[0].id).toBe(e1!.id);
      expect(body[1].id).toBe(e2!.id);
    });

    it('returns 304 when If-None-Match matches the current ETag', async () => {
      const meeting = manager.create([githubUser({ id: 10, login: 'a', name: 'A', organisation: '' })]);
      const entry = manager.appendLog(meeting.id, {
        type: 'meeting-started',
        timestamp: '2026-01-01T00:00:00.000Z',
        chairId: asUserKey('a'),
      });

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log`, {
        headers: { 'If-None-Match': `"${entry!.id}"` },
      });
      expect(res.status).toBe(304);
    });

    it('returns only entries after the cursor when ?since is provided', async () => {
      const meeting = manager.create([githubUser({ id: 10, login: 'a', name: 'A', organisation: '' })]);
      const e1 = manager.appendLog(meeting.id, {
        type: 'meeting-started',
        timestamp: '2026-01-01T00:00:00.000Z',
        chairId: asUserKey('a'),
      });
      const e2 = manager.appendLog(meeting.id, {
        type: 'agenda-item-started',
        timestamp: '2026-01-01T00:01:00.000Z',
        chairId: asUserKey('a'),
        itemName: 'First',
        itemPresenterIds: [asUserKey('a')],
      });

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log?since=${e1!.id}`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toHaveLength(1);
      expect(body[0].id).toBe(e2!.id);
    });

    it('answers 410 when the log no longer has the ?since entry, rather than sending entries the client may have', async () => {
      const meeting = manager.create([githubUser({ id: 10, login: 'a', name: 'A', organisation: '' })]);
      manager.appendLog(meeting.id, {
        type: 'meeting-started',
        timestamp: '2026-01-01T00:00:00.000Z',
        chairId: asUserKey('a'),
      });

      const res = await fetch(`${baseUrl}/api/meetings/${meeting.id}/log?since=removed-entry`);
      expect(res.status).toBe(410);
    });
  });

  describe('POST /api/meetings/:id/read-agenda and read-agenda-file', () => {
    const agendaFile: AgendaDocumentEntry[] = [
      { type: 'session', name: 'Morning', capacity: 60 },
      { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 5 },
      { type: 'topic', name: 'Updates' },
    ];
    const readFile = (meetingId: string, entries: object[]) =>
      postImport(baseUrl, meetingId, 'read-agenda-file', { source: JSON.stringify(entries) });

    /** Read the agenda at a URL that answers with `document`. */
    async function readUrl(meetingId: string, document: string) {
      const restore = setPublicFetchForTesting(async () => document);
      try {
        return await postImport(baseUrl, meetingId, 'read-agenda', { url: 'https://example.com/agenda.md' });
      } finally {
        restore();
      }
    }

    it.each([
      ['a file', (id: string) => readFile(id, agendaFile), agendaFile],
      [
        'a URL',
        (id: string) => readUrl(id, '## Agenda Items\n\n1. Welcome (5m, Alice)\n1. Updates (10m)'),
        [
          { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 5 },
          { type: 'topic', name: 'Updates', presenters: [], duration: 10 },
        ],
      ],
    ])('answers with the entries in %s, without touching the meeting', async (_, read, entries) => {
      const meeting = manager.create([TEST_USER]);
      const before = structuredClone(meeting);

      const res = await read(meeting.id);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ entries });
      expect(manager.get(meeting.id)).toEqual(before);
    });

    // Most of them may be on it already, so none of them need be added.
    it('reads an agenda that a full one has no room for', async () => {
      const meeting = manager.create([TEST_USER]);
      for (let i = 0; i < MAX_AGENDA_ENTRIES; i++) manager.addSession(meeting.id, `S${i}`, 10);
      expect((await readFile(meeting.id, agendaFile)).status).toBe(200);
    });

    it('refuses a participant', async () => {
      const id = manager.create([githubUser({ id: 2, login: 'chair', name: 'Chair', organisation: '' })]).id;
      expect((await readFile(id, agendaFile)).status).toBe(403);
    });

    it('refuses a document with more entries than any agenda can have', async () => {
      const meeting = manager.create([TEST_USER]);
      const error = `The document has more than ${MAX_AGENDA_ENTRIES} entries, the most that an agenda can have.`;
      const names = (count: number) => Array.from({ length: count }, (_, i) => `Item ${i}`);
      const file = (count: number) =>
        readFile(
          meeting.id,
          names(count).map((name) => ({ type: 'topic', name })),
        );
      const url = (count: number) =>
        readUrl(meeting.id, ['## Agenda Items', '', ...names(count).map((name) => `1. ${name} (5m)`)].join('\n'));

      for (const read of [file, url]) {
        expect((await read(MAX_AGENDA_ENTRIES)).status).toBe(200);
        const refused = await read(MAX_AGENDA_ENTRIES + 1);
        expect(refused.status).toBe(422);
        expect(await refused.json()).toEqual({ error });
      }
    });

    // A document may be twice as long as what can be sent back to be added.
    it('refuses a document at a URL whose entries are too large to be sent back', async () => {
      const meeting = manager.create([TEST_USER]);
      const name = 'n'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH);
      const items = Math.ceil(MAX_AGENDA_FILE_BYTES / MAX_AGENDA_ITEM_NAME_LENGTH);
      const res = await readUrl(
        meeting.id,
        ['## Agenda Items', '', ...Array.from({ length: items }, () => `1. ${name} (5m)`)].join('\n'),
      );
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'Couldn’t import the agenda, as it’s larger than 64 KB.' });
    });
  });

  describe('POST /api/meetings/:id/import-agenda', () => {
    const add = (meetingId: string, body: object) => postImport(baseUrl, meetingId, 'import-agenda', body);

    it('adds the entries that it is sent, and no others, after those already there', async () => {
      const meeting = manager.create([TEST_USER]);
      manager.addAgendaItem(meeting.id, 'Existing', [TEST_USER]);

      const res = await add(meeting.id, {
        entries: [
          { type: 'topic', name: 'Late addition', presenters: ['Alice'], duration: 20 },
          { type: 'session', name: 'Afternoon', capacity: 120 },
        ],
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ imported: 1, sessions: 1 });
      expect(meeting.agenda).toMatchObject([
        { kind: 'item', name: 'Existing' },
        { kind: 'item', name: 'Late addition', durationMs: 20 * MS_PER_MINUTE },
        { kind: 'session', name: 'Afternoon', capacity: 120 },
      ]);
    });

    it('refuses a participant', async () => {
      const meeting = manager.create([githubUser({ id: 2, login: 'chair', name: 'Chair', organisation: '' })]);
      expect((await add(meeting.id, { entries: [{ type: 'topic', name: 'Mine' }] })).status).toBe(403);
      expect(meeting.agenda).toEqual([]);
    });

    it.each([
      ['no entries', { entries: [] }, 400, 'At least 1 entry is required.'],
      [
        'an unknown field',
        { entries: [{ type: 'topic', name: 'Item', extra: true }] },
        400,
        '“extra” isn’t a field of a topic.',
      ],
      [
        'a name that is too long',
        { entries: [{ type: 'session', name: 'n'.repeat(301), capacity: 10 }] },
        422,
        /^Entry 1 .* has a name longer than 300 characters\.$/,
      ],
    ])('refuses %s, adding nothing', async (_, body, status, error) => {
      const meeting = manager.create([TEST_USER]);
      const res = await add(meeting.id, body);
      expect(res.status).toBe(status);
      expect((await res.json()).error).toMatch(error);
      expect(meeting.agenda).toEqual([]);
    });
  });

  describe('importing an agenda from a URL', () => {
    /**
     * Test environment runs without GITHUB_CLIENT_ID set, so the directory
     * resolver takes the mock-auth branch: tier 1 = the meeting's `users`
     * map, tier 2 = the static DEV_USERS seed list. We exercise both tiers
     * here without any network mocking — except for the route's own fetch
     * of the markdown URL, which the public-fetch seam answers with
     * `fixtureBody`.
     */
    const fixtureUrl = 'https://test-fixture.invalid/agenda.md';
    let fixtureBody = '';

    beforeEach(() => {
      fixtureBody = '';
      return setPublicFetchForTesting(async (url) => {
        if (url !== fixtureUrl) throw new PublicFetchError('network', 'the site couldn’t be reached');
        return fixtureBody;
      });
    });

    /**
     * Create a meeting where TEST_USER (`testuser`, ghid 1) is the chair so
     * the import endpoint accepts the request. Optionally seed extra users
     * into the meeting's `users` map to give tier 1 something to match.
     */
    function createMeetingWith(extraUsers: User[] = []): string {
      const meeting = manager.create([TEST_USER, ...extraUsers]);
      // `create` makes every input a chair; trim back to just testuser so
      // chair membership is tested explicitly.
      for (const extra of extraUsers) manager.removeChair(meeting.id, userKey(extra));
      return meeting.id;
    }

    async function importAgenda(meetingId: string, body: string, options: { slotIntoSessions?: boolean } = {}) {
      fixtureBody = body;
      return importWhole(baseUrl, meetingId, { url: fixtureUrl }, options);
    }

    // Loosely typed, as the tests read its agenda's entries as items.
    function getMeeting(meetingId: string): any {
      const meeting = manager.get(meetingId);
      expect(meeting).toBeDefined();
      return meeting;
    }

    /** Pull the `User` record stored against an agenda item's first presenter. */
    function firstPresenter(meeting: any, itemIndex: number): User {
      const item = meeting.agenda[itemIndex];
      const key = item.presenterIds[0];
      return meeting.users[key];
    }

    it('refuses a participant before fetching anything', async () => {
      const id = manager.create([githubUser({ id: 2, login: 'chair', name: 'Chair', organisation: '' })]).id;
      const fetched: string[] = [];
      setPublicFetchForTesting(async (url) => {
        fetched.push(url);
        return '| Topic |\n|---|\n| Hello |';
      });

      const res = await importAgenda(id, '');
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: 'Only chairs can import an agenda.' });
      expect(fetched).toEqual([]);
      expect(manager.get(id)!.agenda).toEqual([]);
    });

    it('returns 404 for a soft-deleted meeting', async () => {
      // Even a chair can't import into a deleted meeting — the
      // endpoint matches the "not found" behaviour of GET /meetings/:id
      // so callers can't keep operating on a tombstoned record.
      const id = createMeetingWith();
      await manager.softDelete(id);

      const res = await importAgenda(id, '| Topic |\n|---|\n| Hello |');
      expect(res.status).toBe(404);
    });

    it('counts an import as activity on the meeting', async () => {
      const id = createMeetingWith();
      manager.get(id)!.operational.lastActivityTime = '2026-01-01T00:00:00.000Z';
      const before = Date.now();

      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Hello | Daniel Ehrenberg | 5 |',
      ].join('\n');
      const res = await importAgenda(id, md);
      expect(res.status).toBe(200);
      expect(Date.parse(manager.get(id)!.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);
    });

    it('resolves a unique tier-2 (DEV_USERS) name to the real user', async () => {
      // "Daniel Ehrenberg" is exactly one DEV_USERS entry (login littledan).
      const meetingId = createMeetingWith();
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Temporal Update | Daniel Ehrenberg | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(1);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).not.toBe('');
      expect(presenter.handle).toBe('littledan');
      expect(presenter.name).toBe('Daniel Ehrenberg');
      expect(presenter.organisation).toBe('Bloomberg');
    });

    it('resolves a unique tier-1 (meeting user) name to the real user', async () => {
      // Seed an extra meeting user that the imported name will match.
      const extra: User = githubUser({ id: 20, login: 'phlpchm', name: 'Philip Chimento', organisation: 'Igalia' });
      const meetingId = createMeetingWith([extra]);
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Temporal | Philip Chimento | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).not.toBe('');
      expect(presenter.handle).toBe('phlpchm');
      expect(presenter.name).toBe('Philip Chimento');
    });

    it('resolves a spaced name to a camel-case meeting-user login', async () => {
      // Whitespace-insensitive matching: the imported presenter text has
      // the spaces of a real display name, but the GitHub login is
      // camel-case with no separator. Both forms must collapse to the
      // same key for the resolver to bind them.
      const extra: User = githubUser({ id: 21, login: 'SaminaHusein', name: 'Samina Husein', organisation: 'Apple' });
      const meetingId = createMeetingWith([extra]);
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Item | Samina Husein | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).not.toBe('');
      expect(presenter.handle).toBe('SaminaHusein');
      expect(presenter.name).toBe('Samina Husein');
    });

    it('falls back to a placeholder when no candidate matches', async () => {
      const meetingId = createMeetingWith();
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Item | Q9zzzqq Unknown | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).toBe('');
      expect(presenter.handle).toBe('Q9zzzqq Unknown');
      expect(presenter.name).toBe('Q9zzzqq Unknown');
    });

    it('falls back to a placeholder when more than one candidate matches', async () => {
      const meetingId = createMeetingWith();
      // "Daniel" matches several DEV_USERS (Rosenwasser, Veditz, Ehrenberg) →
      // ambiguous → placeholder.
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Item | Daniel | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).toBe('');
      expect(presenter.handle).toBe('Daniel');
    });

    it("resolves presenters through the importer's own provider directory, not a hardcoded GitHub one", async () => {
      // Regression guard for the provider-dispatch change: import resolution
      // runs through `providerById(importer.provider).directory`, so a
      // non-GitHub importer never falls through to GitHub's DEV_USERS seed.
      // Google's directory is meeting-tier only, so a name matching a Google
      // meeting-user resolves, while a name that exists *only* in GitHub's
      // tier-2 seed does not — under the old GitHub-hardcoded path,
      // "Daniel Ehrenberg" would have resolved to littledan.
      const importer = googleUser({ sub: 'g-importer-1', name: 'Importer Persona', email: 'importer@example.com' });
      const member = googleUser({
        sub: 'g-member-2',
        name: 'Philip Chimento',
        email: 'phil@example.com',
        picture: 'https://cdn.example.invalid/phil.png',
      });
      const meeting = manager.create([importer, member]);

      // A second app whose session user is the Google importer (the default
      // test app authenticates as the GitHub TEST_USER).
      const googleApp = createTestApp(manager, importer);
      const { baseUrl: googleBaseUrl, close: closeGoogle } = await listen(googleApp);
      try {
        fixtureBody = [
          '## Agenda Items',
          '',
          '| Topic | Presenter | Duration |',
          '| ----- | --------- | -------- |',
          '| Local match | Philip Chimento | 30 |',
          '| GitHub-only name | Daniel Ehrenberg | 30 |',
        ].join('\n');
        const res = await importWhole(googleBaseUrl, meeting.id, { url: fixtureUrl });
        expect(res.status).toBe(200);

        const stored = manager.get(meeting.id)!;
        // Tier-1 local match via Google's directory → the real Google member.
        const local = firstPresenter(stored, 0);
        expect(local.provider).toBe('google');
        expect(local.accountId).toBe('g-member-2');
        expect(local.avatarUrl).toBe('https://cdn.example.invalid/phil.png');
        // GitHub's DEV_USERS tier is *not* consulted for a Google importer.
        const ghOnly = firstPresenter(stored, 1);
        expect(ghOnly.provider).toBe('placeholder');
        expect(ghOnly.handle).not.toBe('littledan');
        expect(ghOnly.avatarUrl).toBe('');
      } finally {
        closeGoogle();
      }
    });

    it('imports an item with no presenters when only a duration is parsed', async () => {
      // Numbered-list item with a trailing time-only parenthetical → empty
      // presenter list → route imports the item with no presenters (the
      // chair can edit one in afterwards).
      const meetingId = createMeetingWith();
      const md = ['## Agenda Items', '', '1. Standalone item with no presenter (15m)'].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(1);
      expect(meeting.agenda[0].presenterIds).toEqual([]);
      expect(meeting.agenda[0].durationMs).toBe(15 * MS_PER_MINUTE);
    });

    it('resolves comma-separated presenters per-name (mixed resolved + placeholder)', async () => {
      const meetingId = createMeetingWith();
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Item | Daniel Ehrenberg, Q9zzzqq Unknown | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const item = meeting.agenda[0];
      expect(item.presenterIds).toHaveLength(2);

      const first = meeting.users[item.presenterIds[0]];
      const second = meeting.users[item.presenterIds[1]];
      expect(first.avatarUrl).not.toBe('');
      expect(first.handle).toBe('littledan');
      expect(second.avatarUrl).toBe('');
      expect(second.handle).toBe('Q9zzzqq Unknown');
    });

    it('resolves every entry when all comma-separated presenters match uniquely', async () => {
      // Two distinct DEV_USERS entries: Daniel Ehrenberg → littledan,
      // Allen Wirfs-Brock → allenwb.
      const meetingId = createMeetingWith();
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| Item | Daniel Ehrenberg, Allen Wirfs-Brock | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      const item = meeting.agenda[0];
      expect(item.presenterIds).toHaveLength(2);
      const logins = item.presenterIds.map((k: string) => meeting.users[k].handle).sort();
      expect(logins).toEqual(['allenwb', 'littledan']);
    });

    it('resolves a name appearing across multiple items to the same user', async () => {
      const meetingId = createMeetingWith();
      const md = [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        '| First | Daniel Ehrenberg | 30 |',
        '| Second | Daniel Ehrenberg | 30 |',
      ].join('\n');

      const res = await importAgenda(meetingId, md);
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(2);
      const firstKey = meeting.agenda[0].presenterIds[0];
      const secondKey = meeting.agenda[1].presenterIds[0];
      expect(firstKey).toBe(secondKey);
      expect(meeting.users[firstKey].avatarUrl).not.toBe('');
    });

    it('slots imported items into sessions with available capacity without reordering existing entries', async () => {
      const meetingId = createMeetingWith();
      manager.addSession(meetingId, 'Morning', 60);
      manager.addAgendaItem(meetingId, 'Existing', [TEST_USER], 40);
      manager.addSession(meetingId, 'Afternoon', 30);

      const md = [
        '## Agenda Items',
        '',
        '1. Fits morning (15m)',
        '1. Fits afternoon (10m)',
        '1. Too big for afternoon (35m)',
      ].join('\n');

      const res = await importAgenda(meetingId, md, { slotIntoSessions: true });
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda.map((entry: { kind: string; name: string }) => `${entry.kind}:${entry.name}`)).toEqual([
        'session:Morning',
        'item:Existing',
        'item:Fits morning',
        'session:Afternoon',
        'item:Fits afternoon',
        'item:Too big for afternoon',
      ]);
    });
  });

  describe('importing an agenda from a URL (fetch failures and limits)', () => {
    let fetchResult: () => Promise<string>;

    beforeEach(() => {
      fetchResult = async () => '';
      return setPublicFetchForTesting(() => fetchResult());
    });

    /** A markdown agenda listing `topics`, each presented by Alice for 10 minutes. */
    function agendaTable(topics: string[]): string {
      return [
        '## Agenda Items',
        '',
        '| Topic | Presenter | Duration |',
        '| ----- | --------- | -------- |',
        ...topics.map((topic) => `| ${topic} | Alice | 10 |`),
      ].join('\n');
    }

    async function importUrl(meetingId: string, url = 'https://example.com/agenda.md') {
      return importWhole(baseUrl, meetingId, { url });
    }

    it.each([
      ['a branch', 'main'],
      ['a commit, as in a permalink', '5c888ad575ce870e5e893523d08c897a89dd1ea0'],
    ])('fetches the document itself when given its page on GitHub at %s', async (_, ref) => {
      const fetched: string[] = [];
      const restore = setPublicFetchForTesting(async (url) => {
        fetched.push(url);
        return agendaTable(['Opening']);
      });
      const meeting = manager.create([TEST_USER]);

      const res = await importUrl(meeting.id, `https://github.com/tc39/agendas/blob/${ref}/2026/03.md`);
      restore();

      expect(res.status).toBe(200);
      // GitHub takes a branch, a tag, or a commit here. `refs/heads/` would
      // allow only a branch.
      expect(fetched).toEqual([`https://raw.githubusercontent.com/tc39/agendas/${ref}/2026/03.md`]);
    });

    it.each([
      ['disallowed', 400, 'You can only import from a public web address, on the standard port.'],
      ['too-large', 413, 'Couldn’t import the agenda, as it’s larger than 128 KB.'],
      [
        'timeout',
        502,
        'Couldn’t read the agenda, as the site took too long to answer. Check the address, and try again.',
      ],
      [
        'bad-status',
        502,
        'Couldn’t read the agenda, as the site answered with status 500. Check the address, and try again.',
      ],
    ] as const)('reports a %s failure as %d', async (reason, status, error) => {
      const messages: Record<string, string> = {
        disallowed: 'You can only import from a public web address, on the standard port.',
        'too-large': 'the document is too large',
        timeout: 'the site took too long to answer',
        'bad-status': 'the site answered with status 500',
      };
      fetchResult = async () => {
        throw new PublicFetchError(reason, messages[reason]);
      };
      const meeting = manager.create([TEST_USER]);

      const res = await importUrl(meeting.id);

      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
    });

    it('logs why a document couldn’t be read, and which site it was on, but not its whole address', async () => {
      fetchResult = async () => {
        throw new PublicFetchError('network', 'the site couldn’t be reached', { cause: new Error('ECONNREFUSED') });
      };
      const meeting = manager.create([TEST_USER]);
      const capture = captureLog();
      await importUrl(meeting.id, 'https://person:password@docs.example.com/agenda.md?key=private');
      capture.restore();
      const entries = capture.entries('agenda_read_failed');
      expect(entries).toEqual([
        expect.objectContaining({
          severity: 'WARNING',
          meetingId: meeting.id,
          host: 'docs.example.com',
          reason: 'network',
          error: expect.objectContaining({ cause: expect.objectContaining({ message: 'ECONNREFUSED' }) }),
          user: expect.objectContaining({ accountId: '1' }),
        }),
      ]);
      expect(JSON.stringify(entries)).not.toMatch(/password|private/);
    });

    it('refuses a document that the parser fails on', async () => {
      fetchResult = async () => '>'.repeat(20_000);
      const meeting = manager.create([TEST_USER]);

      const capture = captureLog();
      const res = await importUrl(meeting.id);
      capture.restore();
      expect(capture.entries('agenda_read_failed')).toMatchObject([{ reason: 'unparseable', host: 'example.com' }]);

      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: 'Couldn’t read that as an agenda.' });
    });

    it('names an item whose title is too long', async () => {
      fetchResult = async () => agendaTable(['Fine', `${'n'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH + 1)}`]);
      const meeting = manager.create([TEST_USER]);

      const res = await importUrl(meeting.id);

      expect(res.status).toBe(422);
      expect((await res.json()).error).toBe(
        `Entry 2 (“${'n'.repeat(40)}…”) has a name longer than ${MAX_AGENDA_ITEM_NAME_LENGTH.toLocaleString('en-US')} characters.`,
      );
      expect(manager.get(meeting.id)!.agenda).toHaveLength(0);
    });

    it('refuses an import that would overfill the agenda', async () => {
      const meeting = manager.create([TEST_USER]);
      for (let i = 0; i < MAX_AGENDA_ENTRIES - 1; i++) manager.addSession(meeting.id, `S${i}`, 10);
      fetchResult = async () => agendaTable(['One', 'Two']);

      const res = await importUrl(meeting.id);

      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.` });
      expect(manager.get(meeting.id)!.agenda).toHaveLength(MAX_AGENDA_ENTRIES - 1);
    });

    it('refuses an import that would take the meeting past its size budget', async () => {
      const meeting = manager.create([TEST_USER]);
      manager.setEpilogue(meeting.id, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES - 2_000));
      const longName = 'n'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH);
      fetchResult = async () => agendaTable([longName]);

      const res = await importUrl(meeting.id);

      expect(res.status).toBe(413);
      expect((await res.json()).error).toMatch(/size limit/);
      expect(manager.get(meeting.id)!.agenda).toHaveLength(0);
    });
  });

  describe('importing an agenda from a file', () => {
    function createMeetingWith(extraUsers: User[] = []): string {
      const meeting = manager.create([TEST_USER, ...extraUsers]);
      for (const extra of extraUsers) manager.removeChair(meeting.id, userKey(extra));
      return meeting.id;
    }

    async function importAgendaFile(meetingId: string, source: string) {
      return importWhole(baseUrl, meetingId, { source });
    }

    /** Import from a URL that answers with `document`. */
    async function importAgendaFromUrl(meetingId: string, document: string) {
      const restore = setPublicFetchForTesting(async () => document);
      try {
        return await importWhole(baseUrl, meetingId, { url: 'https://test-fixture.invalid/agenda.md' });
      } finally {
        restore();
      }
    }

    // Loosely typed, as the tests read its agenda's entries as items.
    function getMeeting(meetingId: string): any {
      const meeting = manager.get(meetingId);
      expect(meeting).toBeDefined();
      return meeting;
    }

    function firstPresenter(
      meeting: { agenda: { presenterIds: string[] }[]; users: Record<string, User> },
      itemIndex: number,
    ): User {
      const item = meeting.agenda[itemIndex];
      const key = item.presenterIds[0];
      return meeting.users[key];
    }

    it.each([
      ['a file', (id: string, name: string) => importAgendaFile(id, JSON.stringify([{ type: 'topic', name }]))],
      ['a URL', (id: string, name: string) => importAgendaFromUrl(id, `## Agenda Items\n\n1. ${name} (5m)`)],
    ])('pauses a concluded meeting before an item imported from %s, logging nothing', async (_, importItem) => {
      const meetingId = createMeetingWith();
      const { id: afterId } = manager.addAgendaItem(meetingId, 'Discussed', [TEST_USER])!;
      manager.nextAgendaItem(meetingId, CHAIR);
      manager.nextAgendaItem(meetingId, CHAIR);
      const logged = [...manager.getLog(meetingId)];

      expect((await importItem(meetingId, 'One more thing')).status).toBe(200);
      const { current } = getMeeting(meetingId);
      expect(current.agendaItemId).toBeUndefined();
      expect(current.paused).toEqual({ afterId, since: logged.at(-1)!.timestamp });

      // Another goes after it, and changes nothing else.
      expect((await importItem(meetingId, 'And another')).status).toBe(200);
      expect(getMeeting(meetingId).current).toEqual(current);
      expect(manager.getLog(meetingId)).toEqual(logged);
    });

    it('counts an import as activity on the meeting', async () => {
      const meetingId = createMeetingWith();
      manager.get(meetingId)!.operational.lastActivityTime = '2026-01-01T00:00:00.000Z';
      const before = Date.now();

      const res = await importAgendaFile(meetingId, JSON.stringify([{ type: 'topic', name: 'Welcome' }]));
      expect(res.status).toBe(200);
      expect(Date.parse(manager.get(meetingId)!.operational.lastActivityTime)).toBeGreaterThanOrEqual(before);
    });

    describe('while the importer’s directory is loading', () => {
      /** Holds imports up where they wait for the importer's directory, until called. */
      let finishLoading: () => void;
      /** Resolves once `count` imports are waiting. */
      let waiting: (count: number) => Promise<void>;

      beforeEach(() => {
        const loaded = new Promise<void>((resolve) => (finishLoading = resolve));
        const warm = vi.spyOn(githubProvider.directory!, 'warmDirectory').mockReturnValue(loaded);
        waiting = (count) => vi.waitFor(() => expect(warm).toHaveBeenCalledTimes(count));
        return () => warm.mockRestore();
      });

      const topics = (count: number) =>
        JSON.stringify(Array.from({ length: count }, (_, i) => ({ type: 'topic', name: `Topic ${i}` })));

      it('adds only as many of several imports as fit', async () => {
        const meetingId = createMeetingWith();
        // Either fits by itself, but not both.
        const count = MAX_AGENDA_ENTRIES / 2 + 1;
        const imports = [importAgendaFile(meetingId, topics(count)), importAgendaFile(meetingId, topics(count))];
        await waiting(2);
        finishLoading();

        const statuses = (await Promise.all(imports)).map((res) => res.status);
        expect(statuses.sort()).toEqual([200, 422]);
        expect(manager.get(meetingId)!.agenda).toHaveLength(count);
      });

      it('adds nothing for somebody who stops being a chair', async () => {
        const meetingId = createMeetingWith();
        const imported = importAgendaFile(meetingId, topics(1));
        await waiting(1);
        manager.removeChair(meetingId, userKey(TEST_USER));
        finishLoading();

        expect((await imported).status).toBe(403);
        expect(manager.get(meetingId)!.agenda).toHaveLength(0);
      });

      it('adds nothing to a meeting that is deleted', async () => {
        const meetingId = createMeetingWith();
        const imported = importAgendaFile(meetingId, topics(1));
        await waiting(1);
        await manager.softDelete(meetingId);
        finishLoading();

        expect((await imported).status).toBe(404);
      });

      it('adds nothing once the importer has cancelled', async () => {
        const meetingId = createMeetingWith();
        const cancelling = new AbortController();
        const cancelled = fetch(`${baseUrl}/api/meetings/${meetingId}/import-agenda`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: [{ type: 'topic', name: 'Cancelled' }] }),
          signal: cancelling.signal,
        });
        await waiting(1);
        cancelling.abort();
        await expect(cancelled).rejects.toThrow();

        // The server hears of it a moment after the client gives up. A second
        // import, which is answered, shows that the first had its chance.
        const kept = importAgendaFile(meetingId, JSON.stringify([{ type: 'topic', name: 'Kept' }]));
        await waiting(2);
        finishLoading();
        expect((await kept).status).toBe(200);
        expect(manager.get(meetingId)!.agenda.map((entry) => entry.name)).toEqual(['Kept']);
      });
    });

    it('imports sessions and topics in document order', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([
          { type: 'session', name: 'Morning', capacity: 60 },
          { type: 'topic', name: 'Welcome', presenters: ['Daniel Ehrenberg'], duration: 5 },
          { type: 'topic', name: 'Updates', duration: 15 },
        ]),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ imported: 2, sessions: 1 });

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(3);
      expect(meeting.agenda[0].kind).toBe('session');
      expect(meeting.agenda[0].name).toBe('Morning');
      expect(meeting.agenda[1].name).toBe('Welcome');
      expect(meeting.agenda[2].name).toBe('Updates');
    });

    it('imports a session followed by its topics in order', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([
          { type: 'session', name: 'Block A', capacity: 60 },
          { type: 'topic', name: 'First', duration: 10 },
          { type: 'topic', name: 'Second', duration: 20 },
        ]),
      );
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda.map((entry: { kind: string; name: string }) => `${entry.kind}:${entry.name}`)).toEqual([
        'session:Block A',
        'item:First',
        'item:Second',
      ]);
      expect(meeting.agenda[0].capacity).toBe(60);
    });

    it('returns 400 for invalid agenda files', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, JSON.stringify([{ type: 'topic', name: 'Item', extra: true }]));
      expect(res.status).toBe(400);
    });

    it('returns 400 when a session omits its capacity', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, JSON.stringify([{ type: 'session', name: 'No capacity' }]));
      expect(res.status).toBe(400);
    });

    it('returns 400 for invalid JSON', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, `export default [{ type: 'topic', name: 'Hello' }];`);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/^Couldn’t read the file as JSON:/);
    });

    it('returns 413 when the file exceeds the size limit', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, 'x'.repeat(1024 * 1024 + 1));
      expect(res.status).toBe(413);
    });

    it('returns 404 for a soft-deleted meeting', async () => {
      const id = createMeetingWith();
      await manager.softDelete(id);

      const res = await importAgendaFile(id, JSON.stringify([{ type: 'topic', name: 'Hello' }]));
      expect(res.status).toBe(404);
    });

    it('appends imported entries to an existing agenda', async () => {
      const meetingId = createMeetingWith();
      manager.addAgendaItem(meetingId, 'Existing item', [TEST_USER]);

      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([{ type: 'topic', name: 'Imported', duration: 10 }]),
      );
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(2);
      expect(meeting.agenda[0].name).toBe('Existing item');
      expect(meeting.agenda[1].name).toBe('Imported');
      expect(meeting.agenda[1].durationMs).toBe(10 * MS_PER_MINUTE);
    });

    it('recovers the exact milliseconds of exported fractional-minute durations', async () => {
      const meetingId = createMeetingWith();
      // Realised durations as the export writes them: milliseconds divided
      // into minutes, unrounded, then serialised as JSON numbers.
      const realisedMs = [1, 29_999, 640_001, 10 * 60 * MS_PER_MINUTE + 7];

      const res = await importAgendaFile(
        meetingId,
        JSON.stringify(realisedMs.map((ms, i) => ({ type: 'topic', name: `Item ${i}`, duration: ms / MS_PER_MINUTE }))),
      );
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda.map((entry: AgendaItem) => entry.durationMs)).toEqual(realisedMs);
    });

    it('resolves a unique tier-2 (DEV_USERS) presenter name to the real user', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([{ type: 'topic', name: 'Temporal Update', presenters: ['Daniel Ehrenberg'], duration: 30 }]),
      );
      expect(res.status).toBe(200);

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda).toHaveLength(1);
      const presenter = firstPresenter(meeting, 0);
      expect(presenter.avatarUrl).not.toBe('');
      expect(presenter.handle).toBe('littledan');
      expect(presenter.name).toBe('Daniel Ehrenberg');
    });

    it('re-imports a document in the shape the client export produces', async () => {
      const meetingId = createMeetingWith();
      // Mirrors serializeAgenda's output (packages/client/src/lib/agendaExport.ts):
      // a flat array with `capacity` on sessions and `presenters`/`duration` on topics.
      const exported = [
        { type: 'session', name: 'Morning', capacity: 90 },
        { type: 'topic', name: 'Welcome', presenters: ['Daniel Ehrenberg'], duration: 5 },
        { type: 'session', name: 'Afternoon', capacity: 120 },
        { type: 'topic', name: 'Wrap up' },
      ];
      const res = await importAgendaFile(meetingId, JSON.stringify(exported));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ imported: 2, sessions: 2 });

      const meeting = getMeeting(meetingId);
      expect(meeting.agenda.map((entry: { kind: string; name: string }) => `${entry.kind}:${entry.name}`)).toEqual([
        'session:Morning',
        'item:Welcome',
        'session:Afternoon',
        'item:Wrap up',
      ]);
      expect(meeting.agenda[0].capacity).toBe(90);
      expect(meeting.agenda[2].capacity).toBe(120);
    });

    it('rejects a file larger than the agenda file limit', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, 'x'.repeat(64 * 1024 + 1));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Couldn’t import the agenda, as it’s larger than 64 KB.' });
    });

    it('names an item with too many presenters', async () => {
      const meetingId = createMeetingWith();
      const presenters = Array.from({ length: MAX_PRESENTERS_PER_ITEM + 1 }, (_, i) => `Person ${i}`);
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([
          { type: 'session', name: 'Morning', capacity: 60 },
          { type: 'topic', name: 'Crowded', presenters },
        ]),
      );
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: `Entry 2 (“Crowded”) has more than ${MAX_PRESENTERS_PER_ITEM} presenters.`,
      });
    });

    it.each([
      ['an item', { type: 'topic', name: 'Endless', duration: 1e308 }],
      ['a session', { type: 'session', name: 'Endless', capacity: MAX_AGENDA_MINUTES + 1 }],
    ])('names %s that is too long', async (_, entry) => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(meetingId, JSON.stringify([{ type: 'topic', name: 'Fine' }, entry]));
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: `Entry 2 (“Endless”) is longer than ${MAX_AGENDA_MINUTES.toLocaleString('en-US')} minutes.`,
      });
      expect(manager.get(meetingId)!.agenda).toHaveLength(0);
    });

    it('names an item with a presenter name that is too long', async () => {
      const meetingId = createMeetingWith();
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([{ type: 'topic', name: 'Wordy', presenters: ['p'.repeat(MAX_USER_HANDLE_LENGTH + 1)] }]),
      );
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: `Entry 1 (“Wordy”) has a presenter name longer than ${MAX_USER_HANDLE_LENGTH} characters.`,
      });
    });

    it('refuses an import that would overfill the agenda, adding none of it', async () => {
      const meetingId = createMeetingWith();
      for (let i = 0; i < MAX_AGENDA_ENTRIES - 1; i++) manager.addSession(meetingId, `S${i}`, 10);
      const res = await importAgendaFile(
        meetingId,
        JSON.stringify([
          { type: 'topic', name: 'Fits' },
          { type: 'topic', name: 'Does not' },
        ]),
      );
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.` });
      expect(manager.get(meetingId)!.agenda).toHaveLength(MAX_AGENDA_ENTRIES - 1);
    });

    it('refuses an import into a meeting over its size budget', async () => {
      const meetingId = createMeetingWith();
      manager.setEpilogue(meetingId, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      const res = await importAgendaFile(meetingId, JSON.stringify([{ type: 'topic', name: 'Hello' }]));
      expect(res.status).toBe(413);
      expect((await res.json()).error).toMatch(/size limit/);
    });

    it('refuses more presenters than a meeting can hold before looking any of them up', async () => {
      const meetingId = createMeetingWith();
      const lookUp = vi.spyOn(providerById('github')!.directory!, 'resolvePresenterFromDirectory');
      const topics = Array.from(
        { length: Math.ceil((MAX_MEETING_USERS + 1) / MAX_PRESENTERS_PER_ITEM) },
        (_, item) => ({
          type: 'topic',
          name: 'a',
          presenters: Array.from(
            { length: MAX_PRESENTERS_PER_ITEM },
            (_, n) => `p${item * MAX_PRESENTERS_PER_ITEM + n}`,
          ),
        }),
      );

      const res = await importAgendaFile(meetingId, JSON.stringify(topics));

      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: `A meeting can involve at most ${MAX_MEETING_USERS.toLocaleString('en-US')} participants.`,
      });
      expect(lookUp).not.toHaveBeenCalled();
      lookUp.mockRestore();
    });
  });

  describe('POST /api/client-errors', () => {
    const REPORT = { kind: 'render', message: 'TypeError: nothing there', stack: 'at Page (index.js:1:1)', path: '/' };

    function report(body: object) {
      return fetch(`${baseUrl}/api/client-errors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Example Browser' },
        body: JSON.stringify(body),
      });
    }

    it('logs what went wrong in somebody’s browser, without counting it as an error of the server’s', async () => {
      const capture = captureLog();
      const errorsBefore = getErrorCount();
      const res = await report(REPORT);
      capture.restore();
      expect(res.status).toBe(204);
      expect(capture.entries('client_error')).toEqual([
        expect.objectContaining({
          severity: 'WARNING',
          clientError: REPORT,
          userAgent: 'Example Browser',
          user: expect.objectContaining({ accountId: '1', handle: 'testuser' }),
        }),
      ]);
      expect(getErrorCount()).toBe(errorsBefore);
    });

    it('logs the ID that the same error has in Sentry', async () => {
      const eventId = '0123456789abcdef0123456789abcdef';
      const capture = captureLog();
      await report({ ...REPORT, eventId });
      capture.restore();
      expect(capture.entries('client_error')).toEqual([
        expect.objectContaining({ clientError: { ...REPORT, eventId } }),
      ]);
    });

    it('refuses anything else', async () => {
      const capture = captureLog();
      expect((await report({ ...REPORT, kind: 'other' })).status).toBe(400);
      capture.restore();
      expect(capture.entries('client_error')).toEqual([]);
    });

    it('limits how many each user can send', async () => {
      const capture = captureLog();
      const { limit } = RATE_LIMITS.clientErrors;
      for (let i = 0; i < limit; i++) expect((await report(REPORT)).status).toBe(204);
      expect((await report(REPORT)).status).toBe(429);
      capture.restore();
      expect(capture.entries('client_error')).toHaveLength(limit);
    });
  });

  describe('rate limits', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    function createMeeting() {
      return fetch(`${baseUrl}/api/meetings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chairs: [{ handle: 'testuser' }] }),
      });
    }

    function importFile(meetingId: string) {
      return importWhole(baseUrl, meetingId, { source: JSON.stringify([{ type: 'topic', name: 'Hello' }]) });
    }

    it('limits how many meetings a user can create, recovering as the window passes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { limit } = RATE_LIMITS.meetingCreation;
      for (let i = 0; i < limit; i++) expect((await createMeeting()).status).toBe(201);

      const refused = await createMeeting();
      expect(refused.status).toBe(429);
      expect(refused.headers.get('Retry-After')).toBe(String(24 * 60 * 60));
      expect(await refused.json()).toEqual({
        error: `You can create at most ${limit} meetings a day. Try again in 24h.`,
      });
      expect(manager.listAll()).toHaveLength(limit);

      vi.setSystemTime(Date.now() + RATE_LIMITS.meetingCreation.windowMs);
      expect((await createMeeting()).status).toBe(201);
    });

    it('does not limit admins', async () => {
      vi.stubEnv('ADMIN_USERNAMES', 'testuser');
      for (let i = 0; i <= RATE_LIMITS.meetingCreation.limit; i++) expect((await createMeeting()).status).toBe(201);
    });

    it('shares one budget between URL and file imports, checked before fetching', async () => {
      const fetched: string[] = [];
      const restore = setPublicFetchForTesting(async (url) => {
        fetched.push(url);
        return '## Agenda Items\n\n| Topic | Presenter | Duration |\n| --- | --- | --- |\n| Hello | Alice | 10 |';
      });
      try {
        const meeting = manager.create([TEST_USER]);
        const { limit } = RATE_LIMITS.agendaImport;
        for (let i = 0; i < limit; i++) expect((await importFile(meeting.id)).status).toBe(200);

        const refused = await importWhole(baseUrl, meeting.id, { url: 'https://example.com/agenda.md' });
        expect(refused.status).toBe(429);
        expect((await refused.json()).error).toMatch(/^You can import at most 15 agendas a day\. Try again in /);
        expect(fetched).toEqual([]);
        expect((await importFile(meeting.id)).status).toBe(429);
      } finally {
        restore();
      }
    });

    // The app reads an agenda before it adds any of it, so this is for whoever
    // skips that.
    it('limits how often a user can add entries, however few they read', async () => {
      const meeting = manager.create([TEST_USER]);
      const add = () =>
        postImport(baseUrl, meeting.id, 'import-agenda', { entries: [{ type: 'topic', name: 'Hello' }] });
      const { limit } = RATE_LIMITS.agendaImport;
      for (let i = 0; i < limit; i++) expect((await add()).status).toBe(200);

      expect((await add()).status).toBe(429);
      expect(meeting.agenda).toHaveLength(limit);
    });

    it('does not spend the import budget on a request it refuses anyway', async () => {
      const meeting = manager.create([TEST_USER]);
      const tooLong = JSON.stringify([{ type: 'topic', name: 'n'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH + 1) }]);
      for (let i = 0; i <= RATE_LIMITS.agendaImport.limit; i++) {
        expect((await importWhole(baseUrl, meeting.id, { source: 'not json' })).status).toBe(400);
        expect((await importWhole(baseUrl, meeting.id, { source: tooLong })).status).toBe(422);
      }
      expect((await importFile(meeting.id)).status).toBe(200);
    });

    it('limits autocomplete searches', async () => {
      const search = () => fetch(`${baseUrl}/api/users/autocomplete?q=mi`);
      for (let i = 0; i < RATE_LIMITS.autocomplete.limit; i++) expect((await search()).status).toBe(200);
      const refused = await search();
      expect(refused.status).toBe(429);
      expect((await refused.json()).error).toMatch(/^Too many searches\. Try again in (\d+s|1m)\.$/);
    });
  });

  describe('GET /api/users/autocomplete', () => {
    // The route delegates to githubDirectory.searchUsers; these tests
    // exercise the route plumbing (param parsing, meeting lookup, response
    // shape) rather than the directory's tier logic, which is covered by
    // githubDirectory.test.ts.

    /** The handles of the people that autocomplete suggests for `query`, a URL query string. */
    async function suggested(query: string): Promise<string[]> {
      const res = await fetch(`${baseUrl}/api/users/autocomplete?${query}`);
      expect(res.status).toBe(200);
      const { suggestions } = await res.json();
      return suggestions.map((suggestion: { user: User }) => suggestion.user.handle);
    }

    // No GITHUB_CLIENT_ID is set here, so the directory suggests people from
    // the mock users, a snapshot of the TC39 organisation.
    it('suggests the people whose names match, up to the number asked for', async () => {
      expect(await suggested('q=mike&limit=5')).toEqual(expect.arrayContaining(['mikemurry', 'mikesamuel']));
      expect(await suggested('q=mike&limit=1')).toHaveLength(1);
    });

    it('suggests at most 25 people, however many are asked for', async () => {
      expect(await suggested('q=&limit=999')).toHaveLength(25);
    });

    it('rejects an over-long query', async () => {
      const res = await fetch(`${baseUrl}/api/users/autocomplete?q=${'a'.repeat(MAX_USER_HANDLE_LENGTH + 1)}`);
      expect(res.status).toBe(400);
    });

    it('still returns results when meetingId points to a missing meeting', async () => {
      // The route should treat a bogus meetingId as "no meeting context"
      // (tier 1 just becomes empty) rather than 404 — autocomplete is a
      // read-only suggestion endpoint, not a meeting-scoped action.
      expect(await suggested('q=mike&meetingId=nope')).toEqual(expect.arrayContaining(['mikemurry', 'mikesamuel']));
    });
  });
});

describe('POST /api/client-errors/event', () => {
  const EVENT_ID = '0123456789abcdef0123456789abcdef';
  const ENVELOPE = [
    { event_id: EVENT_ID },
    { type: 'event' },
    { event_id: EVENT_ID, exception: { values: [{ type: 'TypeError', value: 'nothing there' }] } },
  ]
    .map((part) => JSON.stringify(part))
    .join('\n');

  /** Closes whatever a test started, the latest first. */
  let closers: (() => void)[];
  /** What the stand-in for Sentry was sent. */
  let received: string[];

  beforeEach(() => {
    closers = [];
    received = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const close of closers.reverse()) close();
  });

  /** Start TCQ, passing errors on to a stand-in for Sentry unless `configured` is false. */
  async function start({ configured = true, user = TEST_USER as User | null } = {}) {
    const standIn = express();
    standIn.use(express.text({ type: '*/*' }), (req, res) => {
      received.push(req.body);
      res.json({});
    });
    const sentry = await listen(standIn);
    closers.push(sentry.close);
    vi.stubEnv('SENTRY_DSN', configured ? `${sentry.baseUrl.replace('//', '//publickey@')}/12345` : '');

    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
    app.use((req, _res, next) => {
      if (user) req.session.user = toSessionUser(user);
      next();
    });
    app.use('/api', createMeetingRoutes(new MeetingManager(new InMemoryStore()), {} as never, emptyAppSettings()));
    app.use(errorHandler);
    const { baseUrl, close } = await listen(app);
    closers.push(close);
    return baseUrl;
  }

  function post(baseUrl: string, body = ENVELOPE, type = 'application/x-sentry-envelope') {
    return fetch(`${baseUrl}/api/client-errors/event`, {
      method: 'POST',
      headers: { 'Content-Type': type, 'User-Agent': 'Example Browser' },
      body,
    });
  }

  it('passes an error on to Sentry, with the browser it was in', async () => {
    const baseUrl = await start();
    expect((await post(baseUrl)).status).toBe(204);
    // The browser isn't kept waiting for Sentry's answer.
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(JSON.parse(received[0].split('\n')[2])).toMatchObject({
      event_id: EVENT_ID,
      request: { headers: { 'User-Agent': 'Example Browser' } },
    });
  });

  it('refuses what isn’t an error, what is too large, and whoever isn’t signed in', async () => {
    const baseUrl = await start();
    const log = captureLog();
    expect((await post(baseUrl, 'nonsense')).status).toBe(400);
    // Pages of other sites can send only a few types without the browser asking first, and not this one.
    expect((await post(baseUrl, ENVELOPE, 'text/plain')).status).toBe(400);
    const padded = (bytes: number) => ENVELOPE + ' '.repeat(bytes - ENVELOPE.length);
    expect((await post(baseUrl, padded(MAX_CLIENT_ERROR_EVENT_BYTES))).status).toBe(204);
    expect((await post(baseUrl, padded(MAX_CLIENT_ERROR_EVENT_BYTES + 1))).status).toBe(413);
    expect((await post(await start({ user: null }))).status).toBe(401);
    log.restore();
  });

  it('limits how many each user can send', async () => {
    const baseUrl = await start();
    const log = captureLog();
    const { limit } = RATE_LIMITS.clientErrors;
    for (let i = 0; i < limit; i++) expect((await post(baseUrl)).status).toBe(204);
    expect((await post(baseUrl)).status).toBe(429);
    log.restore();
  });

  it('tells pages whether to send any', async () => {
    const configured = await start();
    expect(await (await fetch(`${configured}/api/me`)).json()).toMatchObject({ reportsErrors: true });

    const unconfigured = await start({ configured: false });
    expect(await (await fetch(`${unconfigured}/api/me`)).json()).not.toHaveProperty('reportsErrors');
    expect((await post(unconfigured)).status).toBe(404);
    expect(received).toEqual([]);
  });
});

/**
 * Import-agenda tests in OAuth mode (GITHUB_CLIENT_ID set). The directory
 * resolver takes the real-mode branch — tier 2 = the searcher's GitHub
 * org members — and `warmDirectoryForUser` populates that cache from the
 * GraphQL API. The cache is in-process memory and gets wiped on instance
 * restart, so the import endpoint awaits a warm before resolving so that
 * a chair who just landed on a fresh instance still gets tier-2 hits.
 */
describe('POST /api/dev/switch-user', () => {
  it('lets go of the access token of whoever it switches from', async () => {
    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
    app.use((req, _res, next) => {
      if (!req.session.user) {
        req.session.user = toSessionUser(TEST_USER);
        req.session.accessToken = 'token-testuser';
      }
      next();
    });
    app.use('/api', createMeetingRoutes(new MeetingManager(new InMemoryStore()), {} as never, emptyAppSettings()));
    app.get('/token', (req, res) => res.json(req.session.accessToken ?? null));
    const { baseUrl, close } = await listen(app);
    try {
      const switched = await fetch(`${baseUrl}/api/dev/switch-user`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'someone-else' }),
      });
      expect(switched.status).toBe(200);
      const cookie = (switched.headers.get('set-cookie') ?? '').split(';')[0];
      expect(await (await fetch(`${baseUrl}/token`, { headers: { cookie } })).json()).toBeNull();
    } finally {
      close();
    }
  });
});

describe('Meeting REST routes — import in OAuth mode', () => {
  const OAUTH_USER: User = githubUser({
    id: 30,
    login: 'michaelficarra',
    name: 'Michael Ficarra',
    organisation: '@f5networks',
  });

  const fixtureUrl = 'https://test-fixture.invalid/oauth-agenda.md';
  let manager: MeetingManager;
  let baseUrl: string;
  let close: () => void;
  let restoreFetch: () => void = () => {};
  let restorePublicFetch: () => void = () => {};
  let fixtureBody = '';
  // Track GitHub-directory traffic so a test can assert the warm
  // happened in the right order.
  let directoryCalls: string[] = [];
  const originalClientId = process.env.GITHUB_CLIENT_ID;

  beforeEach(async () => {
    process.env.GITHUB_CLIENT_ID = 'test-client-id';
    resetDirectoryForTesting();
    fixtureBody = '';
    directoryCalls = [];

    // Stub the directory module's fetch hook for the two-step warm:
    //   1. /users/{login}/orgs (REST) — returns one org for the chair.
    //   2. /orgs/tc39/public_members (REST) — returns one TC39 member,
    //      just login + id + avatar_url (the REST shape).
    //   3. /graphql (GraphQL enrichment) — fills in display name + company
    //      for that login so import can resolve "Daniel Ehrenberg" →
    //      littledan via the display-name field.
    restoreFetch = setFetchForTesting(async (url, init) => {
      directoryCalls.push(url);
      if (/\/users\/[^/]+\/orgs\?per_page=100$/.test(url)) {
        return new Response(JSON.stringify([{ login: 'tc39' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/orgs/tc39/public_members')) {
        return new Response(
          JSON.stringify([
            {
              id: 189835,
              login: 'littledan',
              avatar_url: 'https://avatars.githubusercontent.com/u/189835',
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.github.com/graphql') {
        // Echo back enrichment for whichever logins the production
        // query asked for. Only littledan is in our fixture, so anything
        // else gets a null (which the production code skips).
        const body = init?.body ? (JSON.parse(init.body as string) as { query?: string }) : {};
        const asked = new Set<string>();
        for (const m of (body.query ?? '').matchAll(/user\(login:\s*"([^"]+)"\)/g)) asked.add(m[1]);
        const data: Record<string, unknown> = {};
        let idx = 0;
        for (const login of asked) {
          data[`u${idx++}`] =
            login === 'littledan'
              ? { databaseId: 189835, login: 'littledan', name: 'Daniel Ehrenberg', company: 'Bloomberg' }
              : null;
        }
        return new Response(JSON.stringify({ data }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`unexpected directory fetch: ${url}`);
    });

    // The import route's outbound markdown fetch resolves to our fixture
    // body without touching the network.
    restorePublicFetch = setPublicFetchForTesting(async (url) => {
      if (url !== fixtureUrl) throw new PublicFetchError('network', 'the site couldn’t be reached');
      return fixtureBody;
    });

    manager = new MeetingManager(new InMemoryStore());
    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
    // OAuth-mode session middleware: stash a SessionUser and an access
    // token so the route handler treats this user as authenticated via
    // GitHub (not mock auth).
    app.use((req, _res, next) => {
      if (!req.session.user) {
        req.session.user = toSessionUser(OAUTH_USER);
        req.session.accessToken = 'token-michaelficarra';
      }
      next();
    });
    app.use('/api', createMeetingRoutes(manager, { to: () => ({ emit: () => {} }) } as never, emptyAppSettings()));
    ({ baseUrl, close } = await listen(app));
    return () => close();
  });

  afterEach(() => {
    restoreFetch();
    restorePublicFetch();
    if (originalClientId === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = originalClientId;
  });

  it('warms the org-members cache during import so tier-2 names resolve on a fresh instance', async () => {
    // Simulate a freshly restarted instance: directory caches are empty
    // (resetDirectoryForTesting() above), and the chair imports an
    // agenda before any autocomplete call would have warmed the cache.
    // Without the in-route warm, "Daniel Ehrenberg" can't match anyone
    // (tier 1 has only the chair, tier 2 is empty) and ends up as a
    // `placeholder:<name>` placeholder — the regression we're guarding against.
    const meeting = manager.create([OAUTH_USER]);
    fixtureBody = [
      '## Agenda Items',
      '',
      '| Topic | Presenter | Duration |',
      '| ----- | --------- | -------- |',
      '| Temporal Update | Daniel Ehrenberg | 30 |',
    ].join('\n');

    const res = await importWhole(baseUrl, meeting.id, { url: fixtureUrl });
    expect(res.status).toBe(200);

    // The route must have called both directory APIs before resolving —
    // /users/{login}/orgs to enumerate, public_members to list, and GraphQL to
    // enrich with display name + company so the name-based match wins.
    expect(directoryCalls.some((u) => /\/users\/[^/]+\/orgs\?/.test(u))).toBe(true);
    expect(directoryCalls.some((u) => u.includes('/orgs/tc39/public_members'))).toBe(true);
    expect(directoryCalls.some((u) => u === 'https://api.github.com/graphql')).toBe(true);

    const updated = manager.get(meeting.id)!;
    const presenterKey = (updated.agenda[0] as AgendaItem).presenterIds[0];
    const presenter = updated.users[presenterKey];
    expect(presenter.avatarUrl).not.toBe('');
    expect(presenter.handle).toBe('littledan');
    expect(presenter.name).toBe('Daniel Ehrenberg');
  });
});
