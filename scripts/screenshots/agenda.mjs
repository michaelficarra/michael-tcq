#!/usr/bin/env node
// agenda.png — the Agenda tab showing the chairs' avatars and a
// sequence of numbered agenda items with presenters and estimates. No
// sessions (those get their own shot).
//
// Captured from a participant's perspective: the viewer, `domenic`, is
// NOT a chair on this meeting, so the chair-only controls (adding and
// exporting, the per-row ⋯ menus, drag handles, and the Manage chairs
// button) don't render. Height ~450 fits the chairs
// and the seven agenda items snugly.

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
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
    { name: 'Temporal Stage 4 readiness', presenters: ['ljharb'], duration: 30 },
    { name: 'Decimal for Stage 2', presenters: ['domenic'], duration: 30 },
    { name: 'Summary of decisions and action items', presenters: ['bakkot'], duration: 10 },
  ],
});

try {
  await runScreenshot('agenda', { viewport: { width: 800, height: 450 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#agenda`);
    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
    await agendaPanel.waitFor();
    // Wait for the first item to appear in the rendered list.
    await agendaPanel.getByText('Opening, welcome, and roll call').waitFor();
  });
} finally {
  await chairSocket.close();
}
