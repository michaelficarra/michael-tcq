#!/usr/bin/env node
// meeting-log.png — the Log tab, which reads as the meeting's minutes. To
// fill in a finished item's section and the running item's, we:
//   - start the meeting, so the first presenter introduces the first item
//   - call one queued topic, then a reply to it, which nests under it
//   - run a poll, then stop it, so its results are logged under the item
//   - advance past the item with a conclusion, leaving two topics queued,
//     and then past the second item
// The third item is then running, with its presenter's introduction still
// under way. It is in the agenda's second session, and the others in its
// first, so the log has a heading for each.
//
// Width 1100 is enough for the contents list beside the minutes. Height
// ~1124 fits all 3 sections, down to the line saying when the meeting
// started, below the line saying who is speaking, and above the footer of
// entry buttons and chair dock that runs below every tab.

import { DEFAULT_POLL_OPTIONS } from '@tcq/shared';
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
      name: 'Decimal for Stage 2',
      presenters: ['domenic'],
      duration: 30,
    },
    {
      name: 'Pattern matching for Stage 2.7',
      presenters: ['hax'],
      duration: 45,
    },
  ],
  sessions: [
    { name: 'Day 1 — Morning', capacity: 90, afterIndex: -1 },
    { name: 'Day 1 — Afternoon', capacity: 120, afterIndex: 1 },
  ],
  start: true,
  queue: [
    { as: 'bakkot', topic: 'Memory overhead of deeply chained lazy iterators' },
    { as: 'ljharb', topic: 'Web compatibility risk with the proposed method names' },
    { as: 'domenic', topic: 'Coordination with the HTML spec for integration points' },
  ],
  advancePastSpeakers: 1,
  responses: [{ as: 'michaelficarra', topic: 'Each step allocates no more than a hand-written generator would' }],
  runPoll: {
    topic: 'Should iterator helpers advance to Stage 4?',
    multiSelect: false,
    options: DEFAULT_POLL_OPTIONS,
    reactions: [
      { as: 'bakkot', optionIndex: 0 },
      { as: 'ljharb', optionIndex: 1 },
      { as: 'michaelficarra', optionIndex: 0 },
      { as: 'domenic', optionIndex: 1 },
      { as: 'hax', optionIndex: 2 },
    ],
    stop: true,
  },
  advancePastAgendaItems: 2,
  conclusions: ['Iterator helpers reach Stage 4.', 'To return with a smaller API at a later meeting.'],
});

try {
  await runScreenshot('meeting-log', { viewport: { width: 1100, height: 1124 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#log`);
    await page.getByRole('tabpanel', { name: 'Log' }).waitFor();
    // The Export button only renders when the log has at least one
    // entry — waiting on it confirms the log fetch via
    // /api/meetings/:id/log has completed.
    await page.getByRole('button', { name: 'Export' }).waitFor({ timeout: 10_000 });
    // The speakers' avatars come from elsewhere, so they can be slower.
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  });
} finally {
  chair.close();
}
