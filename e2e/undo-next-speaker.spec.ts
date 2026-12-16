import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  addAgendaItem,
  addChair,
  addQueueEntry,
  advanceAgenda,
  chairDock,
  createMeeting,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  openSecondContext,
  queueSection,
  startMeeting,
} from './helpers.js';
import { stopClock } from './mocks.js';

/*
 * Undoing Next Speaker, from the toast that follows it or with `U`. What an
 * undo restores is compared field by field in the server's tests
 * (`packages/server/src/socket.test.ts`); these check that the people in the
 * meeting see it.
 */

const speaking = (page: Page) => queueSection(page, 'Speaking');
/** In place of `speaking`, for the author of an EOM entry that has been called. */
const ownMessage = (page: Page) => queueSection(page, 'Your message');
const entries = (page: Page) => page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
/** The toast that follows an advance, which is a polite status, unlike a failure's alert. */
const undoToast = (page: Page) => page.getByRole('status').filter({ hasText: /^The queue advanced to/ });
const press = (page: Page, key: string) => page.locator('body').press(key);

/** Click Next speaker, and wait for the entry with `topic` to take the floor. */
async function callNext(page: Page, topic: string) {
  const button = chairDock(page).getByRole('button', { name: 'Next speaker' });
  // It's disabled for a moment after each use, and after others' changes.
  await expect(button).toBeEnabled({ timeout: 5_000 });
  await button.click();
  await expect(speaking(page).or(ownMessage(page))).toContainText(topic);
}

/** Set up a meeting in which "Current topic" has the floor. Returns the meeting's ID. */
async function setUpDiscussion(page: Page): Promise<string> {
  const meetingId = await createMeeting(page);
  await goToAgendaTab(page);
  await addAgendaItem(page, 'Item 1');
  await addAgendaItem(page, 'Item 2');
  await startMeeting(page);
  await addQueueEntry(page, 'New Topic', 'Current topic');
  await callNext(page, 'Current topic');
  return meetingId;
}

