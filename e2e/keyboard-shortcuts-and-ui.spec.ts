import { test, expect } from '@playwright/test';
import {
  waitForHomePage,
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  addAgendaItem,
  startMeeting,
  addQueueEntry,
  switchUser,
  queueSection,
  chairDock,
  chooseFromQueueMenu,
} from './helpers.js';

test.describe('Keyboard Shortcuts', () => {
  // These tests dispatch keys via `page.locator('body').press(...)` instead of
  // `page.keyboard.press(...)`. In webkit, `keyboard.press` immediately after
  // navigation occasionally lands before the page takes focus, causing the
  // global keydown handler to never see the event. Dispatching on `body`
  // targets the element directly and is deterministic across browsers.

  test('pressing "?" opens the keyboard shortcuts dialog', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Scope to the dialog; Help prose also contains "Keyboard Shortcuts".
    await expect(dialog.getByRole('heading', { name: 'Keyboard Shortcuts' })).toBeVisible();
  });

  test('the dialog lists all shortcuts', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Check that expected shortcuts are listed
    await expect(dialog.getByText('New Topic')).toBeVisible();
    await expect(dialog.getByText('Reply to current topic')).toBeVisible();
    await expect(dialog.getByText('Clarifying Question')).toBeVisible();
    await expect(dialog.getByText('Point of Order')).toBeVisible();
    await expect(dialog.getByText('Next Speaker')).toBeVisible();
    await expect(dialog.getByText('Toggle presentation mode')).toBeVisible();
    await expect(dialog.getByText('Switch to Agenda tab')).toBeVisible();
    await expect(dialog.getByText('Switch to Queue tab')).toBeVisible();
    await expect(dialog.getByText('Switch to Log tab')).toBeVisible();
    await expect(dialog.getByText('Switch to Help tab')).toBeVisible();
  });

  test('the dialog has an enable/disable toggle', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Should have a Disable button (shortcuts are enabled by default)
    const toggleButton = dialog.getByRole('button', { name: 'Disable' });
    await expect(toggleButton).toBeVisible();

    // Click to disable
    await toggleButton.click();
    await expect(dialog.getByRole('button', { name: 'Enable' })).toBeVisible();

    // Click to re-enable
    await dialog.getByRole('button', { name: 'Enable' }).click();
    await expect(dialog.getByRole('button', { name: 'Disable' })).toBeVisible();
  });

  test('pressing Escape closes the shortcuts dialog', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await page.locator('body').press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  // The dialog is now a native modal <dialog>: the platform provides focus
  // trapping, focus restoration, and light dismiss.

  test('opening the shortcuts dialog focuses the close button, not the toggle', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // showModal() honours the close button's autofocus rather than landing on
    // the first focusable element (the enable/disable toggle).
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Disable' })).not.toBeFocused();
  });

  test('clicking outside the shortcuts dialog dismisses it', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await page.mouse.click(8, 300);
    await expect(dialog).not.toBeVisible();
  });

  test('pressing "1" switches to Agenda tab', async ({ page }) => {
    await createMeeting(page);
    // Meeting creation lands on the Agenda tab, so switch away first.
    await goToQueueTab(page);
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('1');
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
  });

  test('pressing "2" switches to Queue tab', async ({ page }) => {
    await createMeeting(page);
    // Meeting creation lands on the Agenda tab — confirm before pressing "2".
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('2');
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
  });

  test('pressing "3" switches to Log tab', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('3');
    await expect(page.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
  });

  test('pressing "4" switches to Help tab', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('4');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
  });

  test('shortcuts are disabled when typing in a text field', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    // Click "New Agenda Item" to show the form
    await page.getByRole('button', { name: /New Agenda Item/i }).click();
    const nameInput = page.getByLabel('Agenda Item Name');
    await nameInput.focus();

    // Pressing "1" while focused on an input should type into the field,
    // not switch tabs
    await page.keyboard.press('1');
    await expect(nameInput).toHaveValue('1');

    // The Queue tab should still not be the active one (we're on Agenda)
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
  });

  // -- Queue-entry shortcuts --

  test('pressing "n" adds a New Topic entry to the queue', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);

    await page.locator('body').press('n');
    // The entry should appear in the queue, opening in inline edit mode.
    await expect(page.getByLabel('Topic description')).toBeVisible();
    // Cancel so the test cleans up.
    await page.locator('body').press('Escape');
  });

  test('pressing "r" adds a Reply when there is a current topic', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);

    // Establish a current topic by promoting a New Topic to current speaker.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('The topic');

    await page.locator('body').press('r');
    await expect(page.getByLabel('Topic description')).toBeVisible();
    // Saving the reply commits it. Inspect the new entry's type badge.
    await page.getByLabel('Topic description').fill('My reply');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem').first()).toContainText('Reply');
  });

  test('pressing "c" adds a Clarifying Question entry', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);

    await page.locator('body').press('c');
    await page.getByLabel('Topic description').fill('Why?');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem').first()).toContainText('Clarifying Question');
  });

  test('pressing "p" adds a Point of Order entry — even when the queue is closed for non-chairs', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);
    // Close the queue as the chair.
    await chooseFromQueueMenu(page, 'Close Queue');
    await expect(chairDock(page).getByRole('button', { name: 'Queue: closed' })).toBeVisible();

    // Switch to a non-chair user. The other entry shortcuts should be blocked
    // but `p` must still work.
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    await page.locator('body').press('n');
    // `n` is blocked while the queue is closed for non-chairs — no edit form.
    await expect(page.getByLabel('Topic description')).not.toBeVisible();

    await page.locator('body').press('p');
    await expect(page.getByLabel('Topic description')).toBeVisible();
    await page.getByLabel('Topic description').fill('We are off-topic');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem').first()).toContainText('Point of Order');
  });

  test('pressing "s" advances the next speaker (chair only)', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item', 'admin');
    await startMeeting(page);
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');

    await expect(page.getByRole('button', { name: 'Next Speaker' })).toBeEnabled({ timeout: 5_000 });
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByText('Nobody speaking yet')).toBeVisible();

    await addQueueEntry(page, 'New Topic', 'Will be next');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText('Will be next')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next Speaker' })).toBeEnabled({ timeout: 5_000 });

    await page.locator('body').press('s');
    await expect(queueSection(page, 'Speaking')).toContainText('Will be next', { timeout: 10_000 });
  });

  test('pressing "s" as a non-chair does nothing', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item', 'admin');
    await startMeeting(page);
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', "Bob's topic");
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText("Bob's topic")).toBeVisible();
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');

    // Bob (non-chair) presses `s` — it must not advance. We give the action a
    // chance to run if it were going to.
    await page.locator('body').press('s');
    await page.waitForTimeout(500);
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText("Bob's topic")).toBeVisible();
  });

  // -- Comma opens Preferences --

  test('pressing "," opens the Preferences modal', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press(',');
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    // Close so cleanup is tidy.
    await page.locator('body').press('Escape');
  });

  // -- Shortcut toggle persists across reload --

  test('the queue buttons show their keys while shortcuts are enabled', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A topic');

    const controls = page.getByRole('group', { name: 'Queue entry types' });
    const keys = { 'New Topic': 'N', Reply: 'R', 'Clarifying Question': 'C', 'Point of Order': 'P' };
    for (const [name, key] of Object.entries(keys)) {
      const button = controls.getByRole('button', { name, exact: true });
      await expect(button.locator('kbd')).toHaveText(key);
      await expect(button).toHaveAttribute('aria-keyshortcuts', key.toLowerCase());
    }
    const nextSpeaker = page.getByRole('button', { name: 'Next Speaker' });
    await expect(nextSpeaker.locator('kbd')).toHaveText('S');
    await expect(nextSpeaker).toHaveAttribute('aria-keyshortcuts', 's');

    // Turning shortcuts off takes the hints with them.
    await page.locator('body').press('?');
    await page.getByRole('dialog').getByRole('button', { name: 'Disable' }).click();
    await page.locator('body').press('Escape');
    await expect(controls.locator('kbd')).toHaveCount(0);
    await expect(nextSpeaker.locator('kbd')).toHaveCount(0);
    await expect(controls.getByRole('button', { name: 'New Topic', exact: true })).not.toHaveAttribute(
      'aria-keyshortcuts',
    );
  });

  test('disabling shortcuts in the dialog persists across a reload', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Disable' }).click();
    await expect(dialog.getByRole('button', { name: 'Enable' })).toBeVisible();
    // Close the dialog.
    await page.locator('body').press('Escape');

    // Reload and verify the toggle survived. The `?` shortcut is itself
    // disabled now (only Escape stays active), so we read the state from the
    // Preferences modal, which mirrors the same toggle.
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Agenda' })).toBeVisible();
    await page.getByLabel('Open menu').click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();
    await expect(prefs.getByLabel('Keyboard shortcuts')).not.toBeChecked();
  });
});

