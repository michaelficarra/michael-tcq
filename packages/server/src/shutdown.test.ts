import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { io as ioClient } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { AdvanceResponse, LogEntry, MeetingState } from '@tcq/shared';
import { spawnServer, type SpawnedServer } from './test/spawnServer.js';

/** POST `body` to `path` on `server`, as the mock user, and give the answer. */
const post = (server: SpawnedServer, path: string, body: object) =>
  fetch(`${server.url}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

/** GET `path` from `server`, as the mock user. */
const get = (server: SpawnedServer, path: string) => fetch(`${server.url}${path}`).then((r) => r.json());

/** Connect to a meeting as the app does, returning the client once it has been sent the meeting. */
async function openMeeting(server: SpawnedServer, meetingId: string) {
  const client = ioClient(server.url, {
    transports: ['websocket'],
    parser: msgpackParser,
    auth: { meetingId },
    reconnection: false,
  });
  const meeting = await new Promise<MeetingState>((resolve) => client.once('state', resolve));
  return { client, meeting };
}

/** Create a meeting, chaired by the mock user, with an agenda of `names`. */
async function meetingWith(server: SpawnedServer, names: string[]): Promise<string> {
  const { id } = await post(server, '/api/meetings', { chairs: [{ handle: 'admin' }] });
  const source = JSON.stringify(names.map((name) => ({ type: 'topic', name })));
  expect(await post(server, `/api/meetings/${id}/import-agenda-file`, { source })).toMatchObject({
    imported: names.length,
  });
  return id;
}

// Runs the server itself, as whether a signal reaches the code that saves, and
// whether a new process finds what the old one saved, is what matters.
describe('stopping the server', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'saves the latest changes on %s',
    async (signal) => {
      const server = await spawnServer({ NODE_ENV: 'test' });
      try {
        const id = await meetingWith(server, ['Added just before the server stopped']);

        server.kill(signal);

        expect(await server.exited).toEqual([0, null]);
        expect(await readFile(join(server.meetingsDir, `${id}.json`), 'utf8')).toContain(
          'Added just before the server stopped',
        );
      } finally {
        await server.dispose();
      }
    },
    30_000,
  );

  it('carries on where it left off when started again', async () => {
    const server = await spawnServer({ NODE_ENV: 'test' });
    try {
      const id = await meetingWith(server, ['First item', 'Second item']);
      const { client } = await openMeeting(server, id);
      try {
        const send = (event: string, payload: object) =>
          new Promise<AdvanceResponse>((resolve) =>
            (client.emit as (...args: unknown[]) => void)(event, payload, resolve),
          );
        expect(await send('meeting:nextAgendaItem', { currentAgendaItemId: null })).toEqual({ ok: true });
        expect(await send('queue:add', { type: 'topic', topic: 'Raised before the restart' })).toEqual({ ok: true });
      } finally {
        client.disconnect();
      }

      await server.restart();

      const { client: after, meeting } = await openMeeting(server, id);
      after.disconnect();
      expect(meeting.agenda.map((entry) => entry.name)).toEqual(['First item', 'Second item']);
      expect(meeting.current.agendaItemId).toBe(meeting.agenda[0].id);
      expect(Object.values(meeting.queue.entries).map((entry) => entry.topic)).toEqual(['Raised before the restart']);
      const log: LogEntry[] = await get(server, `/api/meetings/${id}/log`);
      expect(log.map((entry) => entry.type)).toEqual(['meeting-started', 'agenda-item-started']);
    } finally {
      await server.dispose();
    }
  }, 60_000);
});
