#!/usr/bin/env node
// meeting-log.png — the Log tab, which reads as the meeting's minutes. To
// fill in a finished item's section and the running item's, we:
//   - start the meeting, so the first presenter introduces the first item
//   - call one queued topic, then a reply to it, which nests under it
//   - run a poll, then stop it, so its results are logged under the item
//   - advance past the item with a conclusion, leaving two topics queued
// The second item is then running, with its presenter's introduction
// still under way.
//
// Height ~825 fits both sections, from the day heading down to the line
// saying when the meeting started, above the footer of entry buttons and
// chair dock that runs below every tab.

import { DEFAULT_POLL_OPTIONS } from '@tcq/shared';
import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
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
  advancePastAgendaItems: 1,
});

try {
  await runScreenshot('meeting-log', { viewport: { width: 800, height: 825 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#log`);
    await page.getByRole('tabpanel', { name: 'Log' }).waitFor();
    // The Export button only renders when the log has at least one
    // entry — waiting on it confirms the log fetch via
    // /api/meetings/:id/log has completed.
    await page.getByRole('button', { name: 'Export' }).waitFor({ timeout: 10_000 });
  });
} finally {
  await chairSocket.close();
}
