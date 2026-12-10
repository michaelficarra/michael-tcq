#!/usr/bin/env node
// home-page.png — the home page: the row for joining a meeting by link or
// ID or starting a new one, then the viewer's meetings: one they chair, one
// they present in, and one they only joined. Under "Live now" is the one the
// viewer chairs, tagged "Chair", started on its first agenda item with 3
// people connected. Under "Recent", last active 2 hours and 5 days ago, are
// the one they present in, tagged "Presenter", and the one they only joined,
// titled with its ID and untagged. The viewer is `chicoxyzzy`, deliberately
// chosen because they aren't a chair or participant on any other
// screenshot's seeded meeting — so /api/my-meetings returns exactly these 3
// meetings even in a full regen run where multiple meetings are created
// across the suite.
//
// Height ~500: fits the row and both lists, with minimal empty
// space below. Standalone-runnable against the default dev server on
// localhost:3000/5173.

import { getUrls, runScreenshot } from './lib.mjs';
import { assertServerRunning, createMeeting, openMeetingSocket, populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

await assertServerRunning(serverUrl);
// Created in this order so the titled meeting is the more recently active
// of the 2, and leads the Recent list: populating its agenda is activity,
// but joining a meeting isn't. Each socket closes before the shot, leaving
// both meetings with nobody connected.
const untitledId = await createMeeting(serverUrl, { chairs: ['ljharb'] });
await (await openMeetingSocket(serverUrl, untitledId, 'chicoxyzzy')).close();
const { meetingId: titledId, chairSocket: titledChairSocket } = await populate(serverUrl, {
  title: 'ECMA-262 editors’ call',
  chairs: ['bakkot'],
  agenda: [{ name: 'Editorial PRs', presenters: ['chicoxyzzy'] }],
});
await titledChairSocket.close();

// How long before the shot each Recent meeting was last active. The server
// stamps a meeting's last activity as it happens, so both would read "just
// now"; the scenario backdates them in the /api/my-meetings response
// instead, keeping the titled meeting the more recent, as the list orders
// them. Each age sits well inside its unit: the page reads its clock as it
// loads, a moment before the response is rewritten, and then only every
// 15 seconds, so an age of exactly 2 hours would read "1 hr ago" at first.
const HOUR = 60 * 60 * 1000;
const backdatedBy = new Map([
  [titledId, 2.25 * HOUR],
  [untitledId, (5 * 24 + 3) * HOUR],
]);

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
    // Routing also turns off the HTTP cache, so every refetch gets a full
    // response to rewrite rather than a bodiless 304.
    await page.route('**/api/my-meetings', async (route) => {
      const response = await route.fetch();
      const meetings = await response.json();
      for (const meeting of meetings) {
        const age = backdatedBy.get(meeting.id);
        if (age !== undefined) meeting.lastActivity = new Date(Date.now() - age).toISOString();
      }
      await route.fulfill({ response, json: meetings });
    });
    await page.goto(`${clientUrl}/`);
    await switchUser('chicoxyzzy');
    // The lists stay hidden until /api/my-meetings resolves, so wait for
    // both, with the live meeting's count and the Recent meetings' backdated
    // activity, before capturing.
    await page.getByRole('region', { name: 'Live now' }).getByText('Live · 3 connected').waitFor();
    const recent = page.getByRole('region', { name: 'Recent' });
    await recent.getByText('2 hr ago').waitFor();
    await recent.getByText('5d ago').waitFor();
  });
} finally {
  await Promise.all([chairSocket, ...participantSockets].map((socket) => socket.close()));
}
