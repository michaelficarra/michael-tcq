import { test, expect } from '@playwright/test';
import { expectReadable, expectVisible } from './contrast.js';
import {
  addAgendaItem,
  addQueueEntry,
  addSession,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseMenuAction,
  createMeeting,
  dragAndDrop,
  goToAgendaTab,
  goToQueueTab,
  startMeeting,
  waitForHomePage,
} from './helpers.js';

/*
 * The WCAG 2 AA contrast ratios of controls whose colours are easily got
 * wrong: muted, tinted, faded, or drawn differently while hovered, focused, or
 * dragged. Measured from what the browser renders, rather than checked as
 * class names, so that a control can be restyled freely as long as it can
 * still be seen.
 */
for (const theme of ['light', 'dark'] as const) {
  test.describe(`Contrast in the ${theme} theme`, () => {
    test.beforeEach(async ({ context }) => {
      await context.addInitScript((theme) => localStorage.setItem('tcq-theme-preference', theme), theme);
    });

    test('form fields and username chips', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await page.getByRole('button', { name: 'Add item', exact: true }).click();
      await expectVisible(page.getByLabel('Agenda Item Name'), 'border');

      const presenters = page.getByLabel('Presenters');
      await presenters.fill('admin');
      await presenters.press('Enter');
      const remove = page.getByRole('button', { name: 'Remove admin' });
      const chip = page.locator('span').filter({ has: remove });
      await expectReadable(chip.getByText('admin', { exact: true }));
      await expectVisible(remove, 'text');
      await expectVisible(remove, 'focus ring');
      await expectVisible(page.locator('div').filter({ has: remove }).last(), 'border');
    });

    test('agenda rows, including those being edited or dragged', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await startMeeting(page);
      await advanceAgenda(page);
      await goToAgendaTab(page);
      const row = (name: string) => agendaRows(page).filter({ hasText: name });

      // Bravo is the current item, and the viewer presents it.
      await expectVisible(row('Bravo').getByLabel(/^Drag to reorder/), 'text');
      await expectVisible(row('Bravo'), 'left border');

      // Alpha is over, so it's dimmed, but not its link to the Log, nor while it's edited or dragged.
      await expectReadable(row('Alpha').getByRole('link', { name: 'Log of Alpha' }));
      await chooseMenuAction(page, 'Actions for Alpha', 'Edit');
      const name = page.getByLabel('Agenda item name', { exact: true });
      await expectReadable(name);
      await expectVisible(name, 'border');
      await expectReadable(page.getByRole('button', { name: 'Cancel', exact: true }));
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await dragAndDrop(page, row('Alpha').getByLabel(/^Drag to reorder/), row('Bravo'), async () => {
        await expectReadable(row('Alpha').getByText('Alpha'));
      });
      await dragAndDrop(page, row('Block'), row('Bravo'), async () => {
        await expectReadable(row('Block').getByText('Block'));
        await expectReadable(row('Block').getByText(/remaining/));
      });
    });

    test('queue entries and the buttons around them', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 1');
      await startMeeting(page);
      await addQueueEntry(page, 'New Topic', 'First point');
      await addQueueEntry(page, 'New Topic', 'Second point');

      const entry = page.getByRole('list', { name: 'Queued speakers' }).locator('li', { hasText: 'Second point' });
      await expectVisible(entry.getByLabel(/^Drag to reorder/), 'text');
      await expectVisible(entry.locator(':scope > div'), 'left border');

      // Each button's shortcut key is drawn inside it.
      const types = page.getByRole('group', { name: 'Queue entry types' });
      for (const button of [
        chairDock(page).getByRole('button', { name: /^Next Speaker/ }),
        types.getByRole('button', { name: 'New Topic', exact: true }),
        types.getByRole('button', { name: 'Point of Order', exact: true }),
      ]) {
        await expectReadable(button.locator('kbd'));
        await button.hover();
        await expectReadable(button.locator('kbd'));
      }
    });

    test('the toast that offers to undo Next Speaker', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 1');
      await startMeeting(page);
      await addQueueEntry(page, 'New Topic', 'First point');
      await chairDock(page)
        .getByRole('button', { name: /^Next Speaker/ })
        .click();

      const toast = page.getByRole('status').filter({ hasText: /^Queue advanced to/ });
      const undo = toast.getByRole('button', { name: 'Undo' });
      // Pointing at the toast also keeps it open while it's measured.
      await toast.hover();
      await expectReadable(toast.getByText(/^Queue advanced to/));
      await expectReadable(undo);
      await expectReadable(undo.locator('kbd'));
      await expectVisible(undo, 'border');
      await expectVisible(undo, 'focus ring');
      await expectVisible(toast.getByRole('button', { name: 'Dismiss notification' }), 'text');
      await expectVisible(toast.locator('.tcq-toast-time'), 'background');
      await undo.hover();
      await expectReadable(undo);
      await expectReadable(undo.locator('kbd'));
    });

    test('the agenda beside the queue', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha', undefined, 40);
      await addAgendaItem(page, 'Bravo', undefined, 30);
      await addAgendaItem(page, 'Charlie', undefined, 50);
      await startMeeting(page);
      await advanceAgenda(page);
      const panel = page.getByRole('complementary', { name: 'Agenda' });
      const current = panel.getByRole('region', { name: 'Agenda Item' });
      await expect(current).toContainText('Bravo');

      // Finished, current, and beyond the session's capacity.
      await expectReadable(panel.getByText('Alpha'));
      await expectReadable(current.getByText('of 30m'));
      await expectReadable(current.getByText(/^expected to end by/));
      await expectReadable(panel.getByLabel(/^Estimate: 50m/));
      await expectReadable(panel.getByText(/over$/));
      await expectReadable(panel.getByRole('link', { name: 'Full agenda' }));
      await expectVisible(panel.getByRole('button', { name: 'Hide the agenda' }), 'border');
      await expectVisible(panel.getByRole('button', { name: 'Hide the agenda' }), 'focus ring');

      await panel.getByRole('button', { name: 'Hide the agenda' }).click();
      // The line is tinted while the pointer is over it.
      await page.getByRole('region', { name: 'Agenda Item' }).hover();
      await expectReadable(page.getByRole('region', { name: 'Agenda Item' }).getByText(/^expected to end by/));
    });

    test('the poll setup form', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 1');
      await startMeeting(page);
      await page.getByRole('button', { name: 'Create Poll' }).click();

      await expectVisible(page.getByLabel('Poll topic'), 'border');
      const addOption = page.getByRole('button', { name: '+ Add Option' });
      await expectReadable(addOption);
      await addOption.hover();
      await expectReadable(addOption);

      await page.getByRole('button', { name: 'Choose emoji' }).first().click();
      await expectReadable(page.locator('emoji-picker').getByRole('combobox'), 'placeholder');
    });

    test('the keyboard shortcuts list while shortcuts are off', async ({ page }) => {
      await waitForHomePage(page);
      await page.locator('body').press('?');
      const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
      await dialog.getByRole('switch').click();
      await expect(dialog.getByRole('switch')).not.toBeChecked();

      await expectReadable(dialog.getByRole('definition').first());
      await expectReadable(dialog.getByRole('term').first().locator('kbd'));
    });

    test('the home page', async ({ page, context }) => {
      // The meeting stays live while another tab has it open.
      await createMeeting(page, { title: 'Live plenary' });
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 1');
      await startMeeting(page);
      const home = await context.newPage();
      await waitForHomePage(home);
      await expectVisible(home.getByRole('tablist').locator('span[aria-hidden="true"]'), 'background');

      const live = home.getByRole('listitem').filter({ hasText: 'Live plenary' }).first();
      await live.hover();
      await expectReadable(live.getByText('Now:'));
      await expectReadable(live.getByText('Rejoin'));

      await home.getByRole('textbox', { name: 'Meeting link or ID' }).fill('no-such-meeting');
      await home.getByRole('button', { name: 'Join', exact: true }).click();
      await expectVisible(home.getByRole('alert').getByRole('button'), 'text');
    });

    test('the Preferences dialog', async ({ page }) => {
      await createMeeting(page);
      await goToQueueTab(page);
      await page.locator('body').press(',');
      const preferences = page.getByRole('dialog', { name: 'Preferences' });

      await expectVisible(preferences.getByRole('combobox').first(), 'border');
      await expectVisible(preferences.getByLabel(/^Drag to reorder/).first(), 'text');
      await expectVisible(preferences.getByRole('button', { name: 'Delete saved topic' }).first(), 'text');
    });

    test('the admin page', async ({ page }) => {
      const id = await createMeeting(page);
      await waitForHomePage(page);
      await page.getByRole('tab', { name: 'Admin' }).click();

      const meeting = page.getByRole('row').filter({ has: page.getByRole('link', { name: id }) });
      await meeting.getByRole('button', { name: 'Delete' }).hover();
      await expectReadable(meeting.getByRole('button', { name: 'Delete' }));

      // Every other row of the diagnostics is striped.
      await expectReadable(page.getByRole('term').nth(0));
      await expectReadable(page.getByRole('term').nth(1));
    });
  });
}
