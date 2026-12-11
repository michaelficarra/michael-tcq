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
    await expect(dialog.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
  });

  test('the dialog lists all shortcuts', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Each group is listed under its heading, labelled as its buttons and tabs are.
    const groups = {
      Queue: ['New Topic', 'Reply', 'Clarifying Question', 'Point of Order', 'Next Speaker', 'Undo Next Speaker'],
      Display: ['Presentation mode'],
      Navigation: ['Agenda tab', 'Queue tab', 'Log tab', 'Help tab'],
      General: ['This list', 'Preferences'],
    };
    for (const [category, labels] of Object.entries(groups)) {
      const group = dialog.getByRole('region', { name: category });
      for (const label of labels) {
        await expect(group.getByText(label, { exact: true })).toBeVisible();
      }
    }
  });

  test('the dialog ends with a labelled switch that turns shortcuts off and on', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // On by default, and says so in words as well as by its position.
    const toggle = dialog.getByRole('switch', { name: 'Keyboard shortcuts' });
    await expect(toggle).toBeChecked();
    await expect(dialog).toContainText('Keyboard shortcuts: On');

    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(dialog).toContainText('Keyboard shortcuts: Off');

    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(dialog).toContainText('Keyboard shortcuts: On');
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

  test('opening the shortcuts dialog focuses its title, and Tab then reaches the close button', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Opened from the keyboard, so a focused control would be drawn ringed.
    // The title is no control, and draws no ring.
    const title = dialog.getByRole('heading', { name: 'Keyboard shortcuts' });
    await expect(title).toBeFocused();
    await expect(title).toHaveCSS('outline-style', 'none');

    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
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

    // Click "Add item" to show the form
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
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

    // With nobody queued, the floor is already the presenter's, so `s` has
    // nothing to do. We give the action a chance to run if it were going to.
    await expect(page.getByRole('button', { name: 'Next Speaker' })).toBeDisabled();
    await page.locator('body').press('s');
    await page.waitForTimeout(500);
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');

    await addQueueEntry(page, 'New Topic', 'Will be next');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText('Will be next')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next Speaker' })).toBeEnabled({ timeout: 5_000 });

    await page.locator('body').press('s');
    await expect(queueSection(page, 'Speaking')).toContainText('Will be next', { timeout: 10_000 });
  });

  test('pressing "s" on the Agenda tab advances the speaker without leaving the tab', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item', 'admin');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Called from the agenda');
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next Speaker' });
    await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });

    await goToAgendaTab(page);
    await page.locator('body').press('s');
    // With the queue's only entry called, Next Speaker would hand the floor
    // back to the presenter.
    await expect(nextSpeaker).toHaveAccessibleDescription('Back to Admin', { timeout: 10_000 });
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await goToQueueTab(page);
    await expect(queueSection(page, 'Speaking')).toContainText('Called from the agenda');
  });

  test('pressing "n" on the Log tab opens the Queue tab, where the new entry is edited', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item');
    await startMeeting(page);

    await goToLogTab(page);
    await page.locator('body').press('n');
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Topic description')).toBeFocused();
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
    await page.getByRole('dialog').getByRole('switch', { name: 'Keyboard shortcuts' }).click();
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
    const toggle = dialog.getByRole('switch', { name: 'Keyboard shortcuts' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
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
    await expect(dialog.getByText('This list', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Preferences', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Home tab', { exact: true })).toBeVisible();
    await expect(dialog.getByText('New Topic', { exact: true })).toHaveCount(0);
  });

  test('"," opens the preferences modal on the home page', async ({ page }) => {
    await waitForHomePage(page);
    await page.locator('body').press(',');
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  // The number keys select home-page tabs by position, so the Admin tab being
  // admin-only shifts what `2` and `3` do.

  test('1/2/3 select Home/Admin/Help for an admin', async ({ page }) => {
    await waitForHomePage(page);

    await page.locator('body').press('2');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('3');
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');

    await page.locator('body').press('1');
    await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');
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
    await expect(dialog.getByText('Home tab', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Help tab', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Admin tab', { exact: true })).toHaveCount(0);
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

test.describe('Focus indicators', () => {
  /** The outline drawn around whichever element has focus. */
  async function focusRing(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!);
      return {
        style: style.outlineStyle,
        width: style.outlineWidth,
        colour: style.outlineColor,
        offset: style.outlineOffset,
      };
    });
  }

  test('a focused text field and a button reached by Tab draw the same 2px ring', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 1');
    await startMeeting(page);
    await goToQueueTab(page);

    // New Topic opens the entry's editor with its topic field focused.
    await page
      .getByRole('group', { name: 'Queue entry types' })
      .getByRole('button', { name: 'New Topic', exact: true })
      .click();
    await expect(page.getByLabel('Topic description')).toBeFocused();
    const fieldRing = await focusRing(page);
    expect(fieldRing).toMatchObject({ style: 'solid', width: '2px', offset: '2px' });

    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement!.tagName)).toBe('BUTTON');
    expect(await focusRing(page)).toEqual(fieldRing);
  });
});

