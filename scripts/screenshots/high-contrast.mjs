#!/usr/bin/env node
// high-contrast.png — the Agenda tab partway through a meeting, in the high
// contrast light theme, set as dark-mode.mjs sets the dark one.
//
// It shows what the high contrast themes draw differently from the others:
// the finished item is at full strength rather than faded, the current one
// has an outline around its tint, and the session's bar, the durations, and
// the avatars have edges. The session runs past its capacity, so the stripes
// that mark the time beyond it show too. Below, Reply, which nobody can enter
// the queue with until there is a topic, has dashed edges rather than fading.
//
// Viewed as `domenic`, a participant, with the browser's clock set 12 minutes
// into the item, as in queue-chair.png. Seeded as `michaelficarra`, as
// sessions.png is, to keep `bakkot`'s events under the per-user rate limit
// across the run. Height ~640 fits the whole agenda; any shorter, and the tab,
// which centres the current item as it opens, would scroll.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'michaelficarra',
  agenda: [
    { name: 'Report from the ECMA-262 editors', presenters: ['michaelficarra'], duration: 20 },
    { name: 'Iterator helpers for Stage 4', presenters: ['bakkot'], duration: 30 },
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax', 'domenic'], duration: 45 },
    { name: 'Structs for Stage 2', presenters: ['rkirsling'], duration: 30 },
  ],
  sessions: [{ name: 'Day 1 — Morning', capacity: 100, afterIndex: -1 }],
  start: true,
  advancePastAgendaItems: 1,
  conclusions: ['ES2027 candidate draft to be cut in February.'],
  tookMinutes: [18],
});

const itemStart = Date.parse(chair.getState().current.agendaItemStartTime);

try {
  const options = {
    viewport: { width: 800, height: 640 },
    theme: 'high-contrast-light',
    fixedTime: itemStart + (12 * 60 + 41) * 1000,
  };
  await runScreenshot('high-contrast', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#agenda`);
    await page.getByRole('list', { name: 'Agenda items' }).getByText('Day 1 — Morning').waitFor();
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  });
} finally {
  chair.close();
}
