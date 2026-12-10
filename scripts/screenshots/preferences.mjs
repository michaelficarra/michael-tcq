#!/usr/bin/env node
// preferences.png — the Preferences dialog, opened with `,` inside a
// meeting, in the dark theme: the keyboard-shortcuts switch, the
// notifications switch with a checkbox per event, the theme, and the
// saved topics. It gives the dark palette a dialog as well as the queue
// that dark-mode.png shows.
//
// Notifications are on. Headless Chromium refuses notification permission
// whatever the context grants, which would leave the switch off and every
// event's checkbox disabled, so the page is told permission was granted
// and that the viewer has already switched notifications on.
//
// Captures the full viewport (no clip), with the dialog floating over the
// dimmed queue tab. Height ~880 fits the whole dialog.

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
  const options = { viewport: { width: 800, height: 880 }, theme: 'dark' };
  await runScreenshot('preferences', options, async ({ page, context, switchUser }) => {
    await context.addInitScript(() => {
      Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
      Notification.requestPermission = () => Promise.resolve('granted');
      try {
        localStorage.setItem('tcq-notifications-enabled', 'true');
      } catch {
        // Without localStorage the switch shows off, which still makes a
        // usable screenshot.
      }
    });
    await page.goto(`${clientUrl}/`);
    await switchUser('rkirsling');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    await page.getByRole('group', { name: 'Queue entry types' }).waitFor();
    await page.locator('body').press(',');
    const dialog = page.getByRole('dialog', { name: 'Preferences' });
    await dialog.waitFor();
    await dialog.getByRole('switch', { name: 'Notifications', exact: true, checked: true }).waitFor();
  });
} finally {
  await chairSocket.close();
}
