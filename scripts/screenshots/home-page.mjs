#!/usr/bin/env node
// home-page.png — the home page: the row for joining a meeting by link or
// ID or starting a new one, then the viewer's meetings. One is under "Live
// now", started on its first agenda item with 3 people connected; 2 are
// under "Recent", created over REST so nobody has ever connected, one of
// them titled with its ID. The viewer is `chicoxyzzy`, deliberately chosen because they
// aren't a chair or participant on any other screenshot's seeded meeting
// — so /api/my-meetings returns exactly these 3 meetings even in a full
// regen run where multiple meetings are created across the suite.
//
// Height ~500: fits the row and both lists, with minimal empty
// space below. Standalone-runnable against the default dev server on
// localhost:3000/5173.

import { getUrls, runScreenshot } from './lib.mjs';
import { assertServerRunning, createMeeting, openMeetingSocket, populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

await assertServerRunning(serverUrl);
// Created in this order so the titled meeting is the more recently active
// of the 2, and leads the Recent list.
await createMeeting(serverUrl, { chairs: ['chicoxyzzy'] });
await createMeeting(serverUrl, { chairs: ['chicoxyzzy'], title: 'ECMA-262 editors’ call' });

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['chicoxyzzy'],
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
});
// The chair's socket and these 2 make the 3 connections the Live now row counts.
const participantSockets = await Promise.all(
  ['bakkot', 'ljharb'].map((username) => openMeetingSocket(serverUrl, meetingId, username)),
);

try {
  await runScreenshot('home-page', { viewport: { width: 800, height: 500 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('chicoxyzzy');
    // The lists stay hidden until /api/my-meetings resolves, so wait for
    // both, with the live meeting's count, before capturing.
    await page.getByRole('region', { name: 'Live now' }).getByText('Live · 3').waitFor();
    await page.getByRole('region', { name: 'Recent' }).getByRole('link').nth(1).waitFor();
  });
} finally {
  await Promise.all([chairSocket, ...participantSockets].map((socket) => socket.close()));
}
