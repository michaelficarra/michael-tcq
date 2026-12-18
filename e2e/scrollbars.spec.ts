/**
 * Layouts that a scrollbar could change. A scrollbar takes its width from
 * inside whatever it scrolls, and Playwright tells headless Chromium to draw
 * none, so everywhere else such a change would pass unnoticed in Chromium.
 * Here it draws them, as browsers do on Windows and Linux, and on a Mac with
 * a mouse.
 */

import { test, expect } from './fixtures.js';
import { createMeeting } from './helpers.js';

// Only where it applies to every test in the file can Playwright change how it
// launches a browser.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('the keyboard shortcuts stay in 2 columns whether or not their dialog scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await createMeeting(page);
  await page.locator('body').press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();

  const labels = dialog.getByRole('region', { name: 'Queue' }).getByRole('definition');
  const newTopic = labels.filter({ hasText: /^New Topic$/ });
  const reply = labels.filter({ hasText: /^Reply$/ });
  /** Whether Reply is beside New Topic, as in 2 columns, rather than below it. */
  const inTwoColumns = async () => {
    const [first, second] = await Promise.all([newTopic.boundingBox(), reply.boundingBox()]);
    return !!first && !!second && second.y < first.y + first.height && second.x > first.x;
  };
  const scrolls = () => dialog.evaluate((element) => element.scrollHeight > element.clientHeight);

  await expect.poll(inTwoColumns).toBe(true);
  expect(await scrolls()).toBe(false);
  // Its height without the transform that it opens with.
  const fullHeight = await dialog.evaluate((element) => (element as HTMLElement).offsetHeight);

  // Too short for the whole list, which scrolls.
  await page.setViewportSize({ width: 1280, height: 400 });
  await expect.poll(scrolls).toBe(true);
  await expect.poll(inTwoColumns).toBe(true);

  // Tall enough again for the list in 2 columns, with the 6rem of the window
  // that the dialog leaves, but too short for it in 1.
  await page.setViewportSize({ width: 1280, height: fullHeight + 96 + 16 });
  await expect.poll(scrolls).toBe(false);
  await expect.poll(inTwoColumns).toBe(true);
});
