#!/usr/bin/env node
// home-page.png — the home page: the row for joining a meeting by link or
// ID or starting a new one, then the viewer's meetings, 1 in each list. "In
// progress" has the one the viewer chairs, tagged "Chair", started on its
// first agenda item with 3 people connected. "Coming up" has one that they
// present in, tagged "Presenter", last active 2 hours ago, and "Concluded" one
// that they only joined, untagged, from 62 days ago. The viewer is
// `chicoxyzzy`, deliberately chosen because they aren't a chair or participant
// on any other screenshot's seeded meeting — so /api/my-meetings returns
// exactly these 3 meetings even in a full regen run where multiple meetings
// are created across the suite.
//
// Height ~600: fits the row and the 3 lists, with minimal empty
// space below. Standalone-runnable against the default dev server on
// localhost:3000/5173.

import { getUrls, runScreenshot } from './lib.mjs';
import { assertServerRunning, joinMeeting } from '../lib/meetingClient.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

await assertServerRunning(serverUrl);
// Everyone leaves these 2 before the shot, so that nobody is connected to them.
const { meetingId: concludedId, chair: concludedChair } = await populate(serverUrl, {
  title: 'TC39 111th plenary',
  chairs: ['ljharb'],
  agenda: [{ name: 'Closing and next meeting', presenters: ['ljharb'] }],
  start: true,
  advancePastAgendaItems: 1,
});
(await joinMeeting(serverUrl, concludedId, 'chicoxyzzy')).close();
concludedChair.close();
const { meetingId: comingUpId, chair: comingUpChair } = await populate(serverUrl, {
  title: 'ECMA-262 editors’ call',
  chairs: ['bakkot'],
  agenda: [{ name: 'Editorial PRs', presenters: ['chicoxyzzy'] }],
});
comingUpChair.close();

// How long before the shot each of the 2 was last active. The server stamps a
// meeting's last activity as it happens, so both would read "just now"; the
// scenario backdates them in the /api/my-meetings response instead. Each age
// sits well inside its unit: the page reads its clock as it loads, a moment
// before the response is rewritten, and then only every 15 seconds, so an age
// of exactly 2 hours would read "1 hr ago" at first.
const HOUR = 60 * 60 * 1000;
const backdatedBy = new Map([
  [comingUpId, 2.25 * HOUR],
  [concludedId, (62 * 24 + 3) * HOUR],
]);

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['chicoxyzzy'],
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
});
// The chair and these 2 make the 3 connections that its row counts.
const participants = await Promise.all(
  ['bakkot', 'ljharb'].map((username) => joinMeeting(serverUrl, meetingId, username)),
);

try {
  await runScreenshot('home-page', { viewport: { width: 800, height: 600 } }, async ({ page, switchUser }) => {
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
    // all 3, with the live meeting's count and the others' backdated activity,
    // before capturing.
    const list = (name) => page.getByRole('region', { name });
    await list('In progress').getByText('Live · 3 connected').waitFor();
    await list('Coming up').getByText('2 hr ago').waitFor();
    await list('Concluded').getByText('62d ago').waitFor();
  });
} finally {
  for (const client of [chair, ...participants]) client.close();
}
