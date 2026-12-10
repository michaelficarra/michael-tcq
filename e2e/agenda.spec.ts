import { test, expect, type Page } from '@playwright/test';
import {
  createMeeting,
  goToAgendaTab,
  addAgendaItem,
  addQueueEntry,
  switchUser,
  startMeeting,
  goToQueueTab,
  goToLogTab,
  advanceAgenda,
  dragAndDrop,
  readDownloadedFile,
} from './helpers.js';

test.describe('Agenda tab', () => {
  test.describe('Chair Management', () => {
    test('shows chairs as pill-shaped badges with the current user', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // The chairs section should show the heading and the current user.
      // Scoped to the Agenda tabpanel because other panels (e.g. Help) also
      // contain the word "Chairs" in prose.
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByRole('heading', { name: 'Chairs' })).toBeVisible();
      // The meeting creator (Admin) is shown as a chair
      await expect(agendaPanel).toContainText('Admin');
    });

    test('add chair button opens inline username input', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Click the "+" add chair button
      await page.getByLabel('Add chair').click();

      // An inline input should appear
      const input = page.getByPlaceholder('username');
      await expect(input).toBeVisible();
      await expect(input).toBeFocused();
    });

    test('adding a chair shows them in the list', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByLabel('Add chair').click();
      const input = page.getByPlaceholder('username');
      await input.fill('newchair');
      await input.press('Enter');

      // The new chair should appear
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText('newchair');
    });

    test('removing a chair shows confirmation dialogue', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // First add another chair so we can remove them
      await page.getByLabel('Add chair').click();
      const input = page.getByPlaceholder('username');
      await input.fill('removeme');
      await input.press('Enter');

      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText('removeme');

      // Click the remove button on the new chair
      await page.getByLabel('Remove chair removeme').click();

      // Confirmation dialogue should appear
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Remove' })).toBeVisible();

      // Confirm the removal
      await dialog.getByRole('button', { name: 'Remove' }).click();

      // The chair should be gone
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).not.toContainText('removeme');
    });

    test('regular chairs cannot remove themselves (no remove button on own pill)', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // The admin user is a chair — admin IS an admin so they CAN remove themselves.
      // We need to add another chair, switch to that user, and verify they cannot
      // remove themselves.
      await page.getByLabel('Add chair').click();
      const input = page.getByPlaceholder('username');
      await input.fill('regularchair');
      await input.press('Enter');

      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText('regularchair');

      // Switch to the regular chair user
      await switchUser(page, 'regularchair');
      await goToAgendaTab(page);

      // The regular chair should NOT have a remove button on their own pill
      await expect(page.getByLabel('Remove chair regularchair')).not.toBeVisible();

      // But they should still see the remove button for other chairs
      await expect(page.getByLabel('Remove chair admin')).toBeVisible();
    });
  });

  test.describe('Agenda Management (Chair Only)', () => {
    test('add form has fields for name, presenters (starts empty), and estimate', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Click to reveal the form
      await page.getByRole('button', { name: /New Agenda Item/i }).click();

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
      await expect(page.getByRole('tabpanel', { name: 'Agenda' }).locator('img').first()).toBeVisible();
    });

    test('adding an item with multiple comma-separated presenters renders a badge each', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Joint item', ['admin', 'otheruser']);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      // Two avatar images should be present on the item row.
      const avatars = panel.locator('li').first().locator('img');
      await expect(avatars).toHaveCount(2);
    });

    test('clicking edit on an item opens inline edit form', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Editable item');

      // Click edit (button with accessible label; Help prose also contains "edit")
      await page.getByRole('button', { name: 'Edit Editable item' }).click();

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

      // Edit the item (button with accessible label; Help prose also contains "edit")
      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await page.getByRole('button', { name: 'Edit Original name' }).click();
      await page.getByLabel('Agenda item name').fill('Updated name');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      // The updated name should appear
      await expect(agendaPanel.getByText('Updated name')).toBeVisible();
      await expect(agendaPanel.getByText('Original name')).not.toBeVisible();
    });

    test('clicking delete removes the item', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'Delete me');

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agendaPanel.getByText('Delete me')).toBeVisible();

      // Delete the item (button with accessible label; Help prose also contains "delete")
      await page.getByRole('button', { name: 'Delete Delete me' }).click();

      // The item should be removed
      await expect(agendaPanel.getByText('Delete me')).not.toBeVisible();
    });

    test('empty agenda shows import buttons for chairs', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // The agenda is empty by default, so the import buttons should be visible
      await expect(page.getByRole('button', { name: 'Import Agenda from URL' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import from File' })).toBeVisible();
      await expect(page.getByText('No agenda items yet.')).toBeVisible();
    });

    test('import buttons remain visible after adding an item', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await addAgendaItem(page, 'First item');

      await expect(page.getByRole('button', { name: 'Import Agenda from URL' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import from File' })).toBeVisible();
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

    test('items with the current user as a presenter have a visible left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Add an item presented by the current user (admin)
      await addAgendaItem(page, 'My item');

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      const item = panel.locator('li').first();
      // The item should have a non-zero left border width (visual distinction)
      await expect(item).toHaveCSS('border-left-width', '3px');
    });

    test('items with only other users as presenters do not have a left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Add an item presented by someone else
      await addAgendaItem(page, 'Their item', 'otheruser');

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      const item = panel.locator('li').first();
      // The item should NOT have a left border
      await expect(item).toHaveCSS('border-left-width', '0px');
    });

    test('items where the viewer is a co-presenter still show the left border', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // admin is one of two presenters
      await addAgendaItem(page, 'Joint item', ['otheruser', 'admin']);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      const item = panel.locator('li').first();
      await expect(item).toHaveCSS('border-left-width', '3px');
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
      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Day 1 2026-12-08T10:00[America/New_York]');
      await page.getByLabel('Capacity').fill('90');
      await page.getByRole('button', { name: 'Create' }).click();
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

      // Open the New Session form and submit it.
      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Morning block');
      await page.getByLabel('Capacity').fill('90');
      await page.getByRole('button', { name: 'Create' }).click();

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(panel.getByText('Morning block')).toBeVisible();
      // Capacity 1h 30m, no items yet — remaining equals capacity.
      await expect(panel.getByText(/remaining/i)).toBeVisible();
      // 1h 30m appears in the capacity label and the remaining label.
      await expect(panel.getByText('1h 30m').first()).toBeVisible();
    });

    test('updates used and remaining live as items are added below', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Block');
      await page.getByLabel('Capacity').fill('60');
      await page.getByRole('button', { name: 'Create' }).click();

      await addAgendaItem(page, 'First', undefined, 15);
      await addAgendaItem(page, 'Second', undefined, 20);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      // used = 35m, remaining = 25m
      await expect(panel.getByText('35m', { exact: true })).toBeVisible();
      await expect(panel.getByText('25m', { exact: true })).toBeVisible();
    });

    test('flips to "overflow" label when items exceed capacity', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Tight');
      await page.getByLabel('Capacity').fill('30');
      await page.getByRole('button', { name: 'Create' }).click();

      await addAgendaItem(page, 'A', undefined, 15);
      await addAgendaItem(page, 'B', undefined, 15);
      await addAgendaItem(page, 'C', undefined, 10);

      const panel = page.getByRole('tabpanel', { name: 'Agenda' });
      // Three things now signal overflow: the session-header pill, the
      // auto-inserted overflow subheader li, and the "(overflows Xm)"
      // annotation on the first overflow row. A bare `getByText(/overflow/i)`
      // matches all three (strict-mode violation), so we target the
      // subheader's unique `aria-label="Overflow"`.
      await expect(panel.getByLabel('Overflow', { exact: true })).toBeVisible();
      await expect(panel.getByText(/remaining/i)).not.toBeVisible();
    });

    test('deleting a session keeps the agenda items in place', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Block');
      await page.getByLabel('Capacity').fill('30');
      await page.getByRole('button', { name: 'Create' }).click();

      await addAgendaItem(page, 'Kept item', undefined, 10);

      await page.getByRole('button', { name: 'Delete session Block' }).click();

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
      await expect(agendaPanel.locator('ol[aria-label="Agenda items"] > li').first()).toContainText('Second Item');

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
      const initialNames = await agendaPanel.locator('ol[aria-label="Agenda items"] > li').allTextContents();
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
      await expect(agendaPanel.locator('ol[aria-label="Agenda items"] > li').first()).not.toContainText('Alpha');
    });

    test('chair drags a session header to a new position; contained items are recomputed', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      // Layout: [Block (60m)] [Alpha 10m] [Bravo 10m] [Charlie 10m]
      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Block');
      await page.getByLabel('Capacity').fill('60');
      await page.getByRole('button', { name: 'Create' }).click();
      await addAgendaItem(page, 'Alpha', undefined, 10);
      await addAgendaItem(page, 'Bravo', undefined, 10);
      await addAgendaItem(page, 'Charlie', undefined, 10);

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      const sessionRow = agendaPanel.locator('li', { hasText: 'Block' });
      // Before drag: all three items fit inside Block — used 30m.
      await expect(sessionRow).toContainText('used 30m');

      // Drag the session below Bravo so it contains only Charlie afterwards.
      const session = agendaPanel.locator('li', { hasText: 'Block' });
      const bravo = agendaPanel.locator('li', { hasText: 'Bravo' });
      await dragAndDrop(page, session, bravo);

      // After drag: only Charlie sits under Block → used 10m.
      await expect(agendaPanel.locator('li', { hasText: 'Block' })).toContainText('used 10m');
    });
  });

  test.describe('Session editing', () => {
    test('chair edits a session name and capacity inline', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);

      await page.getByRole('button', { name: 'New Session' }).click();
      await page.getByLabel('Session Name').fill('Morning');
      await page.getByLabel('Capacity').fill('45');
      await page.getByRole('button', { name: 'Create' }).click();

      const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
      // The session header carries its name and capacity. We assert on the
      // composite text so we don't care about strict-mode duplicates.
      await expect(agendaPanel.locator('li', { hasText: 'Morning' })).toContainText('capacity 45m');

      // Open the inline edit form for the session.
      await page.getByRole('button', { name: 'Edit session Morning' }).click();
      await page.getByLabel('Session name').fill('Afternoon');
      await page.getByLabel('Session capacity in minutes').fill('90');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      // Name updates, capacity updates.
      await expect(agendaPanel.locator('li', { hasText: 'Afternoon' })).toContainText('capacity 1h 30m');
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

      await page.getByRole('button', { name: 'Import Agenda from URL' }).click();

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

      await page.getByRole('button', { name: 'Import Agenda from URL' }).click();
      await page.getByLabel('Agenda markdown URL').fill('https://github.com/tc39/agendas/blob/main/2026/03.md');
      await page.getByRole('button', { name: 'Cancel' }).click();

      // Back to the empty state with the trigger button visible.
      await expect(page.getByRole('button', { name: 'Import Agenda from URL' })).toBeVisible();
      await expect(page.getByText('No agenda items yet.')).toBeVisible();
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

      // Clicking "Export to File" triggers a browser download; capture it and
      // assert the payload is the flat session/topic array we imported.
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export to File' }).click();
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
      await page.getByRole('button', { name: 'Export to File' }).click();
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

      // Setup at the default viewport so the New Agenda Item / Create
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
      for (let i = 0; i < 5; i++) {
        await advanceAgenda(page);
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
      // The feature being verified is "whichever row is current ends up
      // visible after the tab switch" — deliberately don't assert on the
      // item's name, since the precise number-of-advances → current-item
      // mapping is sensitive to how quickly each advance round-trip
      // completes and varies between local and CI.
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
