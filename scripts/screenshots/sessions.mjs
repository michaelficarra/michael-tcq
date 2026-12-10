#!/usr/bin/env node
// sessions.png — the Agenda tab with sessions interleaved among the
// items. Each session header says how much of its capacity remains,
// over a capacity bar; the second session is deliberately
// overfilled to exercise the overflow indicators (red header text, the
// striped red end of its bar, the divider, and red duration pills).
//
// Captured from a participant's perspective: the viewer, `domenic`, is
// NOT a chair on this meeting, so the chair-only per-row ⋯ menus and
// controls for adding don't render. The session headers, bars, and
// duration pills are visible to everyone.
//
// Sessions are added (server appends to end) and then reordered into
// position via agenda:reorder. `afterIndex` is an index into the
// `agenda` array above; -1 places the session at position 0.
// Height ~580 fits the chairs, two sessions, and their items
// (including the overflow tail) snugly.
//
// The session names carry zoned date-times, which the Agenda shows in the
// viewer's time zone. The locale and zone are pinned (a London viewer of a
// meeting in New York) so the shot doesn't vary with the machine's settings.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'bakkot',
  agenda: [
    { name: 'Opening, welcome, and roll call', presenters: ['bakkot'], duration: 5 },
    { name: 'Report from the ECMA-262 editors', presenters: ['michaelficarra'], duration: 15 },
    { name: 'Iterator helpers for Stage 4', presenters: ['bakkot'], duration: 30 },
    // Second session starts here.
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
    { name: 'Temporal Stage 4 readiness', presenters: ['ljharb'], duration: 60 },
    { name: 'Decimal for Stage 2', presenters: ['domenic'], duration: 45 },
    { name: 'Structs for Stage 2', presenters: ['rkirsling'], duration: 45 },
  ],
  // Session 1 covers items 0..2 (50 mins, fits within 90).
  // Session 2 covers items 3..6 (195 mins, exceeds 120 — overflow tail of 75m).
  sessions: [
    { name: 'Day 1 — Morning, from 2026-12-08T10:00[America/New_York]', capacity: 90, afterIndex: -1 },
    { name: 'Day 1 — Afternoon, from 2026-12-08T13:00[America/New_York]', capacity: 120, afterIndex: 2 },
  ],
});

try {
  const options = { viewport: { width: 800, height: 580 }, locale: 'en-GB', timezoneId: 'Europe/London' };
  await runScreenshot('sessions', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#agenda`);
    await page.getByRole('tabpanel', { name: 'Agenda' }).waitFor();
    // Wait for the second session header — its presence confirms the
    // reorder steps have all been applied and the panel has rendered.
    await page.getByText('Day 1 — Afternoon, from').waitFor();
  });
} finally {
  await chairSocket.close();
}
