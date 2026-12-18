import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  createMeeting,
  goToAgendaTab,
  addAgendaItem,
  addChair,
  addQueueEntry,
  addSession,
  agendaRows,
  chooseAgendaFile,
  chooseMenuAction,
  importAgenda,
  importedItems,
  importSessions,
  leftEdge,
  openManageChairs,
  startMeeting,
  goToQueueTab,
  goToLogTab,
  advanceAgenda,
  advancePastItems,
  dragAndDrop,
  readDownloadedFile,
  createStartedMeeting,
  pickUpByKeyboard,
  expectDismissed,
  nextNamed,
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
      const input = dialog.getByLabel('Add a chair');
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

    test('a double press on a chair’s ✕ leaves its question to answer', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addChair(page, 'removeme');

      const dialog = await openManageChairs(page);
      // The second press lands on whatever took the ✕'s place.
      await dialog.getByRole('button', { name: 'Remove chair removeme' }).dblclick();
      await expect(dialog.getByText(/^Remove .+ as a chair\?$/)).toBeVisible();

      // Only a chair has a ✕ to come back to.
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog.getByRole('button', { name: 'Remove chair removeme' })).toBeVisible();
    });
  });

  test.describe('Agenda Management (Chair Only)', () => {
    test('add form has fields for name, presenters (starts empty), and estimate', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Click to reveal the form
      await page.getByRole('button', { name: 'Add item', exact: true }).click();

      // Verify form fields are visible
      await expect(page.getByLabel('Agenda item name')).toBeVisible();
      const presentersInput = page.getByLabel('Presenters');
      await expect(presentersInput).toBeVisible();
      // Presenters field starts empty — the chair adds presenters explicitly.
      // Each presenter is a chip beside the field, which a button removes.
      await expect(presentersInput).toHaveValue('');
      const form = page.getByRole('form', { name: 'Add agenda item' });
      await expect(form.getByRole('button', { name: /^Remove / })).toHaveCount(0);
      await expect(page.getByLabel('Estimate')).toBeVisible();

      // Submit and cancel buttons
      await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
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

      const row = agendaRows(page).first();
      await expect(row.getByText('Timed item')).toBeVisible();
      await expect(row.getByText('15m', { exact: true })).toBeVisible();
      // Presenter avatar (an img element) should be present
      await expect(row.locator('img')).toBeVisible();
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

    for (const [action, submit] of [
      ['Edit', 'Save'],
      ['Add item below', 'Add'],
    ]) {
      test(`${action} on the lowest row in view leaves the whole form in view, buttons and all`, async ({ page }) => {
        await createMeeting(page);
        await importSessions(page, 4);
        // Scrolled so that the row is the last above the rows along the foot of the page.
        await agendaRows(page)
          .filter({ hasText: 'Item 7' })
          .evaluate((row) => {
            const scroller = document.querySelector('main')!;
            scroller.scrollTop += row.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
          });
        await chooseMenuAction(page, 'Actions for Item 7', action);
        await expect(page.getByRole('button', { name: submit, exact: true })).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole('textbox', { name: 'Agenda item name' })).toBeInViewport({ ratio: 1 });
      });
    }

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

    test('once the meeting has started, Delete… asks first, for items and sessions alike', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Under way');
      await addSession(page, 'Afternoon', 60);
      await addAgendaItem(page, 'Kept');
      await addAgendaItem(page, 'Withdrawn');
      await startMeeting(page);
      await goToAgendaTab(page);

      const rows = agendaRows(page);
      const actions = page.getByRole('button', { name: 'Actions for Withdrawn' });
      const itemDialog = page.getByRole('dialog', { name: 'Delete agenda item' });

      await chooseMenuAction(page, 'Actions for Withdrawn', 'Delete…');
      await expect(itemDialog).toContainText('Delete “Withdrawn”?');
      await expect(itemDialog.getByRole('heading', { name: 'Delete agenda item' })).toBeFocused();
      // Focus starts on the title, so this deletes nothing.
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      await expect(itemDialog).toBeHidden();
      // The menu item that opened the dialog closed with the menu.
      await expect(actions).toBeFocused();

      // As the server has it, which a delete sent by mistake would have changed.
      await page.reload();
      await expect(rows).toContainText(['Under way', 'Afternoon', 'Kept', 'Withdrawn']);

      await chooseMenuAction(page, 'Actions for Withdrawn', 'Delete…');
      await itemDialog.getByRole('button', { name: 'Delete' }).click();
      await expect(itemDialog).toBeHidden();
      await expect(rows).toHaveCount(3);
      await expect(rows).toContainText(['Under way', 'Afternoon', 'Kept']);

      // A session goes without its items.
      await chooseMenuAction(page, 'Actions for session Afternoon', 'Delete…');
      await page.getByRole('dialog', { name: 'Delete session' }).getByRole('button', { name: 'Delete' }).click();
      await expect(rows).toHaveCount(2);
      await expect(rows).toContainText(['Under way', 'Kept']);
    });

    test('an empty agenda offers both imports directly, and the menu offers them once it has an item', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      const startOptions = page.getByRole('region', { name: 'Start the agenda' });
      await expect(startOptions.getByRole('button', { name: 'Import from URL' })).toBeVisible();
      await expect(startOptions.getByRole('button', { name: 'Choose file' })).toBeVisible();
      await expect(page.getByText('The agenda is empty.', { exact: true })).not.toBeVisible();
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
      await expect(menu.getByRole('menuitem', { name: 'Edit', exact: true })).toBeFocused();
      // Esc closes the menu, returning focus to its button.
      await page.keyboard.press('Escape');
      await expect(menu).not.toBeVisible();
      await expect(menuButton).toBeFocused();

      await page.keyboard.press('Enter');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(menu.getByRole('menuitem', { name: 'Add item below' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByLabel('Agenda item name')).toBeFocused();
      await page.keyboard.type('Between');
      await page.keyboard.press('Enter');

      // The form is a row too, until the item takes its place.
      await expect(agendaRows(page)).toContainText(['Alpha', 'Between', 'Bravo']);
    });

    test('Esc cancels the form for a new entry', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await page.getByRole('button', { name: 'Add item', exact: true }).click();
      await page.getByLabel('Agenda item name').fill('Never mind');
      await page.keyboard.press('Escape');
      await expect(page.getByLabel('Agenda item name')).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Start the agenda' })).toBeVisible();
    });

    test('Move to… moves a row to the position chosen', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await addAgendaItem(page, 'Charlie');

      await chooseMenuAction(page, 'Actions for Charlie', 'Move to…');
      const dialog = page.getByRole('dialog', { name: 'Move “Charlie”' });
      const position = dialog.getByLabel('Position');
      // The row's current position is chosen to begin with.
      await expect(position.locator('option:checked')).toHaveText('After “Bravo”');
      await position.selectOption({ label: 'At the start' });
      await dialog.getByRole('button', { name: 'Move' }).click();

      await expect(dialog).not.toBeVisible();
      await expect(agendaRows(page).first()).toContainText('Charlie');
    });

    test('Move to… offers to make an item next once the meeting has started', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await addAgendaItem(page, name);
      await startMeeting(page);
      await goToAgendaTab(page);

      await chooseMenuAction(page, 'Actions for Delta', 'Move to…');
      const dialog = page.getByRole('dialog', { name: 'Move “Delta”' });
      await expect(dialog.getByRole('heading', { name: 'Move “Delta”' })).toBeFocused();
      await expect(dialog.getByRole('radio', { name: 'Next After “Alpha”, which is current' })).toBeChecked();
      await dialog.getByRole('button', { name: 'Move' }).click();
      await expect(dialog).not.toBeVisible();
      await expect(agendaRows(page)).toContainText(['Alpha', 'Delta', 'Bravo', 'Charlie']);

      // Choosing from the list is choosing somewhere else.
      await chooseMenuAction(page, 'Actions for Charlie', 'Move to…');
      const other = page.getByRole('dialog', { name: 'Move “Charlie”' });
      await other.getByLabel('Position').selectOption({ label: 'After “Delta”' });
      await expect(other.getByRole('radio', { name: 'Somewhere else' })).toBeChecked();
      await other.getByRole('button', { name: 'Move' }).click();
      await expect(agendaRows(page)).toContainText(['Alpha', 'Delta', 'Charlie', 'Bravo']);
    });

    test('an item’s menu moves it to either end of its session', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Morning', 60);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await addAgendaItem(page, 'Charlie');
      await addSession(page, 'Afternoon', 60);
      await addAgendaItem(page, 'Delta');

      await chooseMenuAction(page, 'Actions for Bravo', 'To the bottom of the session');
      await expect(agendaRows(page)).toContainText(['Morning', 'Alpha', 'Charlie', 'Bravo', 'Afternoon', 'Delta']);
      await chooseMenuAction(page, 'Actions for Bravo', 'To the top of the session');
      await expect(agendaRows(page)).toContainText(['Morning', 'Bravo', 'Alpha', 'Charlie', 'Afternoon', 'Delta']);

      // The server took both moves.
      await page.reload();
      await expect(agendaRows(page)).toContainText(['Morning', 'Bravo', 'Alpha', 'Charlie', 'Afternoon', 'Delta']);
    });
  });

  test.describe('Markdown in Item Names', () => {
    test('agenda items render inline markdown (bold, italic, code)', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, '**Bold** and *italic* and `code`');

      const row = agendaRows(page).first();
      await expect(row).toContainText('Bold and italic and code');
      await expect(row.getByRole('strong')).toHaveText('Bold');
      await expect(row.getByRole('emphasis')).toHaveText('italic');
      await expect(row.getByRole('code')).toHaveText('code');
    });

    test('the arrow after a link stays on the line of its last word', async ({ page }) => {
      await createMeeting(page);
      // As the items of a TC39 agenda have, each a letter further along.
      await importAgenda(
        page,
        Array.from({ length: 40 }, (_, i) => ({
          type: 'topic',
          name: `Proposal ${'x'.repeat(i)} for Stage 2 ([proposal](https://example.com/1), [slides](https://example.com/2), [tests](https://example.com/3))`,
        })),
      );
      await goToAgendaTab(page);
      const links = agendaRows(page).getByRole('link');
      await expect(links).toHaveCount(120);
      for (const width of [390, 768]) {
        await page.setViewportSize({ width, height: 800 });
        // The arrow is the last part of the link to be drawn.
        const apart = await agendaRows(page)
          .first()
          .locator('..')
          .evaluate((list) =>
            [...list.querySelectorAll('a[href^="https://example.com"]')]
              .filter((link) => {
                const words = document.createRange();
                words.selectNodeContents(link);
                return link.getClientRects().length > words.getClientRects().length;
              })
              .map((link) => `${link.textContent} in ${link.closest('li')!.textContent}`),
          );
        expect(apart).toEqual([]);
      }
    });
  });

  test.describe('Agenda Display', () => {
    test('the items that the user presents, alone or with others, are marked at their left edge', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Mine', 'admin');
      await addAgendaItem(page, 'Theirs', 'otheruser');
      await addAgendaItem(page, 'Ours', ['otheruser', 'admin']);

      const row = (name: string) => agendaRows(page).filter({ hasText: name });
      for (const name of ['Mine', 'Ours']) expect(await leftEdge(row(name)), name).not.toBeNull();
      expect(await leftEdge(row('Theirs'))).toBeNull();
    });

    test('each item’s estimate and presenters sit beneath its name, with the estimates lined up', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await createMeeting(page);
      await goToAgendaTab(page);

      const names = ['Decimal', 'Iterator helpers: whether to ask for Stage 4 at this meeting'];
      // Presented by someone else, as the edge of the viewer's own items
      // shifts what's inside them.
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
      await createStartedMeeting(page);
      await addQueueEntry(page, 'New Topic', 'Back at 2026-12-08T15:00Z, not `2026-12-08T15:00Z`');

      const entry = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await expect(entry.locator('time')).toHaveText(/9 Dec.*00:00/);
      await expect(entry.locator('code')).toHaveText('2026-12-08T15:00Z');
    });

    test.describe('for a viewer whose clocks go back that night', () => {
      // On 1 November 2026, Denver's clocks go back from 02:00 to 01:00, so
      // 16:30 and 17:30 in Tokyo, whose clocks never change, are both 01:30
      // there.
      test.use({ timezoneId: 'America/Denver', locale: 'en-US' });

      test('says which time round each is', async ({ page }) => {
        await createMeeting(page);
        await goToAgendaTab(page);
        await addSession(page, 'Afternoon 2026-11-01T16:30[Asia/Tokyo]', 60);
        await addSession(page, 'Closing 2026-11-01T17:30[Asia/Tokyo]', 30);

        const panel = page.getByRole('tabpanel', { name: 'Agenda' });
        await expect(panel.locator('time[datetime="2026-11-01T07:30:00.000Z"]')).toHaveText(/\b0?1:30\sAM\s\(first\)$/);
        await expect(panel.locator('time[datetime="2026-11-01T08:30:00.000Z"]')).toHaveText(
          /\b0?1:30\sAM\s\(second\)$/,
        );
      });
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
      await expect(agendaRows(page).first()).toContainText('1h 30m free of 1h 30m');
    });

    test('counts the time the current item runs over its estimate, as it happens', async ({ page }) => {
      // Installed before any navigation, so that the page's clock agrees with
      // the server's on when the item started, until it's moved on.
      await page.clock.install();
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Morning', 60);
      await addAgendaItem(page, 'Long discussion', 'admin', 10);
      await addAgendaItem(page, 'Still to come', 'admin', 30);
      await startMeeting(page);
      await goToAgendaTab(page);

      const session = agendaRows(page).filter({ hasText: 'Morning' });
      const current = agendaRows(page).filter({ hasText: 'Long discussion' });
      await expect(session).toContainText('20m free of 1h');
      await expect(current).toContainText('of 10m');
      await expect(current).toContainText('10m remaining');
      await expect(current).not.toContainText('over');
      await expect(page.getByLabel('Over capacity')).toHaveCount(0);

      await page.clock.fastForward(45 * 60_000);
      await expect(current).toContainText('35m over');
      // 45m and 30m in an hour, which leaves the second without room.
      await expect(session).toContainText('15m over 1h');
      await expect(page.getByLabel('Over capacity')).toBeVisible();
      await expect(page.getByLabel('Estimate: 30m, over the session’s capacity')).toBeVisible();
    });

    test('draws the whole run of a session that is over, marking where its capacity ends', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Morning', 150);
      await addAgendaItem(page, 'Iterator helpers', 'admin', 120);
      const session = agendaRows(page).first();
      const mark = session.getByTitle('Capacity · 2h 30m');
      await expect(session).toContainText('30m free of 2h 30m');
      await expect(mark).toHaveCount(0);

      /** Where the parts of the bar are, with the mark's label found beneath the mark. */
      const measure = () =>
        mark.evaluate((el) => {
          const bar = el.parentElement!;
          // Between 2 empty spacers.
          const label = bar.nextElementSibling!.children[1];
          const range = document.createRange();
          range.selectNodeContents(label);
          const [barBox, markBox, labelBox] = [bar, el, range].map((part) => part.getBoundingClientRect());
          return {
            label: label.textContent,
            bar: { left: barBox.left, right: barBox.right, width: barBox.width },
            mark: { right: markBox.right, middle: markBox.left + markBox.width / 2 },
            text: { left: labelBox.left, right: labelBox.right, middle: labelBox.left + labelBox.width / 2 },
          };
        });

      // 4 hours against 2h 30m: the label is centred beneath the mark.
      await addAgendaItem(page, 'Pattern matching', 'admin', 120);
      await expect(session).toContainText('1h 30m over 2h 30m');
      const over = await measure();
      expect(over.label).toBe('2h 30m');
      expect((over.mark.right - over.bar.left) / over.bar.width).toBeCloseTo(150 / 240, 2);
      expect(Math.abs(over.text.middle - over.mark.middle)).toBeLessThanOrEqual(1);

      // 1 minute over, the mark is almost at the end of the bar, and the label
      // stays within it.
      await chooseMenuAction(page, 'Actions for Pattern matching', 'Edit');
      await page.getByLabel('Estimate in minutes').fill('31');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(session).toContainText('1m over 2h 30m');
      const justOver = await measure();
      expect(justOver.text.right).toBeLessThanOrEqual(justOver.bar.right + 0.5);
      expect(justOver.text.right).toBeGreaterThan(justOver.bar.right - 2);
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

      await page.getByRole('button', { name: /^(Next agenda item|Conclude meeting)$/ }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel(/conclusion/i)).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      // Dismissing does not advance — the first item is still current, as the
      // server has it, which an advance sent by mistake would have changed.
      await page.reload();
      const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
      await expect(queuePanel.getByRole('region', { name: 'Agenda item' })).toContainText('First Item');
    });

    test('a conclusion survives closing the dialog, and is recorded once the chair advances', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'First Item', 'admin');
      await addAgendaItem(page, 'Second Item', 'admin');
      await startMeeting(page);

      const open = () => page.getByRole('button', { name: 'Next agenda item' }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      const conclusion = dialog.getByLabel('Conclusion (optional)');
      await open();
      await page.keyboard.type('Stage 3');
      await expect(dialog.getByText(/Draft kept/)).toHaveCount(0);

      // A stray click on the page behind the dialog closes it.
      await page.mouse.click(5, 5);
      await expectDismissed(page, 'Confirm agenda advancement');

      // It comes back as it was left, ready to carry on from its end.
      await open();
      await expect(conclusion).toHaveValue('Stage 3');
      await expect(conclusion).toHaveAccessibleDescription(/^Draft kept from \d/);
      await page.keyboard.type(', with 2 reviewers');
      await page.keyboard.press('Escape');
      await expectDismissed(page, 'Confirm agenda advancement');

      await open();
      await expect(conclusion).toHaveValue('Stage 3, with 2 reviewers');
      await dialog.getByRole('button', { name: 'Advance' }).click();
      await expect(dialog).not.toBeVisible();
      await goToLogTab(page);
      const logPanel = page.getByRole('tabpanel', { name: 'Log' });
      await expect(logPanel.getByRole('region', { name: /First Item/ })).toContainText('Stage 3, with 2 reviewers');

      // The next item starts with none.
      await page.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(conclusion).toHaveValue('');
      await expect(dialog.getByText(/Draft kept/)).toHaveCount(0);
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

      await page.getByRole('button', { name: 'Next agenda item' }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      await expect(dialog.getByRole('heading', { name: 'Next agenda item' })).toBeVisible();
      await expect(dialog.getByRole('term')).toHaveText(['Ending', 'Starting']);
      // Each item's name, over its presenters.
      await expect(dialog.getByRole('definition')).toHaveText([/^First Item\s*Admin$/, /^Second Item\s*Admin$/]);

      const warning = 'This clears 2 entries from the queue.';
      await expect(dialog.getByText(warning)).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Advance' })).toHaveAccessibleDescription(warning);

      // Copying keeps the dialog open, so the chair can go on to advance.
      await dialog.getByRole('button', { name: 'Copy queue' }).click();
      await expect
        .poll(() => getClipboard(page))
        .toEqual(['New Topic: First point (admin)\nNew Topic: Second point (admin)']);
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: 'Advance' }).click();
      await expect(dialog).not.toBeVisible();
      const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
      await expect(queuePanel.getByRole('region', { name: 'Agenda item' })).toContainText('Second Item');

      // On the last item nothing starts, and the step concludes the meeting.
      await page.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(dialog.getByRole('heading', { name: 'Conclude meeting' })).toBeVisible();
      await expect(dialog.getByRole('term')).toHaveText(['Ending']);
      await expect(dialog.getByText(/This clears/)).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(queuePanel.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    });

    test('a chair can choose which item starts as they advance', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Morning', 60);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo', 'bob');
      await addSession(page, 'Afternoon', 60);
      await addAgendaItem(page, 'Charlie');
      await addAgendaItem(page, 'Delta', 'admin', 30);
      await startMeeting(page);

      await page.getByRole('button', { name: 'Next agenda item' }).click();
      const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
      const list = dialog.getByRole('combobox', { name: 'Change what comes next' });
      await expect(nextNamed(dialog, 'Bravo')).toBeVisible();
      await expect(list.locator('option:checked')).toHaveText('Bravo');
      await expect(list.locator('option')).toHaveText(['Bravo', 'Charlie', 'Delta · 30m']);
      await list.selectOption({ label: 'Delta · 30m' });
      await expect(nextNamed(dialog, 'Delta')).toBeVisible();
      await expect(nextNamed(dialog, 'Bravo')).toHaveCount(0);
      await expect(dialog.getByRole('group', { name: 'Starting' })).toContainText('Admin');

      // A stray click outside doesn't lose it.
      await page.mouse.click(5, 300);
      await expectDismissed(page, 'Confirm agenda advancement');
      await page.getByRole('button', { name: 'Next agenda item' }).click();
      await expect(nextNamed(dialog, 'Delta')).toBeVisible();
      await expect(list.locator('option:checked')).toHaveText('Delta · 30m');
      await dialog.getByRole('button', { name: 'Advance' }).click();
      await expect(dialog).not.toBeVisible();

      // It is now just after the item that ended, for everyone.
      await goToAgendaTab(page);
      const order = ['Morning', 'Alpha', 'Delta', 'Bravo', 'Afternoon', 'Charlie'];
      await expect(agendaRows(page)).toContainText(order);
      await expect(agendaRows(page).nth(2)).toContainText('Now');
      await page.reload();
      await expect(agendaRows(page)).toContainText(order);
    });

    test('the button that changes which item starts is below its name, even with no presenters between them', async ({
      page,
    }) => {
      await createMeeting(page);
      await importAgenda(page, importedItems(3));
      await startMeeting(page);

      await page.getByRole('button', { name: 'Next agenda item' }).click();
      const starting = page.getByRole('dialog').getByRole('group', { name: 'Starting' });
      await expect(starting).toContainText('Item 2');
      // Measured together, as the dialog may still be opening.
      const [nameBottom, buttonTop] = await starting.evaluate((row) => [
        row.firstElementChild!.getBoundingClientRect().bottom,
        row.querySelector('select')!.getBoundingClientRect().top,
      ]);
      expect(buttonTop).toBeGreaterThanOrEqual(nameBottom);
    });

    test('the list of what can start has each session on a band across it, its name in line with those of its items', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo');
      await addSession(page, 'Afternoon', 60);
      await addAgendaItem(page, 'Charlie', 'admin', 30);
      await startMeeting(page);

      // Other browsers draw the open list themselves.
      if (!(await page.evaluate(() => CSS.supports('appearance', 'base-select')))) return;
      await page.getByRole('button', { name: 'Next agenda item' }).click();
      const list = page.getByRole('dialog').getByRole('combobox', { name: 'Change what comes next' });
      await list.click();
      await expect(list.locator('legend')).toHaveText(['Afternoon']);
      // Where the text itself starts, inside any padding.
      const starts = await list.evaluate((select) =>
        Array.from(select.querySelectorAll('legend, .tcq-option-name'), (name) => {
          const text = document.createRange();
          text.selectNodeContents(name);
          return { name: name.textContent, left: text.getBoundingClientRect().left };
        }),
      );
      expect(starts.map(({ name }) => name)).toEqual([
        expect.stringContaining('Bravo'),
        'Afternoon',
        expect.stringContaining('Charlie'),
      ]);
      expect(starts[0].left).toBeGreaterThan(0);
      for (const { left } of starts) expect(left).toBeCloseTo(starts[0].left, 1);

      // Some browsers make a legend only as wide as its text, unless told otherwise.
      const [band, row] = await list.evaluate((select) =>
        [select.querySelector('legend')!, select.querySelector('option')!].map((el) => {
          const { left, right } = el.getBoundingClientRect();
          return { left, right };
        }),
      );
      expect(band.left).toBeCloseTo(row.left, 1);
      expect(band.right).toBeCloseTo(row.right, 1);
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
      await expect(queuePanel.getByRole('region', { name: 'Agenda item' })).toContainText('Second Item');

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
      await advanceAgenda(page, 'Initial decision');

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

      // Advance past Second Item, back to First Item.
      await goToQueueTab(page);
      await advanceAgenda(page);
      await expect(page.getByRole('region', { name: 'Agenda item' })).toContainText('First Item');

      // Open the dialog without submitting it, to inspect the textarea.
      await page.getByRole('button', { name: /^(Next agenda item|Conclude meeting)$/ }).click();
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

    test('an item much taller than the others can be dragged to either end of the agenda', async ({ page }) => {
      // So narrow that the name takes several lines.
      await page.setViewportSize({ width: 700, height: 900 });
      await createMeeting(page);
      for (const name of [`Tall ${'and taller '.repeat(70)}`, 'Short']) await addAgendaItem(page, name);
      const row = (name: string) => agendaRows(page).filter({ hasText: name });
      const handle = row('Tall').getByLabel(/^Drag to reorder item/);
      await dragAndDrop(page, handle, row('Short'), undefined, 3);
      await expect(agendaRows(page)).toContainText(['Short', 'Tall']);
      await dragAndDrop(page, handle, row('Short'), undefined, -2);
      await expect(agendaRows(page)).toContainText(['Tall', 'Short']);
    });

    test('an item or session dragged over a much taller row keeps its own size', async ({ page }) => {
      // So narrow that the tall item's name takes several lines.
      await page.setViewportSize({ width: 700, height: 900 });
      await createMeeting(page);
      await addSession(page, 'Block', 60);
      for (const name of ['Short', `Tall ${'and taller '.repeat(30)}`]) await addAgendaItem(page, name);
      const row = (name: string) => agendaRows(page).filter({ hasText: name });
      // A session is dragged by its whole row, and an item by its handle.
      for (const [dragged, handle] of [
        [row('Short'), row('Short').getByLabel(/^Drag to reorder item/)],
        [row('Block'), row('Block')],
      ]) {
        const { width, height } = (await dragged.boundingBox())!;
        // Measured while held over the middle of the tall item, before it's let go.
        await dragAndDrop(
          page,
          handle,
          row('Tall'),
          async () => {
            const held = (await dragged.boundingBox())!;
            expect(held.width).toBeCloseTo(width, 0);
            expect(held.height).toBeCloseTo(height, 0);
          },
          0.5,
        );
      }
    });

    test('chair moves an agenda item by keyboard, hearing it named and where it would go', async ({ page }) => {
      await createMeeting(page);
      for (const name of ['Alpha', 'Bravo', 'Charlie']) await addAgendaItem(page, name);

      // dnd-kit's live region, which reads out the agenda's announcements.
      const announcement = page.locator('[id^="DndLiveRegion"]');
      await page.getByLabel('Drag to reorder item 1', { exact: true }).focus();
      await pickUpByKeyboard(page);
      await expect(announcement).toHaveText('Picked up “Alpha”, 1 of 3.');
      await page.keyboard.press('ArrowDown');
      await expect(announcement).toHaveText('It would go after “Bravo”, 2 of 3.');
      await page.keyboard.press('Space');
      await expect(announcement).toHaveText('Moved “Alpha” after “Bravo”, 2 of 3.');
      await expect(agendaRows(page)).toContainText(['Bravo', 'Alpha', 'Charlie']);
    });

    test('each arrow key moves an item 1 place, even past one much taller than it', async ({ page }) => {
      // So narrow that the tall item's name takes several lines.
      await page.setViewportSize({ width: 700, height: 900 });
      await createMeeting(page);
      for (const name of ['Alpha', 'Bravo', `Tall ${'and taller '.repeat(90)}`, 'Delta', 'Echo']) {
        await addAgendaItem(page, name);
      }
      const announcement = page.locator('[id^="DndLiveRegion"]');
      await page.getByLabel('Drag to reorder item 5', { exact: true }).focus();
      await pickUpByKeyboard(page);
      for (const [key, place] of [
        ['ArrowUp', '4 of 5'],
        ['ArrowUp', '3 of 5'],
        ['ArrowUp', '2 of 5'],
        ['ArrowUp', 'first'],
        ['ArrowDown', '2 of 5'],
        ['ArrowDown', '3 of 5'],
        ['ArrowDown', '4 of 5'],
        ['ArrowUp', '3 of 5'],
      ] as const) {
        await page.keyboard.press(key);
        await expect(announcement).toContainText(`${place}.`);
      }
      await page.keyboard.press('Space');
      await expect(agendaRows(page)).toContainText(['Alpha', 'Bravo', 'Echo', 'Tall', 'Delta']);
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
      await expect(sessionRow).toContainText('30m free of 1h');

      // Drag the session below Bravo so it contains only Charlie afterwards.
      const session = agendaPanel.locator('li', { hasText: 'Block' });
      const bravo = agendaPanel.locator('li', { hasText: 'Bravo' });
      await dragAndDrop(page, session, bravo);

      // After drag: only Charlie sits under Block.
      await expect(agendaPanel.locator('li', { hasText: 'Block' })).toContainText('50m free of 1h');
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
      await expect(agendaPanel.locator('li', { hasText: 'Morning' })).toContainText('45m free of 45m');

      // Open the inline edit form for the session.
      await chooseMenuAction(page, 'Actions for session Morning', 'Edit');
      await page.getByLabel('Session name').fill('Afternoon');
      await page.getByLabel('Session capacity in minutes').fill('90');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      // Name updates, capacity updates.
      await expect(agendaPanel.locator('li', { hasText: 'Afternoon' })).toContainText('1h 30m free of 1h 30m');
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

    test('an import that fails says why beside the form, which keeps the URL', async ({ page }) => {
      // The server would fetch the document from GitHub, so this answers in its
      // place. packages/server/src/routes.test.ts covers what it answers.
      const error = 'Couldn’t read the agenda, as the site answered with status 404. Check the address, and try again.';
      await page.route('**/read-agenda', (route) => route.fulfill({ status: 502, json: { error } }));
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'Import from URL' }).click();

      // Form fields visible
      const urlInput = page.getByLabel('Agenda markdown URL');
      await expect(urlInput).toBeVisible();
      await expect(urlInput).toBeFocused();

      const url = 'https://github.com/tc39/agendas/blob/main/1900/01.md';
      await urlInput.fill(url);
      await page.getByRole('button', { name: 'Import', exact: true }).click();

      await expect(page.getByRole('alert')).toHaveText(error);
      await expect(urlInput).toHaveValue(url);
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

    test('chair chooses what to import from a JSON file, and it appears in the agenda', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      const dialog = await chooseAgendaFile(page, [
        { type: 'topic', name: 'Imported topic', duration: 10 },
        { type: 'topic', name: 'Unwanted topic', duration: 20 },
        { type: 'topic', name: 'Second import', duration: 5 },
      ]);
      await expect(dialog.getByRole('button', { name: 'Add 3 items' })).toBeVisible();
      // Nothing is added until the chair says so.
      await expect(page.getByRole('region', { name: 'Start the agenda', includeHidden: true })).toHaveCount(1);
      await dialog.getByRole('checkbox', { name: 'Unwanted topic' }).uncheck();
      await dialog.getByRole('button', { name: 'Add 2 items' }).click();

      await expect(dialog).not.toBeVisible();
      await expect(agendaRows(page)).toHaveCount(2);
      await expect(agendaRows(page)).toContainText(['Imported topic', 'Second import']);
      await expect(agendaRows(page).first().getByText('10m', { exact: true })).toBeVisible();
    });

    test('importing an agenda again offers what is new, and only that is added', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      const agenda = [
        { type: 'session', name: 'Morning', capacity: 120 },
        { type: 'topic', name: 'Opening', duration: 10 },
        { type: 'topic', name: 'Status update', duration: 15 },
      ];
      await importAgenda(page, agenda);
      await expect(agendaRows(page)).toHaveCount(3);

      const dialog = await chooseAgendaFile(page, [
        ...agenda,
        { type: 'topic', name: 'Late addition', presenters: ['Alice'], duration: 20 },
      ]);
      await expect(dialog).toContainText('1 new item. The other 2 items and 1 session are on your agenda already.');
      const choices = dialog.getByRole('checkbox');
      await expect(choices).toHaveCount(4);
      await expect(choices.first()).toHaveAccessibleName(/^Late addition/);
      await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1);

      await dialog.getByRole('button', { name: 'Add 1 item' }).click();
      await expect(agendaRows(page)).toHaveCount(4);
      await expect(agendaRows(page)).toContainText(['Morning', 'Opening', 'Status update', 'Late addition']);
    });

    test('only the list scrolls when an imported agenda is too long for the dialog', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await importAgenda(page, importedItems(30));

      const dialog = await chooseAgendaFile(page, importedItems(31));
      await expect(dialog.getByRole('checkbox')).toHaveCount(31);
      const scrollsBy = (locator: Locator) => locator.evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(await scrollsBy(dialog.getByRole('group', { name: 'What to add' }))).toBeGreaterThan(0);
      expect(await scrollsBy(dialog)).toBe(0);
    });

    test('chair exports the agenda to a flat JSON file that round-trips', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Seed an agenda by importing a flat document, then export it back out.
      const agenda = [
        { type: 'session', name: 'Morning', capacity: 60 },
        { type: 'topic', name: 'Welcome', duration: 5 },
        { type: 'session', name: 'Afternoon', capacity: 120 },
      ];
      const dialog = await chooseAgendaFile(page, agenda);
      await dialog.getByRole('button', { name: 'Add 1 item and 2 sessions' }).click();

      await expect(agendaRows(page)).toHaveCount(3);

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

      expect(exported).toEqual(agenda);
    });

    test("a completed item's exact duration survives export and re-import", async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Finished item', 'admin', 99);
      await addAgendaItem(page, 'Current item', 'admin');
      await startMeeting(page);
      await advanceAgenda(page);

      // The completed item's realised duration is a fraction of a minute.
      // The export carries it unrounded rather than rounding it to 0 and
      // dropping it.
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
      const dialog = await chooseAgendaFile(page, JSON.parse(exportedText));
      await dialog.getByRole('button', { name: 'Add 2 items' }).click();
      await expect(agendaRows(page)).toContainText(['Finished item', 'Current item']);
      await expect(agendaPanel.getByLabel('Estimate: 0m')).toBeVisible();
    });
  });

  test.describe('Finding a session', () => {
    const contents = (page: Page) => page.getByRole('navigation', { name: 'Contents' });
    const header = (page: Page, name: string) => agendaRows(page).filter({ hasText: name });

    test('the list beside the agenda links to each session, marking the one in view', async ({ page }) => {
      // Short enough that the last sessions can't reach the top.
      await page.setViewportSize({ width: 1280, height: 600 });
      await createMeeting(page);
      await importSessions(page, 5);
      await goToAgendaTab(page);

      await expect(contents(page).getByRole('list', { name: 'Sessions' }).getByRole('link')).toHaveText([
        /Session 1\s*Items 1–4/,
        /Session 2\s*Items 5–8/,
        /Session 3\s*Items 9–12/,
        /Session 4\s*Items 13–16/,
        /Session 5\s*Items 17–20/,
      ]);

      const marked = contents(page).locator('[aria-current="location"]');
      for (const name of ['Session 4', 'Session 5', 'Session 1', 'Session 3']) {
        await contents(page).getByRole('link', { name }).click();
        await expect(header(page, name)).toBeInViewport({ ratio: 1 });
        await expect(marked).toHaveText(new RegExp(name));
        await expect(contents(page)).toBeInViewport({ ratio: 1 });
      }
      await expect(page).toHaveURL(/#agenda\/[^/]+$/);
      await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

      // Scrolling back into a session marks it before its header is in view,
      // but not while only its last item is.
      const scrollTo = (item: string) =>
        agendaRows(page)
          .filter({ hasText: item })
          .evaluate((row) => row.scrollIntoView());
      await scrollTo('Item 8');
      await expect(marked).toHaveText(/Session 3/);
      await scrollTo('Item 5');
      await expect(header(page, 'Session 2')).not.toBeInViewport();
      await expect(marked).toHaveText(/Session 2/);
    });

    test('the list marks the session on the screen, not the one before, whose end is at the top', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 640 });
      await createMeeting(page);
      await importSessions(page, 5);
      await startMeeting(page);
      await advancePastItems(page, 5);

      // The tab opens with the current item, the second session's second, in the middle.
      await goToAgendaTab(page);
      await expect(agendaRows(page).filter({ hasText: 'Item 4' })).toBeInViewport();
      await expect(header(page, 'Session 2')).toBeInViewport({ ratio: 1 });
      await expect(contents(page).locator('[aria-current="location"]')).toHaveText(/Session 2/);
    });

    test('the list says which session the meeting is in', async ({ page }) => {
      await createMeeting(page);
      await importSessions(page, 2);
      await startMeeting(page);
      await goToAgendaTab(page);
      await expect(contents(page).getByRole('link')).toHaveText([/Now: item 1$/, /Items 5–8$/]);
    });

    test('a link to a session opens the Agenda there, rather than at the current item', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 600 });
      await createMeeting(page);
      await importSessions(page, 5);
      await startMeeting(page);
      await goToAgendaTab(page);
      await contents(page).getByRole('link', { name: 'Session 4' }).click();
      const url = page.url();

      await page.goto('about:blank');
      await page.goto(url);
      await expect(header(page, 'Session 4')).toBeInViewport({ ratio: 1 });
      await expect(header(page, 'Session 4')).toBeFocused();
    });

    test('the list shows only where there is room beside the agenda, for 2 sessions or more', async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 720 });
      await createMeeting(page);
      await importSessions(page, 1);
      await goToAgendaTab(page);
      await expect(header(page, 'Session 1')).toBeVisible();
      await expect(contents(page)).toHaveCount(0);

      await addSession(page, 'Afternoon', 60);
      await expect(contents(page)).toBeVisible();
      await page.setViewportSize({ width: 1023, height: 720 });
      await expect(contents(page)).toHaveCount(0);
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
      // viewport.
      for (let i = 2; i <= 6; i++) await advanceAgenda(page);

      // Now shrink the viewport so the assertion meaningfully exercises
      // the scroll behaviour rather than being a no-op.
      await page.setViewportSize({ width: 800, height: 480 });

      // Park the shared scroll container at the very top so the auto-scroll
      // has work to do when the tab is revealed.
      await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 0));

      await goToAgendaTab(page);

      const currentRow = agendaRows(page).filter({ has: page.getByText('Now', { exact: true }) });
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
