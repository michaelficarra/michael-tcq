import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express, { type RequestHandler } from 'express';
import { githubUser } from './auth/githubUser.js';
import { MeetingLookups } from './meetingLookups.js';
import { MeetingManager } from './meetings.js';
import { publicRoutes } from './publicRoutes.js';
import { InMemoryStore } from './test/inMemoryStore.js';

describe('publicRoutes', () => {
  let clientDist: string;
  let baseUrl: string;
  let close: () => void;
  const meetingManager = new MeetingManager(new InMemoryStore());
  const meeting = meetingManager.create([githubUser({ id: 1, login: 'chair', name: 'Chair', organisation: '' })]);

  // Stands in for what is mounted after the public routes, sessions first.
  const afterwards = vi.fn<RequestHandler>((_req, res) => {
    res.status(418).send('not public');
  });

  beforeAll(async () => {
    // Within a hidden folder, as a checkout may be.
    clientDist = join(await mkdtemp(join(tmpdir(), '.tcq-')), 'client');
    await mkdir(clientDist);
    await mkdir(join(clientDist, 'assets'));
    await writeFile(join(clientDist, 'index.html'), '<title>TCQ</title>');
    await writeFile(join(clientDist, 'assets', 'index-abc123.js'), 'start();');
    await writeFile(join(clientDist, 'favicon.svg'), '<svg/>');

    const app = express();
    app.use(publicRoutes(clientDist, new MeetingLookups(meetingManager)));
    app.use(afterwards);
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });

  afterAll(async () => {
    close();
    await rm(dirname(clientDist), { recursive: true });
  });

  beforeEach(() => {
    afterwards.mockClear();
  });

  it.each([
    ['the home page', '/', '<title>TCQ</title>', 'no-cache'],
    ['a page within the app', '/meeting/bright-pine-lake', '<title>TCQ</title>', 'no-cache'],
    // The client's router takes these as the same page.
    ['a page within the app, in any letter case', '/Meeting/Bright-Pine-Lake', '<title>TCQ</title>', 'no-cache'],
    ['a page within the app, after a slash', '/meeting/bright-pine-lake/', '<title>TCQ</title>', 'no-cache'],
    ['a script', '/assets/index-abc123.js', 'start();', 'public, max-age=31536000, immutable'],
    ['the icon', '/favicon.svg', '<svg/>', 'public, max-age=0'],
  ])('serves %s without needing a session', async (_what, path, body, cacheControl) => {
    const res = await fetch(baseUrl + path);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(body);
    expect(res.headers.get('cache-control')).toBe(cacheControl);
    expect(afterwards).not.toHaveBeenCalled();
  });

  // A page loaded before a deploy asks for files that only the last build had.
  it.each(['GET', 'HEAD'])('answers %s for a file that the build doesn’t have with 404, not a page', async (method) => {
    const res = await fetch(`${baseUrl}/assets/index-def456.js`, { method });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(afterwards).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/meeting'],
    ['HEAD', '/meeting'],
    ['GET', '/meeting/'],
  ])('sends %s %s, a meeting’s address without its ID, to the home page', async (method, path) => {
    const res = await fetch(baseUrl + path, { method, redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/');
    expect(afterwards).not.toHaveBeenCalled();
  });

  // The client would show nothing at all at these, as none of its routes match.
  it.each([
    ['GET', '/Meeting'],
    ['GET', '/meeting/bright-pine-lake/log'],
    ['GET', '/nowhere'],
    ['HEAD', '/nowhere'],
  ])('answers %s %s, which the client has no page for, with 404, not an empty page', async (method, path) => {
    const res = await fetch(baseUrl + path, { method });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(afterwards).not.toHaveBeenCalled();
  });

  it.each(['/', '/meeting/bright-pine-lake'])('says that it has %s without sending it', async (path) => {
    const res = await fetch(baseUrl + path, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it.each([
    '/api/health',
    '/api/version',
    '/api/auth/providers',
    `/api/meetings/${meeting.id}/preview`,
    // The ID of a meeting is the same one in any letter case.
    `/api/meetings/${meeting.id.toUpperCase()}/preview`,
  ])('answers %s without needing a session', async (path) => {
    expect((await fetch(baseUrl + path)).ok).toBe(true);
    expect(afterwards).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/me'],
    ['GET', '/auth/logout'],
    ['GET', '/socket.io/nowhere'],
    ['POST', '/'],
  ])('leaves %s %s to what comes after', async (method, path) => {
    expect((await fetch(baseUrl + path, { method })).status).toBe(418);
  });

  it.each(['/', '/meeting/bright-pine-lake'])(
    'leaves %s to what comes after when the client hasn’t been built',
    async (path) => {
      const app = express();
      app.use(publicRoutes(join(clientDist, 'nowhere'), new MeetingLookups(meetingManager)));
      app.use(afterwards);
      const server = app.listen(0);
      await new Promise((resolve) => server.once('listening', resolve));
      try {
        const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`);
        expect(res.status).toBe(418);
      } finally {
        server.close();
      }
    },
  );
});
