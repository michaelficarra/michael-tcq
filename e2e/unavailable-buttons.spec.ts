/**
 * Buttons that can't be used at the moment, which say why when they are
 * pressed, in a bubble that points at them. What each button says is covered
 * where that button is; these are the ways to press one, and what closes the
 * bubble, which need a browser's focus, top layer, and layout. Nor does
 * anything come of pressing one later, once a lost connection is back.
 */

import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  addAgendaItem,
  addQueueEntry,
  agendaRows,
  chairDock,
  chooseChairAction,
  createMeeting,
  createStartedMeeting,
  dragAndDrop,
  goToQueueTab,
  interceptSocket,
  queueSection,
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

  // The reason for another takes its place, and pressing that one again keeps it.
  for (let i = 0; i < 2; i++) {
    await body.press('s');
    await expect(bubble(page)).toHaveText('The queue is empty');
  }
  await body.press('Escape');

  await addQueueEntry(page, 'New Topic', 'T1');
  await expect(bubble(page)).toHaveCount(0);
  await chairDock(page).getByRole('button', { name: 'Next Speaker' }).click();
  await expect(replyButton(page)).toBeEnabled();
  await body.press('r');
  await expect(page.getByLabel('Topic description')).toBeFocused();
  await expect(bubble(page)).toHaveCount(0);
});

test('Next Speaker says to try again just after the queue has changed, until it is', async ({ page }) => {
  await createStartedMeeting(page);
  for (const topic of ['T1', 'T2', 'T3']) await addQueueEntry(page, 'New Topic', topic);
  const speaking = queueSection(page, 'Speaking');
  const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next Speaker' });
  await nextSpeaker.click();
  await expect(speaking).toContainText('T1');

  // T2 has come to the front, which the chair may not have seen yet.
  await page.mouse.click(...(await middleOf(nextSpeaker)));
  await expect(bubble(page)).toHaveText('The queue just changed. Try again in a moment.');
  await expect(speaking).toContainText('T1');

  // The chair keeps pressing until it works. Then nothing is left to suggest
  // pressing it once more, which would skip T2.
  await expect(async () => {
    await page.mouse.click(...(await middleOf(nextSpeaker)));
    await expect(speaking).toContainText('T2', { timeout: 300 });
  }).toPass({ intervals: [0] });
  expect(await bubble(page).count()).toBe(0);
});

test.describe('without a connection', () => {
  const REASON = 'You’re disconnected. You can add this once the connection is back.';
  const status = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');

  test('pressing a button says why, and nothing comes of it once the connection is back', async ({ page }) => {
    const socket = await interceptSocket(page);
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'T1');
    const entries = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    await expect(entries).toHaveCount(1);
    const newTopic = page.getByRole('button', { name: 'New Topic', exact: true });

    await socket.cut();
    await expect(status(page)).toHaveText('Disconnected');
    for (let i = 0; i < 3; i++) await page.mouse.click(...(await middleOf(newTopic)));
    await expect(bubble(page)).toHaveText(REASON);
    await page.keyboard.press('Escape');
    await expect(bubble(page)).toHaveCount(0);
    await page.locator('body').press('n');
    await expect(bubble(page)).toHaveText(REASON);
    await page.mouse.click(...(await middleOf(chairDock(page).getByRole('button', { name: 'Next Speaker' }))));
    await expect(bubble(page)).toHaveText('You’re disconnected. You can do this once the connection is back.');

    await socket.reconnect();
    await expect(status(page)).toHaveText(/^Live/);
    await expect(bubble(page)).toHaveCount(0);

    // A press made now arrives after anything that had been waiting to be
    // sent, so once its entry is here, so would the others' be.
    await newTopic.click();
    await page.getByLabel('Topic description').fill('T2');
    await page.getByLabel('Topic description').press('Enter');
    await expect(entries).toHaveCount(2);
    await expect(entries.first()).toContainText('T1');
    await expect(entries.last()).toContainText('T2');
  });

  test('an entry that is being dragged as the connection goes returns to its place', async ({ page }) => {
    const socket = await interceptSocket(page);
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');
    const list = page.getByRole('list', { name: 'Queued speakers' });
    const entries = list.getByRole('listitem');

    await dragAndDrop(page, list.getByLabel('Drag to reorder: T1'), entries.last(), async () => {
      await socket.cut();
      await expect(status(page)).toHaveText('Disconnected');
    });
    await expect(page.getByRole('alert')).toContainText('You’re disconnected.');
    await expect(entries).toContainText(['T1', 'T2']);

    await socket.reconnect();
    await expect(status(page)).toHaveText(/^Live/);
    await expect(entries).toContainText(['T1', 'T2']);
  });

  test('an agenda item that is being dragged as the connection goes returns to its place', async ({ page }) => {
    const socket = await interceptSocket(page);
    await createMeeting(page);
    await addAgendaItem(page, 'First');
    await addAgendaItem(page, 'Second');
    const items = agendaRows(page);

    await dragAndDrop(page, page.getByLabel('Drag to reorder item 1'), items.last(), async () => {
      await socket.cut();
      await expect(status(page)).toHaveText('Disconnected');
    });
    await expect(page.getByRole('alert')).toContainText('You’re disconnected.');
    await expect(items).toContainText(['First', 'Second']);

    await socket.reconnect();
    await expect(status(page)).toHaveText(/^Live/);
    await expect(items).toContainText(['First', 'Second']);
  });
});
