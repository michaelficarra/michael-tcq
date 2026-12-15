#!/usr/bin/env node
// queue-chair.png — the Queue tab from a chair's perspective. Shows a
// point of order waiting for a chair to deal with it, the now card (the
// current agenda item, the presenter's opening turn, and who is up next), a
// participant's poll request waiting for a chair below it, the speaker
// queue with chair controls (drag handles, an actions menu on every entry),
// a populated queue with priority-ordered entries, and, along the bottom,
// the entry buttons above the chair dock (Next speaker and its preview, the
// agenda step, Create poll, and the Queue menu).
//
// The browser's clock is set 12 minutes into the item, so its timers and
// progress bar read as a meeting under way rather than one a second old.
//
// Viewed as `bakkot`, who is a chair on this meeting — switching off
// the default `admin` mock user so the nav avatar shows a real
// identity. Height ~1030 fits the point of order, the now card, the poll
// request, and every entry in the queue above the entry buttons and the dock.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'bakkot',
  agenda: [
    {
      name: 'Iterator helpers for Stage 4',
      presenters: ['michaelficarra'],
      duration: 30,
    },
    {
      name: 'Pattern matching for Stage 2.7',
      presenters: ['hax'],
      duration: 45,
    },
  ],
  start: true,
  queue: [
    { as: 'bakkot', topic: 'Memory overhead of deeply chained lazy iterators' },
    { as: 'ljharb', topic: 'Web compatibility risk with the proposed method names' },
    { as: 'eemeli', topic: '👍 I support this. (EOM)' },
    {
      as: 'michaelficarra',
      topic: 'Spec text uses « » notation inconsistently here',
      type: 'question',
    },
  ],
  pointsOfOrder: [{ as: 'hax', reason: 'Remote attendees can’t hear the presenter', supporters: ['syg', 'littledan'] }],
  pollRequests: [
    {
      as: 'rkirsling',
      topic: 'Follow Array.prototype’s naming precedent?',
      multiSelect: false,
      options: [
        { emoji: '👍', label: 'Yes' },
        { emoji: '👎', label: 'No' },
        { emoji: '🤔', label: 'Need more time' },
      ],
    },
  ],
});

const itemStart = Date.parse(chair.getState().current.agendaItemStartTime);
const options = { viewport: { width: 800, height: 1030 }, fixedTime: itemStart + (12 * 60 + 41) * 1000 };

try {
  await runScreenshot('queue-chair', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    // Wait for a chair-only control to render — confirms the page has
    // resolved as a chair before we screenshot.
    await page.getByRole('button', { name: /^(Next agenda item|Conclude meeting)$/ }).waitFor();
    await page.getByRole('region', { name: 'Poll requests' }).waitFor();
    // The avatars come from elsewhere, so they can be slower.
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  });
} finally {
  chair.close();
}
