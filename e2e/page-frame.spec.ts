/**
 * The frame that every page sits in: the bar along the top, and how far from it
 * and from the sides of the window the page starts. They are the same on every
 * page, so that nothing moves as somebody goes from 1 to another.
 */

import { test, expect, type Page } from './fixtures.js';
import { createMeeting, waitForHomePage } from './helpers.js';

/**
 * The address of every page: each tab of the home page, which for the admin
 * that tests start as includes Admin, each tab of a meeting, and a link to no
 * meeting. The tabs are those in the bar, so that a new one is measured too.
 */
async function everyPage(page: Page): Promise<string[]> {
  const tabs = () =>
    page.getByRole('tablist').evaluate((list) => Array.from(list.querySelectorAll('a'), (tab) => tab.href));
  await waitForHomePage(page);
  const homeTabs = await tabs();
  await createMeeting(page);
  return [...homeTabs, ...(await tabs()), '/meeting/no-such-meeting'];
}

/**
 * The height of the bar, and how far the first thing that can be seen on the
 * page is from the side of the window and from the bar, in CSS pixels. A line of
 * text is taller than its letters, which so start a little lower than the page
 * does. The distance from the bar is therefore rounded down, to a multiple of 8.
 */
function frameOf(page: Page) {
  return page.getByRole('main').evaluate((main) => {
    const bar = document.querySelector('nav[aria-label="Main navigation"]')!;
    const boxes: DOMRect[] = [];
    for (const element of main.querySelectorAll('*')) {
      if (!element.checkVisibility() || element.closest('.sr-only')) continue;
      const { borderTopStyle, borderTopWidth } = getComputedStyle(element);
      if (borderTopStyle !== 'none' && borderTopWidth !== '0px') boxes.push(element.getBoundingClientRect());
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) continue;
        const text = document.createRange();
        text.selectNodeContents(node);
        boxes.push(text.getBoundingClientRect());
      }
    }
    const top = Math.min(...boxes.map((box) => box.top)) - main.getBoundingClientRect().top;
    return {
      bar: bar.getBoundingClientRect().height,
      side: Math.round(Math.min(...boxes.map((box) => box.left))),
      top: Math.floor(top / 8) * 8,
    };
  });
}

test.describe('Every page', () => {
  for (const { where, width, frame } of [
    { where: 'on a phone', width: 390, frame: { bar: 48, side: 16, top: 16 } },
    // No wider than any page's content, which a wider window has in the middle.
    { where: 'at a computer', width: 700, frame: { bar: 56, side: 24, top: 24 } },
  ]) {
    test(`has the same bar, and starts as far from it and from the sides, ${where}`, async ({ page }) => {
      const addresses = await everyPage(page);
      await page.setViewportSize({ width, height: 800 });
      for (const address of addresses) {
        await page.goto(address);
        await expect.poll(() => frameOf(page), address).toEqual(frame);
      }

      // The sign-in page has the same bar too, without any tabs or menu in it,
      // and the rest of it is in the middle of the window.
      await page.goto('/auth/logout');
      await page.waitForURL('/');
      expect((await page.getByRole('banner').boundingBox())!.height).toBe(frame.bar);
    });
  }
});