test.describe('Keyboard Shortcuts outside a meeting', () => {
  // The General group (`?` and `,`) is registered on every authenticated
  // surface, not just the meeting page — but deliberately not on the login
  // page, which has no preferences modal or shortcuts dialogue to open.

  test('"?" opens the shortcuts dialogue on the home page', async ({ page }) => {
    await waitForHomePage(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog).toBeVisible();
    // The General group plus the home page's own tab shortcuts — but none of
    // the meeting-specific ones, which don't apply here.
    await expect(dialog.getByRole('cell', { name: 'Toggle shortcuts dialogue' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Toggle preferences dialogue' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Switch to Join Meeting tab' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'New Topic' })).toHaveCount(0);
  });

  test('"," opens the preferences modal on the home page', async ({ page }) => {
    await waitForHomePage(page);
    await page.locator('body').press(',');
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  // The number keys select home-page tabs by position, so the Admin tab being
  // admin-only shifts what `2` and `3` do.

  test('1/2/3 select Join/Admin/Help for an admin', async ({ page }) => {
    await waitForHomePage(page);

    await page.locator('body').press('2');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('3');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('1');
    await expect(page.getByRole('tab', { name: 'Join Meeting' })).toHaveAttribute('aria-selected', 'true');
  });

  test('2 selects Help for a non-admin, and 3 is unbound', async ({ page }) => {
    await waitForHomePage(page);
    await switchUser(page, 'testuser');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveCount(0);

    // Positional: with no Admin tab, the second tab is Help.
    await page.locator('body').press('2');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');

    // There is no third tab, so `3` leaves the selection where it is.
    await page.locator('body').press('3');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
  });

  test('the home-page dialogue lists only the tabs the user actually has', async ({ page }) => {
    await waitForHomePage(page);
    await switchUser(page, 'testuser');
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog.getByRole('cell', { name: 'Switch to Join Meeting tab' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Switch to Help tab' })).toBeVisible();
    await expect(dialog.getByRole('cell', { name: 'Switch to Admin tab' })).toHaveCount(0);
  });

  test('neither shortcut does anything on the login page', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();

    await page.locator('body').press(',');
    await page.locator('body').press('?');

    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('Error Handling', () => {
  test('non-existent meeting shows error page with "Back to home" link', async ({ page }) => {
    await page.goto('/meeting/does-not-exist-at-all');

    await expect(page.getByText('Back to home')).toBeVisible();

    // The link navigates back to the home page
    await page.getByText('Back to home').click();
    await page.waitForURL('/');
    await expect(page.getByRole('heading', { name: 'Join Meeting' })).toBeVisible();
  });

  test('error banner is not visible when there is no error', async ({ page }) => {
    await createMeeting(page);

    // No error initially — no alert banner should be visible
    await expect(page.getByRole('alert')).not.toBeVisible();
  });
});

test.describe('Real-Time Updates', () => {
  test('connection status indicator is visible when connected', async ({ page }) => {
    await createMeeting(page);

    // The connection status indicator shows "Connected" on hover
    const statusDot = page.getByTitle('Connected');
    await expect(statusDot).toBeVisible();
  });

  test('connection status indicator has accessible label', async ({ page }) => {
    await createMeeting(page);

    const statusDot = page.getByTitle('Connected');
    await expect(statusDot).toBeVisible();
    // Verify it's accessible to screen readers. The aria-label mirrors
    // the title/pill copy: "Connected — N active participant connection(s)".
    await expect(statusDot).toHaveAttribute('aria-label', /^Connected — \d+ active participant connection/);
  });
});

test.describe('User Identity Display', () => {
  test('user names are shown with avatars in the meeting', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Avatar Test Item', 'admin');
    await startMeeting(page);

    // The queue panel should show the current agenda item owner with an avatar
    const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
    await expect(queuePanel.locator('img').first()).toBeVisible();
  });

  test('avatars that fail to load show a fallback', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Fallback Test', 'admin');
    await startMeeting(page);

    // Avatar images should be present in the queue panel
    const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
    const firstAvatar = queuePanel.locator('img').first();
    await expect(firstAvatar).toBeVisible();

    // Trigger the error handler by setting an invalid src
    await firstAvatar.evaluate((img: HTMLImageElement) => {
      img.onerror?.(new Event('error'));
    });

    // After the error, the image src should be replaced with a data URI fallback
    await expect(firstAvatar).toHaveAttribute('src', /^data:image\/svg\+xml/);
  });

  test('user badge shows name alongside the avatar', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Badge Name Test', 'admin');
    await startMeeting(page);

    // The "admin" user name should be visible alongside an avatar
    const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
    await expect(queuePanel.getByText('admin').first()).toBeVisible();
    await expect(queuePanel.locator('img').first()).toBeVisible();
  });
});
