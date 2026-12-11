import { test, expect, type Page } from '@playwright/test';
import {
  createMeeting,
  goToAgendaTab,
  addAgendaItem,
  addChair,
  addQueueEntry,
  addSession,
  agendaRows,
  chooseMenuAction,
  openManageChairs,
  switchUser,
  startMeeting,
  goToQueueTab,
  goToLogTab,
  advanceAgenda,
  dragAndDrop,
  readDownloadedFile,
} from './helpers.js';
import { getClipboard, installClipboardMock } from './mocks.js';

test.describe('Agenda tab', () => {
  test.describe('Chair Management', () => {
    test('shows the chairs as avatars, including the current user', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Scoped to the Agenda tabpanel because other panels (e.g. Help) also
      // contain the word "Chairs" in prose.
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByRole('heading', { name: 'Chairs' })).toBeVisible();
      // The meeting creator (Admin) is shown as a chair, named by their avatar.
      const chairs = agendaPanel.getByRole('group', { name: 'Chairs' });
      await expect(chairs.getByRole('img', { name: 'Admin' })).toBeVisible();
    });

    test('adding a chair in the Manage dialog lists them and adds their avatar', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      const dialog = await openManageChairs(page);
      const input = dialog.getByLabel('New chair username');
      await input.fill('newchair');
      await input.press('Enter');

      await expect(dialog.getByRole('button', { name: 'Remove chair newchair' })).toBeVisible();
      // The input clears, ready for another chair.
      await expect(input).toHaveValue('');
      await dialog.getByRole('button', { name: 'Done' }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page.getByRole('group', { name: 'Chairs' }).getByRole('img')).toHaveCount(2);
    });

    test('removing a chair asks for confirmation on their row', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addChair(page, 'removeme');

      const dialog = await openManageChairs(page);
      await dialog.getByRole('button', { name: 'Remove chair removeme' }).click();
      await expect(dialog.getByText(/^Remove .+ as a chair\?$/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Remove', exact: true }).click();

      await expect(dialog.getByRole('button', { name: 'Remove chair removeme' })).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Chairs' }).getByRole('img')).toHaveCount(1);
    });

    test('regular chairs cannot remove themselves', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // The admin user is a chair — admin IS an admin so they CAN remove themselves.
      // We need to add another chair, switch to that user, and verify they cannot
      // remove themselves.
      await addChair(page, 'regularchair');
      await switchUser(page, 'regularchair');
      await goToAgendaTab(page);

      const dialog = await openManageChairs(page);
      // The regular chair has no Remove button on their own row…
      await expect(dialog.getByRole('button', { name: 'Remove chair regularchair' })).toHaveCount(0);
      // …but still has one for other chairs.
      await expect(dialog.getByRole('button', { name: 'Remove chair admin' })).toBeVisible();
    });
  });

  test.describe('Agenda Management (Chair Only)', () => {
    test('add form has fields for name, presenters (starts empty), and estimate', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Click to reveal the form
      await page.getByRole('button', { name: 'Add item', exact: true }).click();

      // Verify form fields are visible
      await expect(page.getByLabel('Agenda Item Name')).toBeVisible();
      const presentersInput = page.getByLabel('Presenters');
      await expect(presentersInput).toBeVisible();
      // Presenters field starts empty — the chair adds presenters explicitly.
      await expect(presentersInput).toHaveValue('');
      await expect(page.getByLabel('Estimate')).toBeVisible();

      // Submit and cancel buttons
      await expect(page.getByRole('button', { name: 'Create' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    });

    test('adding an item shows it in the numbered list', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'First agenda item');

      // Scope to the Agenda tabpanel since Help prose mentions "first agenda item".
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('First agenda item')).toBeVisible();
      // Should show the item number
      await expect(agendaPanel.getByText('1')).toBeVisible();
    });

    test('items show number, name, presenter with avatar, and estimate if set', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Timed item', undefined, 15);

      await expect(page.getByText('Timed item')).toBeVisible();
      await expect(page.getByText('15m', { exact: true })).toBeVisible();
      // Presenter avatar (an img element) should be present
      await expect(agendaRows(page).first().locator('img')).toBeVisible();
    });

    test('adding an item with multiple comma-separated presenters renders a badge each', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Joint item', ['admin', 'otheruser']);

      // Two avatar images should be present on the item row.
      const avatars = agendaRows(page).first().locator('img');
      await expect(avatars).toHaveCount(2);
    });

    test("choosing Edit from an item's menu opens inline edit form", async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Editable item');

      await chooseMenuAction(page, 'Actions for Editable item', 'Edit');

      // Inline edit fields should appear
      await expect(page.getByLabel('Agenda item name')).toBeVisible();
      await expect(page.getByLabel('Presenters')).toBeVisible();
      await expect(page.getByLabel('Estimate in minutes')).toBeVisible();

      // The name field should be pre-populated
      await expect(page.getByLabel('Agenda item name')).toHaveValue('Editable item');

      // Save and cancel buttons
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel' })).toBeVisible();
    });

    test('editing an item updates its content', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Original name');

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await chooseMenuAction(page, 'Actions for Original name', 'Edit');
      await page.getByLabel('Agenda item name').fill('Updated name');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      // The updated name should appear
      await expect(agendaPanel.getByText('Updated name')).toBeVisible();
      await expect(agendaPanel.getByText('Original name')).not.toBeVisible();
    });

    test("choosing Delete from an item's menu removes the item", async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Delete me');

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('Delete me')).toBeVisible();

      await chooseMenuAction(page, 'Actions for Delete me', 'Delete');

      // The item should be removed
      await expect(agendaPanel.getByText('Delete me')).not.toBeVisible();
    });

    test('an empty agenda offers both imports directly, and the menu offers them once it has an item', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      const startOptions = page.getByRole('region', { name: 'Start the agenda' });
      await expect(startOptions.getByRole('button', { name: 'Import from URL' })).toBeVisible();
      await expect(startOptions.getByRole('button', { name: 'Choose file' })).toBeVisible();
      await expect(page.getByText('No agenda items yet.')).not.toBeVisible();
      await expect(page.getByRole('button', { name: 'More ways to add' })).toHaveCount(0);

      await addAgendaItem(page, 'First item');
      await expect(startOptions).toHaveCount(0);
      await page.getByRole('button', { name: 'More ways to add' }).click();
      const menu = page.getByRole('menu', { name: 'More ways to add' });
      await expect(menu.getByRole('menuitem', { name: 'Import from URL…' })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: 'Import from file…' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu).not.toBeVisible();
    });
  });

  test.describe('Adding in place and moving', () => {
    test("a row's menu works from the keyboard, and adds an item below the row", async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');

      const menuButton = page.getByRole('button', { name: 'Actions for Alpha' });
      const menu = page.getByRole('menu', { name: 'Actions for Alpha' });
      await menuButton.focus();
      await page.keyboard.press('Enter');
      await expect(menu.getByRole('menuitem', { name: 'Edit' })).toBeFocused();
      // Esc closes the menu, returning focus to its button.
      await page.keyboard.press('Escape');
      await expect(menu).not.toBeVisible();
      await expect(menuButton).toBeFocused();

      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem', { name: 'Add item below' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('Agenda Item Name')).toBeFocused();
      await page.keyboard.type('Between');
      await page.keyboard.press('Enter');

      await expect(agendaRows(page)).toHaveCount(3);
      const rows = await agendaRows(page).allTextContents();
      expect(rows[1]).toContain('Between');
    });

    test('Esc cancels the form for a new entry', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await page.getByRole('button', { name: 'Add item', exact: true }).click();
      await page.getByLabel('Agenda Item Name').fill('Never mind');
      await page.keyboard.press('Escape');
      await expect(page.getByLabel('Agenda Item Name')).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Start the agenda' })).toBeVisible();
    });

    test('Move to… moves a row to the position chosen', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await addAgendaItem(page, 'Charlie');

      await chooseMenuAction(page, 'Actions for Charlie', 'Move to…');
      const dialog = page.getByRole('dialog', { name: 'Move Charlie' });
      const position = dialog.getByLabel('Position');
      // The row's current position is chosen to begin with.
      await expect(position.locator('option:checked')).toHaveText('After 2. Bravo');
      await position.selectOption({ label: 'At the start' });
      await dialog.getByRole('button', { name: 'Move' }).click();

      await expect(dialog).not.toBeVisible();
      await expect(agendaRows(page).first()).toContainText('Charlie');
    });
  });

  test.describe('Markdown in Item Names', () => {
    test('agenda items render inline markdown (bold, italic, code)', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, '**Bold** and *italic* and `code`');

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      // Bold text should be rendered visually
      await expect(panel.getByText('Bold')).toBeVisible();
      // Italic text should be rendered visually
      await expect(panel.getByText('italic')).toBeVisible();
      // Code should be rendered visually
      await expect(panel.getByText('code')).toBeVisible();
    });
  });

  test.describe('Agenda Display', () => {
    test('items are shown in a numbered list with correct numbering', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Item Alpha');
      await addAgendaItem(page, 'Item Beta');
      await addAgendaItem(page, 'Item Gamma');

      // Check that all items and their numbers are visible
      await expect(page.getByText('Item Alpha')).toBeVisible();
      await expect(page.getByText('Item Beta')).toBeVisible();
      await expect(page.getByText('Item Gamma')).toBeVisible();
    });

    test('the current item is labelled Now, and the label moves on with the meeting', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First item');
      await addAgendaItem(page, 'Second item');

      const rows = agendaRows(page);
      const nowLabels = rows.getByText('Now', { exact: true });
      // Before the meeting starts, no item is current.
      await expect(nowLabels).toHaveCount(0);

      await startMeeting(page);
      await goToAgendaTab(page);
      await expect(rows.nth(0).getByText('Now', { exact: true })).toBeVisible();
      await expect(nowLabels).toHaveCount(1);

      await goToQueueTab(page);
      await advanceAgenda(page);
      await goToAgendaTab(page);
      await expect(rows.nth(1).getByText('Now', { exact: true })).toBeVisible();
      await expect(nowLabels).toHaveCount(1);
    });

    test('items with the current user as a presenter have a visible left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Add an item presented by the current user (admin)
      await addAgendaItem(page, 'My item');

      const item = agendaRows(page).first();
      // The item should have a non-zero left border width (visual distinction)
      await expect(item).toHaveCSS('border-left-width', '3px');
    });

    test('items with only other users as presenters do not have a left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Add an item presented by someone else
      await addAgendaItem(page, 'Their item', 'otheruser');

      const item = agendaRows(page).first();
      // The item should NOT have a left border
      await expect(item).toHaveCSS('border-left-width', '0px');
    });

    test('items where the viewer is a co-presenter still show the left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // admin is one of two presenters
      await addAgendaItem(page, 'Joint item', ['otheruser', 'admin']);

      const item = agendaRows(page).first();
      await expect(item).toHaveCSS('border-left-width', '3px');
    });

    test('each item’s estimate and presenters sit beneath its name, with the estimates lined up', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await createMeeting(page);
      await goToAgendaTab(page);

      const names = ['Decimal', 'Iterator helpers: whether to ask for Stage 4 at this meeting'];
      // Presented by someone else, as the left border on the viewer's own
      // items shifts what's inside them.
      for (const name of names) await addAgendaItem(page, name, 'otheruser', 30);

      const estimateStarts: number[] = [];
      for (const [index, name] of names.entries()) {
        const row = agendaRows(page).nth(index);
        const nameBox = (await row.getByText(name).boundingBox())!;
        const estimateBox = (await row.getByLabel('Estimate: 30m').boundingBox())!;
        const presenterBox = (await row.getByText('otheruser').boundingBox())!;
        const nameBottom = nameBox.y + nameBox.height;
        expect(estimateBox.y).toBeGreaterThanOrEqual(nameBottom - 1);
        expect(presenterBox.y).toBeGreaterThanOrEqual(nameBottom - 1);
        expect(presenterBox.x).toBeGreaterThanOrEqual(estimateBox.x + estimateBox.width);
        estimateStarts.push(estimateBox.x);
      }
      expect(estimateStarts[1]).toBeCloseTo(estimateStarts[0], 0);
    });

    test('estimate renders in short duration format', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // 1 minute — should display as "1m"
      await addAgendaItem(page, 'Quick item', undefined, 1);
      await expect(page.getByText('1m', { exact: true })).toBeVisible();

      // 90 minutes — should display compact hour+minute format
      await addAgendaItem(page, 'Long item', undefined, 90);
      await expect(page.getByText('1h 30m', { exact: true })).toBeVisible();
    });
  });

  test.describe('Local date-times', () => {
    // A viewer in Tokyo, where 10:00 in New York on 8 December (15:00 UTC)
    // is midnight the next day. Chromium and Firefox resolve date-times with
    // native Temporal; WebKit has none, so it exercises the Date fallback.
    // Exact formatting varies between engines, so only the date and time
    // are checked.
    test.use({ timezoneId: 'Asia/Tokyo', locale: 'en-GB' });

    /** Add a session starting at 10:00 in New York, returning its converted time. */
    async function addSessionAt10InNewYork(page: Page) {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Day 1 2026-12-08T10:00[America/New_York]', 90);
      return page.getByRole('tabpanel', { name: 'Agenda' }).locator('time[datetime="2026-12-08T15:00:00.000Z"]');
    }

    test("shows a session's time in the viewer's time zone, with the source as its tooltip", async ({ page }) => {
      const time = await addSessionAt10InNewYork(page);
      await expect(time).toHaveText(/9 Dec.*00:00/);
      await expect(time).toHaveAttribute('title', '2026-12-08T10:00[America/New_York]');
    });

    test.describe('for a viewer whose browser prefers French', () => {
      test.use({ locale: 'fr-FR' });

      test('names the day and month in English, in French order and with a 24-hour clock', async ({ page }) => {
        const time = await addSessionAt10InNewYork(page);
        // Engines punctuate differently (WebKit writes "Wed 9 Dec at 00:00").
        await expect(time).toHaveText(/^Wed\b.*\b9 Dec\b.*\b00:00$/);
      });
    });

    test('shows a queue topic time in local time but leaves code as typed', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Opening');
      await startMeeting(page);
      await addQueueEntry(page, 'New Topic', 'Back at 2026-12-08T15:00Z, not `2026-12-08T15:00Z`');

      const entry = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await expect(entry.locator('time')).toHaveText(/9 Dec.*00:00/);
      await expect(entry.locator('code')).toHaveText('2026-12-08T15:00Z');
    });
  });

  test.describe('Sessions (Chair Only)', () => {
    test('creates a session with capacity and shows it in the agenda list', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addSession(page, 'Morning block', 90);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(panel.getByText('Morning block')).toBeVisible();
      // No items yet, so the whole capacity remains.
      await expect(agendaRows(page).first()).toContainText('1h 30m remaining of 1h 30m');
    });

    test('updates the time remaining live as items are added below', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'First', undefined, 15);
      await addAgendaItem(page, 'Second', undefined, 20);

      await expect(agendaRows(page).first()).toContainText('25m remaining of 1h');
    });

    test('says how far over capacity the run is when items exceed it', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addSession(page, 'Tight', 30);
      await addAgendaItem(page, 'A', undefined, 15);
      await addAgendaItem(page, 'B', undefined, 15);
      await addAgendaItem(page, 'C', undefined, 10);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaRows(page).first()).toContainText('10m over 30m');
      // The auto-inserted overflow divider, and the red duration of the item past the capacity.
      await expect(panel.getByLabel('Overflow', { exact: true })).toBeVisible();
      await expect(panel.getByLabel("Estimate: 10m, past the session's capacity")).toBeVisible();
      await expect(panel.getByText(/left/)).not.toBeVisible();
    });

    test('deleting a session keeps the agenda items in place', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addSession(page, 'Block', 30);
      await addAgendaItem(page, 'Kept item', undefined, 10);

      await chooseMenuAction(page, 'Actions for session Block', 'Delete');

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(panel.getByText('Block')).not.toBeVisible();
      await expect(panel.getByText('Kept item')).toBeVisible();
    });

    // Note on coverage: hiding the in-list overflow indicators for *past*
    // sessions (issue #59) is verified with component tests in
    // `AgendaPanel.test.tsx`, not here. A past session's items carry their
    // *actual elapsed* durations rather than their estimates, so advancing a
    // deliberately-overflowing session to conclusion (the only way to make it
    // "past" in an e2e run) collapses its run well under capacity — the
    // overflow simply disappears, leaving nothing to assert. The component
    // tests build the concluded/overflowing state directly instead.
  });

  test.describe('Conclusions', () => {
    // The confirmation is a native modal <dialog>: it focus-traps, autofocuses
    // the conclusion textarea, and is dismissable by Esc / click-outside.
    test('the advance-confirmation dialog autofocuses the textarea and dismisses on Esc', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First Item', 'admin');
      await addAgendaItem(page, 'Second Item', 'admin');
      await startMeeting(page);

      await page.getByRole('button', { name: /^(Next Agenda Item|Conclude meeting)$/ }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel(/conclusion/i)).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      // Dismissing does not advance — the first item is still current.
      const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
      await expect(queuePanel.getByRole('region', { name: 'Agenda Item' })).toContainText('First Item');
    });

    test('the dialog names both items, and offers to copy the queue it will clear', async ({ page }) => {
      await installClipboardMock(page);
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First Item', 'admin');
      await addAgendaItem(page, 'Second Item', 'admin');
      await startMeeting(page);
      await addQueueEntry(page, 'New Topic', 'First point');
      await addQueueEntry(page, 'New Topic', 'Second point');

      await page.getByRole('button', { name: 'Next Agenda Item' }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      await expect(dialog.getByRole('heading', { name: 'Next Agenda Item' })).toBeVisible();
      await expect(dialog.getByRole('term')).toHaveText(['Ending', 'Starting']);
      // Each item's name, over its presenters.
      await expect(dialog.getByRole('definition')).toHaveText([/^First Item\s*Admin$/, /^Second Item\s*Admin$/]);

      const warning = '2 entries will be cleared from the queue';
      await expect(dialog.getByText(warning)).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Advance' })).toHaveAccessibleDescription(warning);

      // Copying keeps the dialog open, so the chair can go on to advance.
      await dialog.getByRole('button', { name: 'Copy Queue' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Copied' })).toBeVisible();
      expect(await getClipboard(page)).toEqual(['New Topic: First point (admin)\nNew Topic: Second point (admin)']);
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: 'Advance' }).click();
      await expect(dialog).not.toBeVisible();
      const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
      await expect(queuePanel.getByRole('region', { name: 'Agenda Item' })).toContainText('Second Item');

      // On the last item nothing starts, and the step concludes the meeting.
      await page.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(dialog.getByRole('heading', { name: 'Conclude meeting' })).toBeVisible();
      await expect(dialog.getByRole('term')).toHaveText(['Ending']);
      await expect(dialog.getByText(/will be cleared/)).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(queuePanel.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    });

    test('chair can record a conclusion when advancing past an agenda item, and it shows in the log and agenda', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First Item', 'admin');
      await addAgendaItem(page, 'Second Item', 'admin');
      await startMeeting(page);

      // Dialog appears even with an empty queue; record a conclusion.
      await advanceAgenda(page, 'Decided to revisit next week');

      // Current item moved on
      const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
      await expect(queuePanel.getByRole('region', { name: 'Agenda Item' })).toContainText('Second Item');

      // Log: the finished item's section shows the conclusion
      await goToLogTab(page);
      const logPanel = page.getByRole('tabpanel', { name: 'Log' });
      const firstSection = logPanel.getByRole('region', { name: /First Item/ });
      await expect(firstSection.getByText('Decided to revisit next week')).toBeVisible();

      // Agenda: past item shows the conclusion under its name
      await goToAgendaTab(page);
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('Decided to revisit next week')).toBeVisible();
    });

    // The PRD: "If an item that already has a conclusion becomes the current
    // item again (e.g. via reorder), the dialogue's textarea is pre-populated".
    test('re-editing a past item with a conclusion pre-populates the dialog with the previous text', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First Item', 'admin');
      await addAgendaItem(page, 'Second Item', 'admin');
      await startMeeting(page);

      // Record a conclusion for First Item, leaving Second Item current.
      // `advanceAgenda` returns before the server's advancement reaches the
      // page, so wait for it before rearranging the agenda.
      await advanceAgenda(page, 'Initial decision');
      const currentItem = page.getByRole('region', { name: 'Agenda Item' });
      await expect(currentItem).toContainText('Second Item');

      // Reorder First Item below Second Item, so that advancing past Second
      // Item makes First Item current again.
      await goToAgendaTab(page);
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      // Agenda items are draggable from their ⠿ handle only; the drop
      // target can still be any element overlapping the destination row.
      const firstHandle = agendaPanel.locator('li', { hasText: 'First Item' }).getByLabel(/^Drag to reorder item/);
      const secondRow = agendaPanel.locator('li', { hasText: 'Second Item' });
      await dragAndDrop(page, firstHandle, secondRow);

      // Wait for the optimistic-then-server reorder to settle before
      // leaving the agenda tab. Surfaces a clear "drag did not reorder"
      // failure here instead of an opaque timeout three lines later on
      // the Next-Agenda-Item button (which is gated on currentAgendaItem
      // and is therefore the first downstream casualty if the reorder
      // silently no-ops).
      await expect(agendaRows(page).first()).toContainText('Second Item');

      // Advance past Second Item. The dialog seeds its textarea from whichever
      // item the page shows as current when it opens, so wait for First Item
      // to become current before opening it again.
      await goToQueueTab(page);
      await advanceAgenda(page);
      await expect(currentItem).toContainText('First Item');

      // Open the dialog without submitting it, to inspect the textarea.
      await page.getByRole('button', { name: /^(Next Agenda Item|Conclude meeting)$/ }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      await expect(dialog.getByLabel(/conclusion/i)).toHaveValue('Initial decision');
    });
  });

  test.describe('Drag-and-drop reorder', () => {
    test('chair drags an agenda item to a new position', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await addAgendaItem(page, 'Charlie');

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });

      // Sanity: starting order is Alpha, Bravo, Charlie.
      // Use textContent comparisons on the ordered list children rather than
      // numeric badges because session interpolation can affect numbering.
      const initialNames = await agendaRows(page).allTextContents();
      expect(initialNames[0]).toContain('Alpha');
      expect(initialNames[1]).toContain('Bravo');
      expect(initialNames[2]).toContain('Charlie');

      // Drag Alpha down onto Charlie's row. Agenda items are draggable from
      // their ⠿ handle only (sessions remain whole-row draggable).
      const alphaHandle = agendaPanel.locator('li', { hasText: 'Alpha' }).getByLabel(/^Drag to reorder item/);
      const charlie = agendaPanel.locator('li', { hasText: 'Charlie' });
      await dragAndDrop(page, alphaHandle, charlie);

      // Order should now be Bravo, Charlie, Alpha (or at minimum Alpha sits
      // after both originals — the optimistic update settles to the server's
      // resolved order). We assert Alpha is no longer first.
      await expect(agendaRows(page).first()).not.toContainText('Alpha');
    });

    test('chair drags a session header to a new position; contained items are recomputed', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Layout: [Block (60m)] [Alpha 10m] [Bravo 10m] [Charlie 10m]
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha', undefined, 10);
      await addAgendaItem(page, 'Bravo', undefined, 10);
      await addAgendaItem(page, 'Charlie', undefined, 10);

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      const sessionRow = agendaPanel.locator('li', { hasText: 'Block' });
      // Before drag: all three items fit inside Block.
      await expect(sessionRow).toContainText('30m remaining of 1h');

      // Drag the session below Bravo so it contains only Charlie afterwards.
      const session = agendaPanel.locator('li', { hasText: 'Block' });
      const bravo = agendaPanel.locator('li', { hasText: 'Bravo' });
      await dragAndDrop(page, session, bravo);

      // After drag: only Charlie sits under Block.
      await expect(agendaPanel.locator('li', { hasText: 'Block' })).toContainText('50m remaining of 1h');
    });
  });

  test.describe('Session editing', () => {
    test('chair edits a session name and capacity inline', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addSession(page, 'Morning', 45);

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      // The session header carries its name and capacity. We assert on the
      // composite text so we don't care about strict-mode duplicates.
      await expect(agendaPanel.locator('li', { hasText: 'Morning' })).toContainText('45m remaining of 45m');

      // Open the inline edit form for the session.
      await chooseMenuAction(page, 'Actions for session Morning', 'Edit');
      await page.getByLabel('Session name').fill('Afternoon');
      await page.getByLabel('Session capacity in minutes').fill('90');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      // Name updates, capacity updates.
      await expect(agendaPanel.locator('li', { hasText: 'Afternoon' })).toContainText('1h 30m remaining of 1h 30m');
      await expect(agendaPanel.getByText('Morning')).not.toBeVisible();
    });
  });

  test.describe('Agenda import', () => {
    // The full happy-path import exercises a server outbound fetch to
    // raw.githubusercontent.com, which Playwright cannot intercept (the fetch
    // happens server-side). Parser correctness is exercised in
    // packages/server/src/parseAgenda.test.ts against real TC39 fixtures. The
    // tests below pin down only the client-side UI mechanics and the server's
    // error response path — both of which only the full stack can demonstrate.

    test('chair opens the import form, submits a URL, and receives a server error for a missing fixture', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'Import from URL' }).click();

      // Form fields visible
      const urlInput = page.getByLabel('Agenda markdown URL');
      await expect(urlInput).toBeVisible();
      await expect(urlInput).toBeFocused();

      // Submit a URL that satisfies the client's regex but points to a
      // non-existent TC39 agenda document. The server fetches it and surfaces
      // the failure as a 502 error which the form renders in an alert.
      await urlInput.fill('https://github.com/tc39/agendas/blob/main/1900/01.md');
      await page.getByRole('button', { name: 'Import', exact: true }).click();

      // The error message bubbles up to the form's alert region. We only
      // assert that *some* error is shown — the exact wording depends on
      // upstream (404 vs 503 vs DNS), but the form always renders the alert.
      await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 });
    });

    test('Cancel closes the import form without affecting the agenda', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'Import from URL' }).click();
      await page.getByLabel('Agenda markdown URL').fill('https://github.com/tc39/agendas/blob/main/2026/03.md');
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Back to the empty state.
      await expect(page.getByLabel('Agenda markdown URL')).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Start the agenda' })).toBeVisible();
    });

    test('chair imports a JSON file and the items appear in the agenda', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      const agendaJson = JSON.stringify([
        { type: 'topic', name: 'Imported topic', duration: 10 },
        { type: 'topic', name: 'Second import', duration: 5 },
      ]);

      await page.getByLabel('Agenda file').setInputFiles({
        name: 'agenda.json',
        mimeType: 'application/json',
        buffer: Buffer.from(agendaJson),
      });

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('Imported topic')).toBeVisible({ timeout: 15_000 });
      await expect(agendaPanel.getByText('Second import')).toBeVisible();
      await expect(agendaPanel.getByText('10m', { exact: true })).toBeVisible();
    });

    test('chair exports the agenda to a flat JSON file that round-trips', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Seed an agenda by importing a flat document, then export it back out.
      const agendaJson = JSON.stringify([
        { type: 'session', name: 'Morning', capacity: 60 },
        { type: 'topic', name: 'Welcome', duration: 5 },
        { type: 'session', name: 'Afternoon', capacity: 120 },
      ]);
      await page.getByLabel('Agenda file').setInputFiles({
        name: 'agenda.json',
        mimeType: 'application/json',
        buffer: Buffer.from(agendaJson),
      });

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('Welcome')).toBeVisible({ timeout: 15_000 });

      // Exporting triggers a browser download; capture it and assert the
      // payload is the flat session/topic array we imported.
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('tabpanel', { name: 'Agenda' }).getByRole('button', { name: 'Export' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe('agenda.json');

      const stream = await download.createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      const exported = JSON.parse(Buffer.concat(chunks).toString('utf8'));

      expect(exported).toEqual([
        { type: 'session', name: 'Morning', capacity: 60 },
        { type: 'topic', name: 'Welcome', duration: 5 },
        { type: 'session', name: 'Afternoon', capacity: 120 },
      ]);
    });

    test("a completed item's exact duration survives export and re-import", async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Finished item', 'admin', 99);
      await addAgendaItem(page, 'Current item', 'admin');
      await startMeeting(page);
      // Let a handful of ms elapse so the realised duration is positive.
      await page.waitForTimeout(50);
      await advanceAgenda(page);

      // The completed item's realised duration is a fraction of a minute.
      // The export carries it unrounded rather than rounding it to 0 and
      // dropping it. The export reads the client's copy of the agenda, and
      // `advanceAgenda` returns before the server's advancement reaches it,
      // so first wait for the item to show its realised duration.
      await goToAgendaTab(page);
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByLabel('Duration: 0m')).toBeVisible();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('tabpanel', { name: 'Agenda' }).getByRole('button', { name: 'Export' }).click();
      const exportedText = await readDownloadedFile(await downloadPromise);
      const finished = JSON.parse(exportedText).find((entry: { name: string }) => entry.name === 'Finished item');
      expect(finished.duration).toBeGreaterThan(0);
      expect(finished.duration).toBeLessThan(1);

      // Re-importing into a fresh meeting keeps the duration, shown to the
      // nearest minute.
      await createMeeting(page);
      await goToAgendaTab(page);
      await page.getByLabel('Agenda file').setInputFiles({
        name: 'agenda.json',
        mimeType: 'application/json',
        buffer: Buffer.from(exportedText),
      });
      await expect(agendaPanel.getByText('Finished item')).toBeVisible({ timeout: 15_000 });
      await expect(agendaPanel.getByLabel('Estimate: 0m')).toBeVisible();
    });
  });

  test.describe('Auto-scroll to current item', () => {
    test('switching back to the Agenda tab brings the current item into view', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Setup at the default viewport so the Add item / Create
      // buttons stay easily reachable for the helpers; we shrink the
      // viewport afterwards so the current row sits well below the fold
      // when the agenda tab is revealed.
      for (let i = 1; i <= 10; i++) {
        await addAgendaItem(page, `Item ${i}`);
      }

      await startMeeting(page);
      // Advance through five items so item 6 is the current one — far
      // enough down the list to live below the fold once we shrink the
      // viewport. Each advancement must reach the page before the next (see
      // `advanceAgenda`).
      const currentItem = page.getByRole('region', { name: 'Agenda Item' });
      for (let i = 2; i <= 6; i++) {
        await advanceAgenda(page);
        await expect(currentItem).toContainText(`Item ${i}`);
      }

      // Now shrink the viewport so the assertion meaningfully exercises
      // the scroll behaviour rather than being a no-op.
      await page.setViewportSize({ width: 800, height: 480 });

      // Park the shared scroll container at the very top so the auto-scroll
      // has work to do when the tab is revealed.
      await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));

      await goToAgendaTab(page);

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      const currentRow = agendaPanel.locator('li.tcq-agenda-current-item');
      await expect(currentRow).toContainText('Item 6');
      await expect(currentRow).toBeInViewport();

      // Regression (#61): `scrollIntoView` scrolls every scrollable
      // ancestor, not just <main>. If anything in the agenda escapes #root's
      // clipping and gives the document scrollable overflow, centring the row
      // also scrolls the document and pushes the nav above the viewport.
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      const navBox = await nav.boundingBox();
      expect(navBox).not.toBeNull();
      expect(navBox!.y).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollTop)).toBe(0);
    });
  });
});