test.describe('Undoing Next Speaker', () => {
  // The server's tests undo a call of every type of entry.
  test('returns the entry called to the front of its group, and the last speaker to the floor', async ({ page }) => {
    await setUpDiscussion(page);
    await addQueueEntry(page, 'New Topic', 'Called by mistake');
    await addQueueEntry(page, 'New Topic', 'Further back');
    await callNext(page, 'Called by mistake');
    await expect(entries(page)).toHaveCount(1);

    await expect(undoToast(page)).toContainText('The queue advanced to Admin.');
    await undoToast(page).getByRole('button', { name: 'Undo' }).click();

    await expect(speaking(page)).toContainText('Current topic');
    await expect(entries(page)).toContainText(['New Topic: Called by mistake', 'New Topic: Further back']);
    await expect(page.locator('[data-queue-group]').first()).toHaveText('New Topics · 2');
    await expect(undoToast(page)).toHaveCount(0);
  });

  test('works with U after the toast has been closed, but only once', async ({ page }) => {
    await setUpDiscussion(page);
    await addQueueEntry(page, 'New Topic', 'Called by mistake');
    await callNext(page, 'Called by mistake');
    await undoToast(page).getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(undoToast(page)).toHaveCount(0);

    // From another tab too, as Next speaker's own shortcut works.
    await goToAgendaTab(page);
    await press(page, 'u');
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    await goToQueueTab(page);
    await expect(speaking(page)).toContainText('Current topic');

    // Presses in quick succession count as one, so try until one is heard.
    await expect(async () => {
      await press(page, 'u');
      await expect(page.getByRole('alert')).toHaveText(/There’s nothing to undo/, { timeout: 500 });
    }).toPass();
    await expect(speaking(page)).toContainText('Current topic');
  });

  test('says why it can do nothing once the agenda has advanced', async ({ page }) => {
    await setUpDiscussion(page);
    await advanceAgenda(page);
    await expect(queueSection(page, 'Agenda item')).toContainText('Item 2');
    await expect(undoToast(page)).toHaveCount(0);

    await press(page, 'u');
    await expect(page.getByRole('alert')).toContainText('There’s nothing to undo.');
  });

  test('names whose turn ended when there was nobody to call', async ({ page }) => {
    await setUpDiscussion(page);
    const button = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(button).toBeEnabled({ timeout: 5_000 });
    await button.click();
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();

    const toast = page.getByRole('status').filter({ hasText: 'Admin’s turn ended.' });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(speaking(page)).toContainText('Current topic');
  });

  test("Undo shows its shortcut's key, except in the phone layout", async ({ page }) => {
    await setUpDiscussion(page);
    const undo = undoToast(page).getByRole('button', { name: 'Undo' });
    await expect(undo.getByText('U', { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(undo).toBeVisible();
    await expect(undo.getByText('U', { exact: true })).toBeHidden();
  });

  test('keyboard focus stays on Next speaker, and goes back to it from the toast', async ({ page }) => {
    await setUpDiscussion(page);
    await addQueueEntry(page, 'New Topic', 'Called by mistake');
    const button = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(button).toBeEnabled({ timeout: 5_000 });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(speaking(page)).toContainText('Called by mistake');
    await expect(button).toBeFocused();

    await undoToast(page).getByRole('button', { name: 'Undo' }).focus();
    await page.keyboard.press('Enter');
    await expect(speaking(page)).toContainText('Current topic');
    await expect(button).toBeFocused();

    // Once the queue is empty, it has nothing left to do, but keeps the focus.
    await expect(button).toBeEnabled({ timeout: 5_000 });
    await page.keyboard.press('Enter');
    await expect(speaking(page)).toContainText('Called by mistake');
    await expect(button).toBeEnabled({ timeout: 5_000 });
    await page.keyboard.press('Enter');
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();
    await expect(button).toBeDisabled();
    await expect(button).toBeFocused();
  });

  test('the toast waits while the pointer is on it, and otherwise goes by itself', async ({ page }) => {
    // Before the toast appears, so that its timer is one that the test controls.
    await page.clock.install();
    await setUpDiscussion(page);
    const toast = undoToast(page);
    await toast.hover();
    await stopClock(page);
    // Longer than the toast lasts when left alone.
    await page.clock.runFor(60_000);
    await expect(toast).toBeVisible();
    await page.mouse.move(0, 0);
    // Retried, as the page may not have noticed the pointer leaving yet.
    await expect(async () => {
      await page.clock.runFor(9_000);
      await expect(toast).toHaveCount(0, { timeout: 500 });
    }).toPass({ timeout: 5_000 });
  });

  test('only the window that advanced offers to undo, though every chair can', async ({ browser, page }) => {
    const meetingId = await setUpDiscussion(page);
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    await goToQueueTab(page);
    // The same chair's other window, as on a projector, and another chair's.
    const own = await openSecondContext(browser, meetingId);
    const other = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await addQueueEntry(page, 'New Topic', 'Called by mistake');
      await callNext(page, 'Called by mistake');
      await expect(undoToast(page)).toBeVisible();
      for (const window of [own.page, other.page]) {
        await goToQueueTab(window);
        await expect(speaking(window)).toContainText('Called by mistake');
        await expect(undoToast(window)).toHaveCount(0);
      }

      await press(other.page, 'u');
      for (const window of [page, own.page, other.page]) {
        await expect(speaking(window)).toContainText('Current topic');
        await expect(entries(window)).toContainText(['New Topic: Called by mistake']);
        await expect(undoToast(window)).toHaveCount(0);
      }
    } finally {
      await own.context.close();
      await other.context.close();
    }
  });

  test('returns an EOM entry with its +1s, which can still be withdrawn', async ({ browser, page }) => {
    const meetingId = await setUpDiscussion(page);
    await addQueueEntry(page, 'New Topic', 'Support <EOM>');
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const plusOne = second.page.getByRole('button', { name: '+1 entry: Support' });
      await plusOne.click();
      const supporters = (within: Locator) => within.getByRole('group', { name: '+1s' }).getByRole('img');
      await expect(supporters(entries(page))).toHaveCount(1);

      await callNext(page, 'Support');
      await expect(supporters(ownMessage(page))).toHaveCount(1);
      await undoToast(page).getByRole('button', { name: 'Undo' }).click();

      await expect(entries(page).getByText('EOM', { exact: true })).toBeVisible();
      await expect(supporters(entries(page))).toHaveAttribute('title', /\(@bob · github\)$/);
      await expect(plusOne).toHaveAttribute('aria-pressed', 'true');
      await plusOne.click();
      await expect(supporters(entries(page))).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('the Log shows what happened, undo included, on every page showing it', async ({ browser, page }) => {
    const meetingId = await setUpDiscussion(page);
    const second = await openSecondContext(browser, meetingId);
    try {
      await goToLogTab(second.page);
      const item = second.page.getByRole('tabpanel', { name: 'Log' }).getByRole('region', { name: /Item 1/ });
      const turns = item.getByRole('listitem').filter({ hasText: /topic|mistake|undone/ });
      await expect(turns).toContainText(['Current topic']);

      await addQueueEntry(page, 'New Topic', 'Called by mistake');
      await callNext(page, 'Called by mistake');
      await expect(turns).toContainText(['Current topic', 'Called by mistake']);

      await undoToast(page).getByRole('button', { name: 'Undo' }).click();
      const undone = ['Current topic', 'Called by mistake', /Next speaker undone by\s*Admin/, 'Current topic'];
      await expect(turns).toContainText(undone);

      // Called again, on purpose this time.
      await callNext(page, 'Called by mistake');
      await expect(turns).toContainText([...undone, 'Called by mistake']);
    } finally {
      await second.context.close();
    }
  });
});
