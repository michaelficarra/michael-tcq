#!/usr/bin/env node
// active-poll.png — an active poll with reactions tallied across the
// default options. Several TC39 members join to react, so that the
// counts are non-zero.
//
// Captures the full viewport (no clip), so the poll's card appears in
// the corner of the meeting, whose queue and controls stay in use
// beside it. Height ~840 fits the speaker above the card, which is as
// tall as its 7 options and the chair's buttons, and the queue beside it.

import { DEFAULT_POLL_OPTIONS } from '@tcq/shared';
import { getUrls, runScreenshot, waitUntilVotable } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot'],
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
  // The first takes the floor, and the rest wait. Short, to fit beside the card.
  queue: [
    { as: 'ljharb', topic: 'Closing the inner iterator' },
    { as: 'syg', topic: 'Memory overhead of wrappers' },
    { as: 'nicolo-ribaudo', topic: 'Babel’s polyfill is ready' },
    { as: 'ptomato', topic: 'test262 coverage' },
    { as: 'domenic', topic: 'Web platform iterators' },
  ],
  advancePastSpeakers: 1,
  runPoll: {
    topic: 'Should iterator helpers advance to Stage 4?',
    multiSelect: false,
    // The poll setup form's defaults, so the screenshot looks like what a
    // chair would produce with no customisation.
    options: DEFAULT_POLL_OPTIONS,
    // Spread reactions so the bar weights look natural — heavier on
    // support, a couple indifferent, one confused.
    reactions: [
      { as: 'bakkot', optionIndex: 0 },
      { as: 'ljharb', optionIndex: 0 },
      { as: 'michaelficarra', optionIndex: 0 },
      { as: 'domenic', optionIndex: 1 },
      { as: 'rkirsling', optionIndex: 1 },
      { as: 'hax', optionIndex: 1 },
      { as: 'jridgewell', optionIndex: 1 },
      { as: 'nicolo-ribaudo', optionIndex: 2 },
      { as: 'shvaikalesh', optionIndex: 2 },
      { as: 'legendecas', optionIndex: 6 },
    ],
  },
});

try {
  await runScreenshot('active-poll', { viewport: { width: 800, height: 840 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    // Bumped from Playwright's default 30s: under spawn-mode load the
    // active-poll state can take a moment longer to land than usual.
    const poll = page.getByRole('region', { name: 'Active poll' });
    await poll.waitFor({ timeout: 60_000 });
    await waitUntilVotable(poll);
  });
} finally {
  chair.close();
}
