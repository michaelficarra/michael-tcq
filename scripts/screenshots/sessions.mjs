#!/usr/bin/env node
// sessions.png — the Agenda tab with sessions interleaved among the
// items, partway through the meeting. Each session header says how much
// of its capacity remains, over a capacity bar; the 2nd session is
// deliberately overfilled to exercise the overflow indicators (red header
// text, the mark on its bar where the capacity ends and the striped red
// after it, the divider, and red duration pills).
//
// Beside the agenda, the list of its sessions marks the one being read and
// says where the meeting is. Width 1100 is enough for the list to show.
//
// The first 2 items are done: they are dimmed, with their conclusions
// beneath them, the time they took in their pills, and links to their
// sections of the Log, and are drawn lighter in the 1st session's bar.
// The 3rd is running: it is highlighted in teal and labelled Now, its
// piece of the session's bar is a deeper teal than the rest, and the time
// it has run so far, from a browser clock set 8 minutes into it, is
// measured against its estimate, with the time it has left, before its
// presenter.
//
// Captured from a participant's perspective: the viewer, `domenic`, is
// NOT a chair on this meeting, so the chair-only per-row ⋯ menus and
// controls for adding don't render. The session headers, bars, and
// duration pills are visible to everyone. Seeded as `michaelficarra`, as
// every event as `bakkot`, who seeds most other scripts' meetings back to
// back, brings later scripts closer to the server's per-user rate limit.
//
// Sessions are added (server appends to end) and then reordered into
// position via agenda:reorder. `afterIndex` is an index into the
// `agenda` array above; -1 places the session at position 0.
// Height ~874 fits the chairs, 2 sessions, and their items (including the
// conclusions and the overflow tail) snugly, below the line saying who is
// speaking, and above the entry buttons that run below every tab. Any
// shorter, and the tab, which centres the running item as it opens, would
// scroll.
//
// The session names carry zoned date-times, which the Agenda shows in the
// viewer's time zone. The locale and zone are pinned (a London viewer of a
// meeting in New York) so the shot doesn't vary with the machine's settings.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'michaelficarra',
  agenda: [
    { name: 'Opening, welcome, and roll call', presenters: ['bakkot'], duration: 5 },
    { name: 'Report from the ECMA-262 editors', presenters: ['michaelficarra'], duration: 15 },
    { name: 'Iterator helpers for Stage 4', presenters: ['bakkot'], duration: 30 },
    // 2nd session starts here.
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
    { name: 'Temporal Stage 4 readiness', presenters: ['ljharb'], duration: 60 },
    { name: 'Decimal for Stage 2', presenters: ['domenic'], duration: 45 },
    { name: 'Structs for Stage 2', presenters: ['rkirsling'], duration: 45 },
  ],
  // Session 1 covers items 0..2 (7 + 18 + 30 = 55 mins, fits within 90).
  // Session 2 covers items 3..6 (195 mins, exceeds 120 — overflow tail of 75m).
  sessions: [
    { name: 'Day 1 — Morning, from 2026-12-08T10:00[America/New_York]', capacity: 90, afterIndex: -1 },
    { name: 'Day 1 — Afternoon, from 2026-12-08T13:00[America/New_York]', capacity: 120, afterIndex: 2 },
  ],
  start: true,
  advancePastAgendaItems: 2,
  conclusions: [
    'Quorum confirmed; minutes of the 111th meeting approved.',
    'ES2027 candidate draft to be cut in February.',
  ],
  tookMinutes: [7, 18],
});

const itemStart = Date.parse(chair.getState().current.agendaItemStartTime);

try {
  const options = {
    viewport: { width: 1100, height: 874 },
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    fixedTime: itemStart + (8 * 60 + 20) * 1000,
  };
  await runScreenshot('sessions', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#agenda`);
    await page.getByRole('tabpanel', { name: 'Agenda' }).waitFor();
    // Wait for the 2nd session header — its presence confirms the
    // reorder steps have all been applied and the panel has rendered.
    const agenda = page.getByRole('list', { name: 'Agenda items' });
    await agenda.getByText('Day 1 — Afternoon, from').waitFor();
    // The avatars come from elsewhere, so they can be slower.
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  });
} finally {
  chair.close();
}
