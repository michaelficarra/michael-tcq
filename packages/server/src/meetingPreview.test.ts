import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import type { MeetingState, User } from '@tcq/shared';
import { githubUser } from './auth/githubUser.js';
import { MeetingLookups } from './meetingLookups.js';
import { createMeetingPreviewHandler } from './meetingPreview.js';
import { MeetingManager } from './meetings.js';
import { RATE_LIMITS } from './rateLimit.js';
import * as socket from './socket.js';
import { InMemoryStore } from './test/inMemoryStore.js';

const CHAIR: User = githubUser({ id: 1, login: 'chair', name: 'Chair', organisation: '' });

describe('GET /api/meetings/:id/preview', () => {
  let manager: MeetingManager;
  let baseUrl: string;

  beforeEach(async () => {
    manager = new MeetingManager(new InMemoryStore());
    // No session at all, as the people it serves haven't signed in.
    const app = express();
    app.get('/api/meetings/:id/preview', createMeetingPreviewHandler(new MeetingLookups(manager)));
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    baseUrl = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;
    return () => server.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const preview = (id: string) => fetch(`${baseUrl}/api/meetings/${id}/preview`);

  /** Create a meeting with `connections` people connected to it. */
  function createMeeting(connections: number): MeetingState {
    const meeting = manager.create([CHAIR], 'TC39 plenary');
    vi.spyOn(socket, 'getActiveConnectionCount').mockImplementation((id) => (id === meeting.id ? connections : 0));
    return meeting;
  }

  /** Make `meeting`'s only agenda item the one under discussion. */
  function startDiscussing(meeting: MeetingState) {
    meeting.agenda.push({ kind: 'item', id: 'item-1', name: 'Decimal for Stage 2', presenterIds: [] });
    meeting.current.startedAt = '2026-01-02T03:04:05.000Z';
    meeting.current.agendaItemId = 'item-1';
  }

  it('gives the title of a live meeting and how many are connected to it, and nothing else', async () => {
    const meeting = createMeeting(3);
    startDiscussing(meeting);

    const res = await preview(meeting.id);
    expect(res.status).toBe(200);
    // Compared whole, as anyone with the link can read whatever is in it.
    expect(await res.json()).toEqual({ title: 'TC39 plenary', liveConnections: 3 });
  });

  it('counts the people waiting for a meeting to start', async () => {
    const meeting = createMeeting(2);
    expect(await (await preview(meeting.id)).json()).toEqual({ title: 'TC39 plenary', liveConnections: 2 });
  });

  it('gives only the title while nobody is connected, even with an item current', async () => {
    const meeting = createMeeting(0);
    startDiscussing(meeting);
    expect(await (await preview(meeting.id)).json()).toEqual({ title: 'TC39 plenary' });
  });

  it("doesn't call a concluded meeting live, even while people are still connected", async () => {
    const meeting = createMeeting(3);
    meeting.current.startedAt = '2026-01-02T03:04:05.000Z';
    expect(await (await preview(meeting.id)).json()).toEqual({ title: 'TC39 plenary' });
  });

  it('answers alike for a deleted meeting and one that never existed', async () => {
    const meeting = createMeeting(0);
    await manager.softDelete(meeting.id);

    const [deleted, unknown] = await Promise.all([preview(meeting.id), preview('no-such-meeting')]);
    expect(deleted.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await deleted.json()).toEqual(await unknown.json());
  });

  it('limits how many links to no meeting one address can look up, then refuses every link', async () => {
    const meeting = createMeeting(0);
    const { limit } = RATE_LIMITS.meetingLookupMisses;
    const guesses = Array.from({ length: limit }, (_, i) => `guess-${i}`);
    const answers = await Promise.all(guesses.map(preview));
    expect(answers.map(({ status }) => status)).toEqual(answers.map(() => 404));

    // Answering for this meeting would tell that it exists.
    const refused = await preview(meeting.id);
    expect(refused.status).toBe(429);
    expect(refused.headers.has('retry-after')).toBe(true);
    expect((await refused.json()).error).toMatch(
      /^You’ve looked up too many meetings that don’t exist\. Try again in /,
    );
  });

  it('never counts the links that lead to a meeting, as a whole room may follow one', async () => {
    const meeting = createMeeting(0);
    const { limit } = RATE_LIMITS.meetingLookupMisses;
    for (let i = 0; i <= limit; i++) expect((await preview(meeting.id)).status).toBe(200);
    expect((await preview('no-such-meeting')).status).toBe(404);
  });
});
