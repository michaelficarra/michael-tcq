/**
 * Buttons that can't be used at the moment, which say why when they are
 * pressed, in a bubble that points at them. What each button says is covered
 * where that button is; these are the ways to press one, and what closes the
 * bubble, which need a browser's focus, top layer, and layout.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  addQueueEntry,
  chairDock,
  chooseChairAction,
  createStartedMeeting,
  goToQueueTab,
  switchUser,
} from './helpers.js';

const bubble = (page: Page) => page.locator('.tcq-reason-hint');

const replyButton = (page: Page) =>
  page.getByRole('group', { name: 'Queue entry types' }).getByRole('button', { name: 'Reply', exact: true });

/** The middle of `control`. Playwright's own `click` and `tap` wait for a control to be usable first. */
async function middleOf(control: Locator): Promise<[number, number]> {
  const box = (await control.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const REASON = 'You can reply once someone has raised a New Topic. For now, add a Topic or ask a Question.';

  test('tapping Reply says what to add instead, until something else is tapped', async ({ page }) => {
    await createStartedMeeting(page);
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    const before = (await replyButton(page).boundingBox())!;
    await page.touchscreen.tap(...(await middleOf(replyButton(page))));
    await expect(bubble(page)).toHaveText(REASON);

    // It is inside the window, just above the button, which hasn't moved.
    const box = (await bubble(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(before.y);
    expect(await replyButton(page).boundingBox()).toEqual(before);

    await page.touchscreen.tap(195, 300);
    await expect(bubble(page)).toHaveCount(0);
  });

  test('leaves the chair dock below it uncovered', async ({ page }) => {
    await createStartedMeeting(page);
    await page.touchscreen.tap(...(await middleOf(replyButton(page))));
    await expect(bubble(page)).toHaveText(REASON);

    const box = (await bubble(page).boundingBox())!;
    const dock = (await chairDock(page).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(dock.y);
  });
});

test('pressing Start Poll without enough options says so over the dialog, and Esc closes only the bubble', async ({
  page,
}) => {
  await createStartedMeeting(page);
  await chooseChairAction(page, 'Create Poll');
  const dialog = page.getByRole('dialog', { name: 'Create poll' });
  const remove = dialog.getByRole('button', { name: 'Remove option' });
  await expect(remove.first()).toBeVisible();
  while ((await remove.count()) > 2) await remove.last().click();
  const label = dialog.getByLabel('Option label').first();
  await label.fill('');

  await page.mouse.click(...(await middleOf(dialog.getByRole('button', { name: 'Start Poll' }))));
  await expect(bubble(page)).toHaveText('Give at least 2 options a label');
  // Nothing covers the bubble, not even the dialog.
  const [x, y] = await middleOf(bubble(page));
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)!.className, [x, y])).toContain(
    'tcq-reason-hint',
  );

  await page.keyboard.press('Escape');
  await expect(bubble(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();

  // Enter would start the poll too, so it is answered as well.
  await label.press('Enter');
  await expect(bubble(page)).toHaveText('Give at least 2 options a label');
  await expect(dialog).toBeVisible();

  await label.fill('Yes');
  await dialog.getByRole('button', { name: 'Start Poll' }).click();
  await expect(dialog).toBeHidden();
});

test('a menu’s items say why by keyboard, and Esc closes the bubble before the menu', async ({ page }) => {
  await createStartedMeeting(page);
  await addQueueEntry(page, 'New Topic', 'T1');
  await addQueueEntry(page, 'New Topic', 'T2');
  const menuButton = page.getByRole('button', { name: 'Actions for: T1' });
  await menuButton.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Actions for: T1' });
  const top = menu.getByRole('menuitem', { name: 'To the top of New Topics' });

  while (!(await top.evaluate((item) => item === document.activeElement))) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(bubble(page)).toHaveText('The entry is already at the top of New Topics');

  await page.keyboard.press('Escape');
  await expect(bubble(page)).toHaveCount(0);
  await expect(top).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(menuButton).toBeFocused();
});

test('a shortcut says why as its button does, and works again once the button can be used', async ({ page }) => {
  await createStartedMeeting(page);
  const body = page.locator('body');
  await body.press('r');
  await expect(bubble(page)).toHaveText(/^You can reply once someone has raised a New Topic\./);
  await expect(page.getByLabel('Topic description')).toHaveCount(0);

  await addQueueEntry(page, 'New Topic', 'T1');
  await expect(bubble(page)).toHaveCount(0);
  await chairDock(page).getByRole('button', { name: 'Next Speaker' }).click();
  await expect(replyButton(page)).toBeEnabled();
  await body.press('r');
  await expect(page.getByLabel('Topic description')).toBeFocused();
  await expect(bubble(page)).toHaveCount(0);
});
