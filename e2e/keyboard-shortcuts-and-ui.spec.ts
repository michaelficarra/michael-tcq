import { test, expect, type Page } from './fixtures.js';
import {
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  addAgendaItem,
  addChair,
  startMeeting,
  addQueueEntry,
  entryAction,
  openSecondContext,
  switchUser,
  queueSection,
  chairDock,
  chooseFromQueueMenu,
  createStartedMeeting,
  pointsOfOrder,
  reasonField,
} from './helpers.js';
import { contrast } from './contrast.js';
import { stopClock } from './mocks.js';

test.describe('Keyboard Shortcuts', () => {
  // These tests dispatch keys via `page.locator('body').press(...)` instead of
  // `page.keyboard.press(...)`. In webkit, `keyboard.press` immediately after
  // navigation occasionally lands before the page takes focus, causing the
  // global keydown handler to never see the event. Dispatching on `body`
  // targets the element directly and is deterministic across browsers.

  test('the dialog lists all shortcuts', async ({ page }) => {
    await createMeeting(page);
    await page.locator('body').press('?');

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Each group is listed under its heading, labelled as its buttons and tabs are.
    const groups = {
      Queue: ['New Topic', 'Reply', 'Clarifying Question', 'Point of Order', 'Next speaker', 'Undo next speaker'],
      Display: ['Agenda beside the queue', 'Presentation mode'],
      Navigation: ['Agenda tab', 'Queue tab', 'Log tab', 'Help tab'],
      General: ['This list', 'Preferences'],
    };
    for (const [category, labels] of Object.entries(groups)) {
      await expect(dialog.getByRole('region', { name: category }).getByRole('definition')).toHaveText(labels);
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

  test('pressing 1 to 4 switches to the Agenda, Queue, Log, and Help tabs', async ({ page }) => {
    await createMeeting(page);
    // Meeting creation lands on the Agenda tab, so each key moves to another tab before 1 returns to it.
    for (const [key, tab] of [
      ['2', 'Queue'],
      ['3', 'Log'],
      ['4', 'Help'],
      ['1', 'Agenda'],
    ]) {
      await page.locator('body').press(key);
      await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    }
  });

  test('shortcuts are disabled when typing in a text field', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    // Click "Add item" to show the form
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const nameInput = page.getByLabel('Agenda item name');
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
    await createStartedMeeting(page);

    await page.locator('body').press('n');
    // The entry should appear in the queue, opening in inline edit mode.
    await expect(page.getByLabel('Topic description')).toBeVisible();
    // Cancel so the test cleans up.
    await page.locator('body').press('Escape');
  });

  test('pressing "r" adds a Reply when there is a current topic', async ({ page }) => {
    await createStartedMeeting(page);

    // Establish a current topic by promoting a New Topic to current speaker.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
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
    await createStartedMeeting(page);

    await page.locator('body').press('c');
    await page.getByLabel('Topic description').fill('Why?');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem').first()).toContainText('Clarifying Question');
  });

  test('pressing "p" raises a point of order — even when the queue is closed for non-chairs', async ({ page }) => {
    await createStartedMeeting(page);
    // Close the queue as the chair.
    await chooseFromQueueMenu(page, 'Close queue');
    await expect(chairDock(page).getByRole('button', { name: 'Queue: closed' })).toBeVisible();

    // Switch to a non-chair user. The other entry shortcuts should be blocked
    // but `p` must still work.
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    // `n` is blocked while the queue is closed for non-chairs, so the queue is
    // still empty once the server has dealt with `p`, pressed after it.
    await page.locator('body').press('n');
    await page.locator('body').press('p');
    await expect(reasonField(page)).toBeFocused();
    await reasonField(page).fill('We are off-topic');
    await page.keyboard.press('Enter');
    await expect(pointsOfOrder(page)).toContainText('We are off-topic');
    await expect(page.getByText('The queue is empty.')).toBeVisible();
  });

  test('pressing "s" on the Agenda tab advances the speaker without leaving the tab', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Called from the agenda');
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });

    await goToAgendaTab(page);
    await page.locator('body').press('s');
    // With the queue's only entry called, Next speaker would hand the floor
    // back to the presenter.
    await expect(nextSpeaker).toHaveAccessibleDescription('Back to Admin', { timeout: 10_000 });
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await goToQueueTab(page);
    await expect(queueSection(page, 'Speaking')).toContainText('Called from the agenda');
  });

  test('pressing "n" on the Log tab opens the Queue tab, where the new entry is edited', async ({ page }) => {
    await createStartedMeeting(page);

    await goToLogTab(page);
    await page.locator('body').press('n');
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByLabel('Topic description')).toBeFocused();
  });

  test('pressing "s" as a non-chair does nothing', async ({ page }) => {
    await createStartedMeeting(page);
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', "Bob's topic");
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText("Bob's topic")).toBeVisible();
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');

    // Bob (non-chair) presses `s` — it must not advance. The server handles
    // what it is sent in order, so it has dealt with any advancement by the
    // time it has added the next entry.
    await page.locator('body').press('s');
    await addQueueEntry(page, 'New Topic', "Bob's 2nd topic");
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByText("Bob's topic")).toBeVisible();
  });

  // -- Comma opens Preferences --

  // -- Shortcut toggle persists across reload --

  test('the queue buttons show their keys while shortcuts are enabled', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A topic');

    const controls = page.getByRole('region', { name: 'Queue entry types' });
    const keys = { 'New Topic': 'N', Reply: 'R', 'Clarifying Question': 'C', 'Point of Order': 'P' };
    for (const [name, key] of Object.entries(keys)) {
      const button = controls.getByRole('button', { name, exact: true });
      await expect(button.locator('kbd')).toHaveText(key);
      await expect(button).toHaveAttribute('aria-keyshortcuts', key.toLowerCase());
    }
    const nextSpeaker = page.getByRole('button', { name: 'Next speaker' });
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

// The typist's clock is stopped in each of these, so that the pause that ends
// their typing comes only when the test says so, however slow the computer is.
test.describe('Keyboard Shortcuts after typing in a text field', () => {
  // Its spaces, and its Enter, would press the button that a closing dialog
  // gives the focus back to. Most of its letters are shortcuts: P raises a point
  // of order, R, N, and C add entries, F starts presentation mode, and a comma
  // opens Preferences.
  const REST_OF_SENTENCE = ' profiling, then\n caching ';

  /** Check that nothing on the page came of typing on, then that shortcuts work again after a pause. */
  async function expectNothingThenShortcuts(page: Page) {
    const queue = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    await page.clock.runFor(2000);
    await page.keyboard.press('n');
    await expect(page.getByLabel('Topic description')).toBeFocused();
    // The server deals with what it is sent in order, so anything that the
    // typing did would be on the page by now.
    await expect(queue).toHaveCount(1);
    await expect(pointsOfOrder(page)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
  }

  test('the rest of a topic does nothing when a chair deletes its entry halfway through', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const { context, page: author } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(author);
      await addQueueEntry(author, 'New Topic');
      const field = author.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await entryAction(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first(), 'Delete…');

      await stopClock(author);
      await author.keyboard.type('Could we do some ');
      await page.getByRole('dialog', { name: 'Delete queue entry' }).getByRole('button', { name: 'Delete' }).click();
      await expect(field).toHaveCount(0);
      await author.keyboard.type(REST_OF_SENTENCE);
      await expectNothingThenShortcuts(author);
    } finally {
      await context.close();
    }
  });

  test('the rest of a conclusion does nothing when another chair advances the agenda first', async ({
    page,
    browser,
  }) => {
    const meetingId = await createMeeting(page);
    await addAgendaItem(page, 'Item 1');
    await addAgendaItem(page, 'Item 2');
    const { context, page: otherChair } = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      await addChair(page, 'alice');
      await startMeeting(page);
      const dialogIn = (chair: Page) => chair.getByRole('dialog', { name: 'Confirm agenda advancement' });
      for (const chair of [page, otherChair]) {
        await chairDock(chair).getByRole('button', { name: 'Next agenda item' }).click();
        await expect(dialogIn(chair).getByLabel('Conclusion')).toBeFocused();
      }

      await stopClock(page);
      // Enter starts a new line here, so it doesn't say that the chair has finished.
      await page.keyboard.type('Agreed to do some\n');
      await dialogIn(otherChair).getByRole('button', { name: 'Advance' }).click();
      await expect(dialogIn(page)).toHaveCount(0);
      await page.keyboard.type(REST_OF_SENTENCE);
      await expectNothingThenShortcuts(page);
    } finally {
      await context.close();
    }
  });

  test('the rest of a topic presses nothing when its sheet closes on a phone', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const { context, page: author } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(author);
      await author.setViewportSize({ width: 390, height: 844 });
      // The sheet gives the focus back to the button that opened it.
      const opener = author.getByRole('button', { name: 'New Topic', exact: true });
      await opener.press('Enter');
      const field = author.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await entryAction(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first(), 'Delete…');

      await stopClock(author);
      await author.keyboard.type('Could we do some ');
      await page.getByRole('dialog', { name: 'Delete queue entry' }).getByRole('button', { name: 'Delete' }).click();
      await expect(opener).toBeFocused();
      await author.keyboard.type(REST_OF_SENTENCE);

      // The button works again after a pause, and adds the only entry.
      await author.clock.runFor(2000);
      await opener.press('Space');
      await expect(field).toBeFocused();
      await expect(author.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(1);
      await expect(pointsOfOrder(author)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  for (const [key, entries] of [
    ['Enter', 2],
    ['Escape', 1],
  ] as const) {
    test(`a shortcut works straight after ${key} closes the editor`, async ({ page }) => {
      await createStartedMeeting(page);
      await stopClock(page);
      await page.locator('body').press('n');
      const field = page.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await page.keyboard.type('A topic');
      await page.keyboard.press(key);
      await expect(field).toHaveCount(0);

      await page.keyboard.press('n');
      await expect(field).toBeFocused();
      await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(entries);
    });
  }
});

test.describe('Keyboard Shortcuts outside a meeting', () => {
  // The General group (`?` and `,`) is registered on every authenticated
  // surface, not just the meeting page — but deliberately not on the login
  // page, which has no preferences modal or shortcuts dialogue to open.

  // The number keys select home-page tabs by position, so the Admin tab being
  // admin-only shifts what `2` and `3` do.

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
  async function focusRing(page: Page) {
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
    await createStartedMeeting(page);
    await goToQueueTab(page);

    // New Topic opens the entry's editor with its topic field focused.
    await page
      .getByRole('region', { name: 'Queue entry types' })
      .getByRole('button', { name: 'New Topic', exact: true })
      .click();
    await expect(page.getByLabel('Topic description')).toBeFocused();
    const fieldRing = await focusRing(page);
    expect(fieldRing).toMatchObject({ style: 'solid', width: '2px', offset: '2px' });

    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement!.tagName)).toBe('BUTTON');
    expect(await focusRing(page)).toEqual(fieldRing);
  });

  test('the arrow keys highlight the menu item they move to, and only that one', async ({ page }) => {
    await createMeeting(page);
    await page.getByLabel('Open menu').click();
    const present = page.getByRole('menuitem', { name: 'Present' });
    await expect(present).toBeVisible();

    // Opening the menu focused Share, its first item. Neither item is under
    // the pointer, which is on the menu's button.
    await page.keyboard.press('ArrowDown');
    await expect(present).toBeFocused();
    // A background of its own sets the item apart from the menu, which an item
    // without one matches exactly.
    expect(await contrast(present, 'background')).toBeGreaterThan(1.05);
    expect(await contrast(page.getByRole('menuitem', { name: 'Share' }), 'background')).toBe(1);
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
    await expect(page.getByRole('button', { name: 'Create meeting' })).toBeVisible();
  });

  test('a refused form keeps what was typed, to correct and send again', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const name = page.getByLabel('Agenda item name');

    // A pasted link is one word, and the server refuses a word with more than
    // 500 punctuation marks.
    const link = `https://example.com/slides?${'utm_x=a.b&'.repeat(170)}`;
    await name.fill(link);
    await name.press('Enter');
    await expect(page.getByRole('alert')).toContainText('punctuation marks');
    await expect(name).toHaveValue(link);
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

    await page.getByRole('button', { name: 'Next agenda item' }).click();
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
    await expect(page.getByRole('region', { name: 'Agenda item' })).toContainText('Second Item');
  });
});

test.describe('Real-Time Updates', () => {});

test.describe('User Identity Display', () => {
  test("a person's avatar is shown beside their name, or a stand-in if it doesn't load", async ({ page }) => {
    // Only 1 of the 2 presenters has an avatar to load.
    await page.route('https://github.com/admin.png*', (route) =>
      route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
    );
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Avatar Test Item', ['admin', 'otheruser']);
    await startMeeting(page);

    const item = queueSection(page, 'Agenda item');
    await expect(item).toContainText('Admin');
    await expect(item).toContainText('otheruser');
    const avatars = item.locator('img');
    await expect(avatars).toHaveCount(2);
    await expect(avatars.nth(0)).toHaveAttribute('src', /^https:\/\/github\.com\/admin\.png/);
    await expect(avatars.nth(1)).toHaveAttribute('src', /^data:image\/svg\+xml/);
  });
});
