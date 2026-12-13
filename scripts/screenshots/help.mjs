#!/usr/bin/env node
// help.png — the Help tab's user guide. Viewed as `bakkot`, who is the
// meeting's chair, so the guide's part for chairs renders too (HelpPanel
// passes `showChairHelp={useIsChair()}` on the meeting page).
//
// Height ~900 — enough for the contents list, with both parts, beside
// the guide's title, introduction, and first sections.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot'],
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
});

try {
  await runScreenshot('help', { viewport: { width: 800, height: 900 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#help`);
    await page.getByRole('tabpanel', { name: 'Help' }).waitFor();
    await page.getByRole('heading', { name: 'How to Use TCQ' }).waitFor();
    // The avatar in the nav bar comes from elsewhere, so it can be slower.
    await page.waitForFunction(() => [...document.querySelectorAll('nav img')].every((img) => img.complete));
  });
} finally {
  chair.close();
}
