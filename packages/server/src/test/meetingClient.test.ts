/**
 * Tests for `scripts/lib/meetingClient.mjs`, with which the seed, screenshot,
 * and load-test scripts take part in meetings. It runs here as this is where a
 * server is at hand: these tests run one, with sign-in, REST, and sockets.
 */

import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import session from 'express-session';
import { Server as SocketIOServer } from 'socket.io';
import msgpackParser from 'socket.io-msgpack-parser';
import type { ClientToServerEvents, ServerToClientEvents } from '@tcq/shared';
import { AppSettingsManager } from '../appSettingsManager.js';
import { MeetingLookups } from '../meetingLookups.js';
import { MeetingManager } from '../meetings.js';
import { mockAuth } from '../mockAuth.js';
import { createMeetingRoutes } from '../routes.js';
import { getActiveConnectionCount, registerSocketHandlers } from '../socket.js';
import { InMemoryAppSettingsStore } from './inMemoryAppSettingsStore.js';
import { InMemoryStore } from './inMemoryStore.js';

// By URL, as the scripts are plain JavaScript outside this package.
const scripts = new URL('../../../../scripts/', import.meta.url);
const { actAs, createMeeting, joinMeeting, signIn } = await import(new URL('lib/meetingClient.mjs', scripts).href);

let httpServer: HttpServer;
let io: SocketIOServer<ClientToServerEvents, ServerToClientEvents>;
let meetingManager: MeetingManager;
let serverUrl: string;
const clients: { close(): void }[] = [];

beforeEach(async () => {
  const app = express();
  httpServer = createServer(app);
  io = new SocketIOServer(httpServer, { parser: msgpackParser });
  meetingManager = new MeetingManager(new InMemoryStore());
  const appSettings = new AppSettingsManager(new InMemoryAppSettingsStore());
  const meetingLookups = new MeetingLookups(meetingManager);
  const sessions = session({ secret: 'test', resave: false, saveUninitialized: false });

  app.use(express.json(), sessions, mockAuth);
  app.use('/api', createMeetingRoutes(meetingManager, io, appSettings, meetingLookups));
  io.engine.use(sessions);
  registerSocketHandlers(io, meetingManager, appSettings, meetingLookups);

  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  serverUrl = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await io.close();
});

/** A meeting chaired by `alice`, and her in it. */
async function aliceInMeeting() {
  const meetingId: string = await createMeeting(serverUrl, { chairs: ['alice'], title: 'Plenary' });
  const alice = await joinMeeting(serverUrl, meetingId, 'alice');
  clients.push(alice);
  return { meetingId, alice };
}

describe('joinMeeting', () => {
  it('has the meeting by the time it resolves', async () => {
    const { meetingId, alice } = await aliceInMeeting();
    expect(alice.getState()).toMatchObject({ id: meetingId, title: 'Plenary' });
  });

  it('keeps up with what others do', async () => {
    const { meetingId, alice } = await aliceInMeeting();
    const seen = alice.next('participant:joined');
    clients.push(await joinMeeting(serverUrl, meetingId, 'bob'));
    const { userId } = await seen;
    expect(alice.getState().participantIds).toContain(userId);
    expect(alice.getState().users[userId].handle).toBe('bob');
  });

  it('joins with the session of somebody who has signed in already', async () => {
    const { meetingId } = await aliceInMeeting();
    const cookie = await signIn(serverUrl, 'bob');
    // The name is only what the client calls them: who they are comes from the cookie.
    const client = await joinMeeting(serverUrl, meetingId, 'whoever signed in', { cookie });
    clients.push(client);
    const handles = client.getState().participantIds.map((id: string) => client.getState().users[id].handle);
    expect(handles).toContain('bob');
  });

  it('connects in the way it’s told to', async () => {
    const { meetingId } = await aliceInMeeting();
    const bob = await joinMeeting(serverUrl, meetingId, 'bob', { transports: ['polling'] });
    clients.push(bob);
    expect(bob.socket.io.engine.transport.name).toBe('polling');
  });

  it('rejects for a meeting that there isn’t', async () => {
    await expect(joinMeeting(serverUrl, 'no-such-meeting', 'alice')).rejects.toThrow('Meeting not found');
  });
});

describe('act', () => {
  it('resolves with the change, once it has been made', async () => {
    const { alice } = await aliceInMeeting();
    const { entry } = await alice.act('agenda:add', { name: 'First', presenters: [] }, 'agenda:added');
    expect(entry.name).toBe('First');
    expect(alice.getState().agenda).toEqual([entry]);
  });

  // The server answers some messages through their acks, and refuses the rest
  // with an `error` event.
  it.each([
    ['agenda:add', { name: 'Mine', presenters: [] }, 'agenda:added'],
    ['queue:setClosed', { closed: true }, 'queue:closedChanged'],
  ])('rejects with the reason if the server refuses %s', async (event, payload, change) => {
    const { meetingId } = await aliceInMeeting();
    const bob = await joinMeeting(serverUrl, meetingId, 'bob');
    clients.push(bob);
    await expect(bob.act(event, payload, change)).rejects.toThrow(/^bob's .* failed: Only chairs can/);
  });
});

describe('actAs', () => {
  it('has someone do 1 thing and leave, once another client has seen it done', async () => {
    const { meetingId, alice } = await aliceInMeeting();
    await alice.act('agenda:add', { name: 'First', presenters: [] }, 'agenda:added');
    await alice.act('meeting:nextAgendaItem', { currentAgendaItemId: null }, 'agenda:advanced');

    const { entry } = await actAs(alice, 'bob', 'queue:add', { type: 'topic', topic: 'A topic' }, 'queue:added');
    expect(alice.getState().queue.entries[entry.id]).toEqual(entry);
    expect(alice.getState().users[entry.userId].handle).toBe('bob');
    await expect.poll(() => getActiveConnectionCount(meetingId)).toBe(1);
  });

  it('rejects with the reason if the server refuses it', async () => {
    const { alice } = await aliceInMeeting();
    const act = actAs(alice, 'bob', 'queue:add', { type: 'topic', topic: 'Too soon' }, 'queue:added');
    await expect(act).rejects.toThrow(/^bob's queue:add failed: /);
  });
});
