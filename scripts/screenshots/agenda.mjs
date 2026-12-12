#!/usr/bin/env node
// agenda.png — the Agenda tab as a chair sees it: the chairs' avatars
// with Manage and Export beside them, a sequence of numbered agenda items
// with presenters and estimates, each with a drag handle, and the controls
// for adding a prologue, an item, or an epilogue. No sessions (those get
// their own shot).
//
// The chair has chosen Add item below from the 4th item's ⋯ menu, so the
// form for the new item has opened in place beneath it, part filled in,
// with a presenter chip and the name field focused.
//
// Viewed as `bakkot`, a chair whose short name leaves the nav room for the
// meeting's title, but seeded as `michaelficarra`, as every event as
// `bakkot`, who seeds most other scripts' meetings back to back, brings
// later scripts closer to the server's per-user rate limit. Height ~1040
// fits the chairs, the boxes for adding a prologue and an epilogue, the 7
// agenda items, and the open form, above the footer of entry buttons and
// chair dock that runs below every tab. Before the meeting starts, the
// entry buttons give way to a notice.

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
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
    { name: 'Temporal Stage 4 readiness', presenters: ['ljharb'], duration: 30 },
    { name: 'Decimal for Stage 2', presenters: ['domenic'], duration: 30 },
    { name: 'Summary of decisions and action items', presenters: ['bakkot'], duration: 10 },
  ],
});

try {
  await runScreenshot('agenda', { viewport: { width: 800, height: 1040 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#agenda`);
    await page.getByRole('tabpanel', { name: 'Agenda' }).waitFor();

    await page.getByRole('button', { name: 'Actions for Pattern matching for Stage 2.7', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Add item below', exact: true }).click();
    // Chosen from the suggestions, so the chip carries hax's avatar; Enter
    // would add the bare text as an unknown presenter's chip.
    await page.getByLabel('Presenters').fill('hax');
    await page.getByRole('listbox').getByRole('option').filter({ hasText: 'HE Shi-Jun' }).click();
    await page.getByLabel('Estimate', { exact: true }).fill('20');
    // Filled last, so the form is left as it opens: with its name focused.
    await page.getByLabel('Agenda Item Name').fill('Pattern matching: continuation');
    // Park the pointer in the empty margin beside the rows, where it
    // reveals no row's ⋯ button.
    await page.mouse.move(795, 300);
  });
} finally {
  chair.close();
}
