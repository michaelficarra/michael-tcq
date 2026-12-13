import { test, expect, type Locator } from './fixtures.js';
import {
  activePoll,
  createMeeting,
  goToAgendaTab,
  goToLogTab,
  addAgendaItem,
  importSessions,
  startMeeting,
  addQueueEntry,
  chairDock,
  createStartedMeeting,
  startDefaultPoll,
} from './helpers.js';
import { installFullscreenMock, triggerFullscreenExit } from './mocks.js';

/**
 * Presentation mode (`f` shortcut) hides the navigation bar and every
 * `.presentation-hidden` chrome element while leaving meeting content
 * visible, and lays the Queue tab out for a projector: the now card and
 * the head of the queue, with no controls. The implementation enters/exits the browser's fullscreen API,
 * which is unreliable to drive across the three Playwright engines, so we
 * stub the API and synthesise the change event from `mocks.installFullscreenMock`.
 */

test.describe('Presentation Mode', () => {
  test.beforeEach(async ({ page }) => {
    await installFullscreenMock(page);
  });

  test('an empty agenda shows chairs only that it has no items, in place of the ways to begin', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await expect(page.getByRole('region', { name: 'Start the agenda' })).toBeVisible();
    await expect(page.getByText('No agenda items yet.')).not.toBeVisible();

    await page.locator('body').press('f');
    await expect(page.getByRole('region', { name: 'Start the agenda' })).not.toBeVisible();
    await expect(page.getByText('No agenda items yet.')).toBeVisible();
  });

  test('pressing "f" enters presentation mode and hides the nav bar and chrome controls', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item', 'admin');
    await startMeeting(page);

    // Sanity: NavBar is visible (the "Open menu" hamburger lives in it), as
    // is the chair dock.
    await expect(page.getByLabel('Open menu')).toBeVisible();
    await expect(chairDock(page)).toBeVisible();

    await page.locator('body').press('f');

    // In presentation mode the NavBar is not rendered, and nor are the
    // Queue tab's controls: the chair dock, with every chair action (Next
    // Speaker, Next Agenda Item / Conclude meeting, …), and the entry-type
    // buttons.
    await expect(page.getByLabel('Open menu')).not.toBeVisible();
    await expect(chairDock(page)).not.toBeVisible();
    await expect(page.getByRole('button', { name: /^(Next Agenda Item|Conclude meeting)$/ })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'New Topic', exact: true })).not.toBeVisible();
  });

  test('the connection status moves from the hidden nav bar to the corner', async ({ page }) => {
    await createMeeting(page);
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(nav.getByRole('status')).toHaveText('Live');

    await page.locator('body').press('f');

    await expect(nav).not.toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^Live$/ })).toBeVisible();
  });

  test("hides the agenda's chair controls but not the chairs or the items", async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Shown item', 'admin');
    const panel = page.getByRole('tabpanel', { name: 'Agenda' });
    // A row's menu button is transparent until its row is hovered, which
    // still counts as visible here.
    const rowMenu = panel.getByRole('button', { name: 'Actions for Shown item' });
    await expect(rowMenu).toBeVisible();

    await page.locator('body').press('f');

    await expect(page.getByLabel('Open menu')).not.toBeVisible();
    await expect(panel.getByRole('button', { name: 'Add item', exact: true })).not.toBeVisible();
    await expect(panel.getByRole('button', { name: 'Manage chairs' })).not.toBeVisible();
    await expect(rowMenu).not.toBeVisible();
    await expect(panel.getByRole('group', { name: 'Chairs' })).toBeVisible();
    await expect(panel.getByText('Shown item')).toBeVisible();
  });

  test('agenda content, current speaker, and queue items remain visible in presentation mode', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Visible item', 'admin');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A speaker topic');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText('A speaker topic')).toBeVisible();

    await page.locator('body').press('f');

    // Current agenda item still rendered, on the now card, though the agenda
    // beside the queue, where it was, isn't.
    await expect(page.getByRole('complementary', { name: 'Agenda' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Show the agenda' })).not.toBeVisible();
    await expect(page.getByRole('region', { name: 'Agenda Item' })).toContainText('Visible item');
    // Speaker section still rendered.
    await expect(page.getByRole('region', { name: 'Speaking' })).toBeVisible();
    // Queued speaker entry still rendered, under its group's header, but
    // without its actions menu button and drag handle.
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByText('A speaker topic')).toBeVisible();
    await expect(queue.locator('[data-queue-group]')).toHaveText('New Topics · 1');
    await expect(queue.locator('[data-queue-group]')).toBeVisible();
    await expect(queue.getByRole('button', { name: 'Actions for: A speaker topic' })).not.toBeVisible();
  });

  test.describe('on a 4:3 screen, where 5 entries fit below the now card', () => {
    test.use({ viewport: { width: 1024, height: 768 } });

    test('shows the next five entries, and how many more wait', async ({ page }) => {
      await createStartedMeeting(page);
      for (let i = 1; i <= 7; i++) {
        await addQueueEntry(page, 'New Topic', `Topic ${i}`);
      }

      await page.locator('body').press('f');

      const queue = page.getByRole('list', { name: 'Queued speakers' });
      await expect(queue.getByRole('listitem')).toHaveCount(5);
      await expect(queue.getByText('Topic 5')).toBeVisible();
      await expect(queue.getByText('Topic 6')).toHaveCount(0);
      // The header counts the whole group, not just the entries shown.
      await expect(queue.locator('[data-queue-group]')).toHaveText('New Topics · 7');
      await expect(page.getByText('+ 2 more')).toBeVisible();
    });
  });

  test('shows only the entries that fit whole, and counts the rest', async ({ page }) => {
    // On the default 16:9 viewport, fewer than 5 entries fit below the now card.
    await createStartedMeeting(page);
    for (let i = 1; i <= 7; i++) {
      await addQueueEntry(page, 'New Topic', `Topic ${i}`);
    }

    await page.locator('body').press('f');

    const queue = page.getByRole('list', { name: 'Queued speakers' });
    // The number that fit is worked out again as the page fills the window.
    await expect(async () => {
      const { bottom, rowBottoms } = await queue.evaluate((list) => ({
        bottom: list.getBoundingClientRect().bottom,
        // Headings, and the entries that don't fit, are hidden from screen readers.
        rowBottoms: [...list.querySelectorAll('li:not([aria-hidden])')].map(
          (row) => row.getBoundingClientRect().bottom,
        ),
      }));
      expect(rowBottoms.length).toBeGreaterThan(0);
      expect(rowBottoms.length).toBeLessThan(5);
      expect(Math.max(...rowBottoms)).toBeLessThanOrEqual(bottom + 0.5);
      await expect(page.getByText(`+ ${7 - rowBottoms.length} more`)).toBeVisible({ timeout: 100 });
    }).toPass({ timeout: 5_000 });
  });

  test('draws a running poll as large as the rest of the tab', async ({ page }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
    const poll = activePoll(page);
    const bar = page.getByRole('region', { name: 'Poll', exact: true });
    const textSize = () =>
      poll.getByText('Strongly support').evaluate((label) => parseFloat(getComputedStyle(label).fontSize));
    const usualTextSize = await textSize();
    await poll.getByRole('button', { name: 'Hide' }).click();
    const usualBarHeight = (await bar.boundingBox())!.height;
    await bar.getByRole('button', { name: 'Vote' }).click();

    // The card beside the page's content becomes a dialog over the stage.
    await page.locator('body').press('f');
    await expect(page.getByLabel('Open menu')).not.toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
    expect(await textSize()).toBeGreaterThan(usualTextSize);

    // Its bar is drawn larger too.
    await poll.getByRole('button', { name: 'Hide' }).click();
    await expect(poll).toBeHidden();
    await expect.poll(async () => (await bar.boundingBox())!.height).toBeGreaterThan(usualBarHeight);
    await bar.getByRole('button', { name: 'Vote' }).click();
    await expect(poll).toBeVisible();
  });

  test('the connection status sits below the content rather than on it', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A speaker topic');

    await page.locator('body').press('f');

    const status = page.getByRole('status').filter({ hasText: /^Live$/ });
    const below = async (content: Locator) => {
      const [statusBox, contentBox] = await Promise.all([status.boundingBox(), content.boundingBox()]);
      expect(statusBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height);
    };
    await expect(status).toBeVisible();
    await below(page.getByRole('list', { name: 'Queued speakers' }));

    // Elsewhere it sits in a strip of its own below the tab.
    await page.locator('body').press('1');
    await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
    await expect(status).toBeVisible();
    await below(page.locator('main'));
  });

  test('timers remain visible in presentation mode', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    // No estimate — keeps the rendered times to the count-up alone (no
    // "expected to end by HH:MM" suffix that would also match a timer regex).
    await addAgendaItem(page, 'Timed item', 'admin');
    await startMeeting(page);

    await page.locator('body').press('f');

    // Timer is a count-up in M:SS format — visible regardless of presentation mode.
    await expect(page.getByRole('region', { name: 'Agenda Item' }).getByText(/^\d+:\d{2}$/)).toBeVisible();
  });

  test('the Log leaves out its Export button and contents list in presentation mode', async ({ page }) => {
    await createStartedMeeting(page);

    // Generate a log entry so the Export button would normally show.
    await addQueueEntry(page, 'New Topic', 'Something');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await page.getByRole('button', { name: 'Next Speaker' }).click();

    await page.setViewportSize({ width: 1280, height: 720 });
    await goToLogTab(page);
    const contents = page.getByRole('navigation', { name: 'Contents' });
    await expect(page.getByRole('button', { name: 'Export' })).toBeVisible();
    await expect(contents).toBeVisible();

    await page.locator('body').press('f');
    await expect(page.getByRole('button', { name: 'Export' })).not.toBeVisible();
    await expect(contents).toHaveCount(0);
    await expect(page.getByRole('tabpanel', { name: 'Log' }).getByText('Something')).toBeVisible();
  });

  test('the Agenda leaves out its list of sessions in presentation mode', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await createMeeting(page);
    await importSessions(page, 2);
    await goToAgendaTab(page);
    const contents = page.getByRole('navigation', { name: 'Contents' });
    await expect(contents).toBeVisible();

    await page.locator('body').press('f');
    await expect(contents).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Agenda items' }).getByText('Session 2')).toBeVisible();
  });

  test('pressing "f" again exits presentation mode', async ({ page }) => {
    await createStartedMeeting(page);

    await page.locator('body').press('f');
    await expect(page.getByLabel('Open menu')).not.toBeVisible();

    await page.locator('body').press('f');
    await expect(page.getByLabel('Open menu')).toBeVisible();
  });

  test('exiting fullscreen via the browser (mocked Esc) returns to normal mode', async ({ page }) => {
    await createStartedMeeting(page);

    await page.locator('body').press('f');
    await expect(page.getByLabel('Open menu')).not.toBeVisible();

    // Simulate the browser firing fullscreenchange after the user pressed Esc.
    await triggerFullscreenExit(page);
    await expect(page.getByLabel('Open menu')).toBeVisible();
  });
});
