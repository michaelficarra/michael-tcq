#!/usr/bin/env node
// mobile-poll.png — a running poll on a phone, where it rises from the
// bottom edge as a sheet no taller than about two thirds of the screen,
// leaving the speaker in view above it, below the phone's one-row
// navigation bar.
//
// The viewport is a 390×844 phone with touch, so the page lays itself out
// as it does on a phone: keycaps hidden, and the poll as a sheet rather
// than a card. Viewed as `domenic`, a participant, who has already voted,
// so their choice shows filled in.
//
// Most scripts seed their meetings as `bakkot`; this one seeds it as
// `ljharb`, to keep `bakkot`'s events under the per-user rate limit across
// the run.

import { DEFAULT_POLL_OPTIONS } from '@tcq/shared';
import { getUrls, runScreenshot, waitUntilVotable } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['ljharb', 'bakkot', 'michaelficarra'],
  primaryChair: 'ljharb',
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
  runPoll: {
    topic: 'Should iterator helpers advance to Stage 4?',
    multiSelect: false,
    options: DEFAULT_POLL_OPTIONS,
    reactions: [
      { as: 'ljharb', optionIndex: 0 },
      { as: 'michaelficarra', optionIndex: 0 },
      { as: 'domenic', optionIndex: 1 },
      { as: 'rkirsling', optionIndex: 1 },
      { as: 'hax', optionIndex: 1 },
      { as: 'nicolo-ribaudo', optionIndex: 2 },
    ],
  },
});

try {
  const options = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  await runScreenshot('mobile-poll', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    await page.getByRole('region', { name: 'Speaking' }).waitFor();
    const poll = page.getByRole('dialog', { name: 'Active poll' });
    await poll.waitFor();
    await waitUntilVotable(poll);
  });
} finally {
  chair.close();
}