test.describe('Error Handling', () => {
  test('the page for a non-existent meeting leads home from the logo', async ({ page }) => {
    await page.goto('/meeting/does-not-exist-at-all');
    await expect(
      page.getByRole('heading', { name: 'There’s no meeting called “does-not-exist-at-all”' }),
    ).toBeVisible();

    await page.getByRole('navigation').getByRole('link', { name: 'TCQ' }).click();
    await page.waitForURL('/');
    await expect(page.getByRole('button', { name: 'New meeting' })).toBeVisible();
  });

  test('error banner is not visible when there is no error', async ({ page }) => {
    await createMeeting(page);

    // No error initially — no alert banner should be visible
    await expect(page.getByRole('alert')).not.toBeVisible();
  });

  test('a refused form keeps what was typed, to correct and send again', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const name = page.getByLabel('Agenda Item Name');

    // A name is one line of text, so the server refuses one that makes a heading.
    await name.fill('# Temporal update');
    await name.press('Enter');
    await expect(page.getByRole('alert')).toContainText('not supported');
    await expect(name).toHaveValue('# Temporal update');
    await expect(name).toBeFocused();

    await name.fill('Temporal update');
    await name.press('Enter');
    await expect(name).not.toBeVisible();
    await expect(page.getByRole('list', { name: 'Agenda items' })).toContainText('Temporal update');
  });

  test('a refused dialog stays open, with the reason in it', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'First Item', 'admin');
    await addAgendaItem(page, 'Second Item', 'admin');
    await startMeeting(page);

    await page.getByRole('button', { name: 'Next Agenda Item' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm agenda advancement' });
    const conclusion = dialog.getByLabel('Conclusion (optional)');
    await conclusion.fill('- Stage 2\n- Back in May');
    await dialog.getByRole('button', { name: 'Advance' }).click();

    // Outside the dialog, the reason would be inert, which Playwright's role
    // queries don't notice, and dismissing it would dismiss the dialog too.
    await expect(dialog.getByRole('alert')).toContainText('not supported');
    await expect(conclusion).toHaveValue('- Stage 2\n- Back in May');

    await conclusion.fill('Stage 2, and back in May');
    await dialog.getByRole('button', { name: 'Advance' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole('region', { name: 'Agenda Item' })).toContainText('Second Item');
  });
});

test.describe('Real-Time Updates', () => {
  test('the nav says in words that the meeting is live', async ({ page }) => {
    await createMeeting(page);

    const status = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');
    await expect(status).toHaveText('Live');
  });

  test('the connection status shows the connection count, and says what it counts', async ({ page }) => {
    await createMeeting(page);

    // The tooltip and the screen-reader suffix spell out the number shown in parentheses.
    const label = page.getByTitle('Connected — 1 active participant connection', { exact: true });
    await expect(label.getByText('(1)', { exact: true })).toBeVisible();
    await expect(label).toContainText('— 1 active participant connection');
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
