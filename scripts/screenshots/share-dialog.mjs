#!/usr/bin/env node
// share-dialog.png — the "Invite people" dialog, opened from Share in the
// hamburger menu: the meeting link with Copy link, the QR code, and the
// meeting ID in large type, with the meeting's title in the heading.
//
// Captures the full viewport (no clip), with the dialog floating over the
// dimmed queue tab and the titled nav visible above it. Height ~700 fits
// the dialog with room to spare.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot'],
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
});

try {
  await runScreenshot('share-dialog', { viewport: { width: 800, height: 700 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('michaelficarra');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('menuitem', { name: 'Share' }).click();
    await page.getByRole('dialog', { name: 'Invite people' }).waitFor();
  });
} finally {
  await chairSocket.close();
}
