import { test, expect, type Page } from './fixtures.js';
import {
  createMeeting,
  goToAgendaTab,
  goToLogTab,
  goToHelpTab,
  goToQueueTab,
  addAgendaItem,
  startMeeting,
  addQueueEntry,
  advanceAgenda,
  queueSection,
  switchUser,
  dragAndDrop,
  drawn,
  deleteEntry,
  interceptSocket,
  leftEdge,
  entryAction,
  openSecondContext,
  chairDock,
  openQueueMenu,
  chooseFromQueueMenu,
  meetingIdOf,
  createStartedMeeting,
  pickUpByKeyboard,
  reasonField,
  joinCrowd,
} from './helpers.js';
import { MAX_QUEUE_TOPIC_LENGTH } from '@tcq/shared';
import { installClipboardMock, getClipboard, stopClock } from './mocks.js';

// ---------------------------------------------------------------------------
// Queue Entry Types
// ---------------------------------------------------------------------------

test.describe('Queue Entry Types', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('with no current topic, Reply is disabled and says why', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'New Topic' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Clarifying Question' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
    const reply = page.getByRole('button', { name: 'Reply', exact: true });
    await expect(reply).toBeDisabled();
    await expect(reply).toHaveAttribute(
      'title',
      'You can reply once a New Topic has been called. For now, add a New Topic or ask a Clarifying Question.',
    );
  });

  test('Point of Order, set apart at the end of the row, is the size of the other entry buttons', async ({ page }) => {
    const row = page.getByRole('region', { name: 'Queue entry types' });
    const newTopic = row.getByRole('button', { name: 'New Topic', exact: true });
    const pointOfOrder = row.getByRole('button', { name: 'Point of Order', exact: true });
    const [topicBox, orderBox] = [(await newTopic.boundingBox())!, (await pointOfOrder.boundingBox())!];
    expect(orderBox.height).toBeCloseTo(topicBox.height, 0);
    expect(orderBox.y).toBeCloseTo(topicBox.y, 0);
    await expect(pointOfOrder).toHaveCSS('font-size', await newTopic.evaluate((el) => getComputedStyle(el).fontSize));
  });

  test('once there is a current topic, Reply is enabled and names it', async ({ page }) => {
    // Advance a New Topic entry to become the current speaker, establishing a topic
    await addQueueEntry(page, 'New Topic', 'My **first** topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    const reply = page.getByRole('button', { name: 'Reply', exact: true });
    await expect(reply).toBeEnabled();
    await expect(reply).toHaveAttribute('title', 'Reply to: My first topic');
  });

  test('entries are ordered by priority: Clarifying Question > Reply > New Topic', async ({ page }) => {
    // Something to reply to.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(page.getByRole('button', { name: 'Reply', exact: true })).toBeEnabled();

    // Add entries in reverse priority order
    await addQueueEntry(page, 'New Topic', 'A new topic');
    await addQueueEntry(page, 'Reply', 'A reply');
    await addQueueEntry(page, 'Clarifying Question', 'A question');

    const items = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    await expect(items).toContainText(['A question', 'A reply', 'A new topic']);
  });
});

// ---------------------------------------------------------------------------
// Entering the Queue
// ---------------------------------------------------------------------------

test.describe('Entering the Queue', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('clicking an entry type button adds an entry to the queue', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Test topic');

    await expect(page.getByText('Test topic')).toBeVisible();
  });

  test('new entries open in edit mode with the default text pre-filled and selected', async ({ page }) => {
    await page.getByRole('button', { name: 'New Topic' }).click();

    // The edit input should be visible, focused, and pre-filled with the
    // default-for-type topic so the author can either type over it or
    // submit it as-is.
    const input = page.getByLabel('Topic description');
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('New Topic');
    // Selected, so that typing replaces it.
    await page.keyboard.type('Mine');
    await expect(input).toHaveValue('Mine');
  });

  // Too long for 1 line of the field, even in a window this wide.
  const LONG_TOPIC =
    'Should null and undefined become the empty string, as Array.prototype.join makes them, ' +
    'or should they throw, as Temporal does when it’s given mixed calendars?';

  test('a long topic can be read in full as it is written, and Enter saves it', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'New Topic' }).click();
    const input = page.getByLabel('Topic description');
    await expect(input).toBeFocused();
    const { height: heightOfOneLine } = (await input.boundingBox())!;

    await page.keyboard.type(LONG_TOPIC);
    const field = (await input.boundingBox())!;
    expect(field.height).toBeGreaterThan(heightOfOneLine);
    expect(
      await input.evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]),
      'how far the field scrolls, across and down',
    ).toEqual([0, 0]);

    // The buttons are below the field, which has the row's whole width.
    const save = (await page.getByRole('button', { name: 'Save', exact: true }).boundingBox())!;
    expect(save.y).toBeGreaterThanOrEqual(field.y + field.height);

    await page.keyboard.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toContainText([LONG_TOPIC]);
  });

  test('text pasted into a topic loses its line breaks, and leaves the caret after it', async ({ page }) => {
    await page.getByRole('button', { name: 'New Topic' }).click();
    const field = page.getByLabel('Topic description');
    await field.fill('Start end');
    await field.evaluate((input: HTMLTextAreaElement) => {
      input.setSelectionRange(6, 6);
      // As pasting it does, but without the clipboard, which needs permission.
      document.execCommand('insertText', false, 'one\r\n\r\ntwo\n');
    });
    await page.keyboard.type('three ');
    await expect(field).toHaveValue('Start one two three end');
  });

  test('at the end of a long queue, the whole editor is in view as it opens and as it grows', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    for (let i = 1; i <= 5; i++) await addQueueEntry(page, 'New Topic', `Topic ${i}`);
    await page.getByRole('button', { name: 'New Topic' }).click();

    const input = page.getByLabel('Topic description');
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const expectInView = async () => {
      for (const part of [input, save]) await expect(part).toBeInViewport({ ratio: 1 });
    };
    await expect(input).toBeFocused();
    await expectInView();
    await page.keyboard.type(LONG_TOPIC.repeat(2));
    await expectInView();
  });

  test('pressing Escape during initial edit removes the entry', async ({ page }) => {
    await page.getByRole('button', { name: 'New Topic' }).click();

    const input = page.getByLabel('Topic description');
    await expect(input).toBeVisible();
    await input.press('Escape');

    // The entry should be removed — queue should be empty.
    await expect(page.getByRole('tabpanel', { name: 'Queue' }).getByText('The queue is empty.')).toBeVisible();
  });

  test('clearing the input and clicking Save removes the entry', async ({ page }) => {
    await page.getByRole('button', { name: 'New Topic' }).click();

    const input = page.getByLabel('Topic description');
    // Clear the pre-filled default text and submit; behaves like cancel.
    await input.fill('');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.getByRole('tabpanel', { name: 'Queue' }).getByText('The queue is empty.')).toBeVisible();
  });

  test('cancelling before the server has answered a save keeps what was saved', async ({ page, browser }) => {
    const { page: author, context } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    const socket = await interceptSocket(author);
    await author.reload();
    await goToQueueTab(author);
    await author.getByRole('button', { name: 'New Topic' }).click();
    const input = author.getByLabel('Topic description');
    await input.fill('Worth keeping');

    // On a slow connection, the editor stays open after Save, so its author
    // may take it that nothing has happened, and close it.
    socket.hold();
    await author.getByRole('button', { name: 'Save', exact: true }).click();
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByText('Worth keeping')).toBeVisible();
    await author.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(input).toBeHidden();
    // Another entry of theirs, which can only arrive after whatever Cancel did.
    await author.keyboard.press('c');
    await expect(queue.getByRole('status', { name: 'Composing topic' })).toBeVisible();

    await expect(queue.getByText('Worth keeping')).toBeVisible();
    socket.release();
    await expect(author.getByRole('list', { name: 'Queued speakers' }).getByText('Worth keeping')).toBeVisible();
    await context.close();
  });

  test('clicking Save keeps the entry with the new topic text', async ({ page }) => {
    await page.getByRole('button', { name: 'New Topic' }).click();

    const input = page.getByLabel('Topic description');
    await input.fill('My custom topic');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // Entry should now be in display mode with the custom text and no
    // lingering typing-indicator.
    await expect(page.getByText('My custom topic')).toBeVisible();
    await expect(input).not.toBeVisible();
    await expect(page.getByRole('status', { name: 'Composing topic' })).toHaveCount(0);
  });

  test('other participants see a typing indicator while the author composes', async ({ page, browser }) => {
    // Author opens the editor (pending entry, default text pre-filled). A
    // second browser context as a different user should render the
    // typing-indicator in place of the topic on the same row. Once the
    // author saves a custom topic, the indicator disappears for the viewer.
    const meetingId = meetingIdOf(page);
    await page.getByRole('button', { name: 'New Topic' }).click();
    // Confirm the editor is open on the author's side before bringing up
    // the viewer; without this we can race the server's queue:added.
    await expect(page.getByLabel('Topic description')).toBeVisible();

    const { context: viewerCtx, page: viewerPage } = await openSecondContext(browser, meetingId, {
      asUser: 'alice',
    });
    try {
      await goToQueueTab(viewerPage);
      const viewerIndicator = viewerPage.getByRole('status', { name: 'Composing topic' });
      await expect(viewerIndicator).toBeVisible();

      // Author finalises with a custom topic. The viewer's indicator goes
      // away and the topic text appears.
      await page.getByLabel('Topic description').fill('Resolved topic');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(viewerIndicator).toHaveCount(0);
      await expect(viewerPage.getByText('Resolved topic')).toBeVisible();
    } finally {
      await viewerCtx.close();
    }
  });

  test('the now card tells whoever is called that it is their turn, until it ends', async ({ page, browser }) => {
    const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
    try {
      await goToQueueTab(author);
      await addQueueEntry(author, 'New Topic', 'From Alice');
      await addQueueEntry(page, 'New Topic', 'From the chair');
      const yourTurn = (viewer: Page) => queueSection(viewer, 'You’re speaking');
      const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });

      await nextSpeaker.click();
      await expect(yourTurn(author)).toContainText('From Alice');
      await expect(queueSection(page, 'Speaking')).toContainText('From Alice');
      await expect(yourTurn(page)).toHaveCount(0);

      // The button waits a moment after each use.
      await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
      await nextSpeaker.click();
      await expect(yourTurn(page)).toContainText('From the chair');
      await expect(queueSection(author, 'Speaking')).toContainText('From the chair');
      await expect(yourTurn(author)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  // The chair's click and the author's typing overlap, so some keys are pressed
  // while the editor is on its way from the queue to the now card. Any that
  // reached the page instead would run as shortcuts: R adds a Reply, and F
  // starts presentation mode.
  test('an author called while typing finishes the sentence in the now card', async ({ page, browser }) => {
    const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
    try {
      await goToQueueTab(author);
      await author.getByRole('button', { name: 'Clarifying Question' }).click();
      const field = author.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await author.keyboard.type('Could we set');
      await Promise.all([
        author.keyboard.type('tle that first, before a reply', { delay: 50 }),
        page.getByRole('button', { name: 'Next speaker' }).click(),
      ]);

      const moved = queueSection(author, 'Speaking').getByLabel('Topic description');
      await expect(moved).toBeFocused();
      await expect(moved).toHaveValue('Could we settle that first, before a reply');
      await expect(moved).toHaveAccessibleDescription(/^You’ve been called\. Finish your Clarifying Question here/);
      await expect(author.getByText('The queue is empty.')).toBeVisible();
      await expect(author.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();

      // Everyone else sees only that a topic is on its way, until it is saved.
      const speaking = queueSection(page, 'Speaking');
      await expect(speaking.getByRole('status', { name: 'Composing topic' })).toBeVisible();
      await expect(speaking).not.toContainText(/Could we/);
      // As its type, but not as a topic that only stands in for theirs.
      await expect(speaking.getByText('Clarifying Question')).toHaveCount(1);
      await author.keyboard.press('Enter');
      for (const viewer of [speaking, queueSection(author, 'Speaking')]) {
        await expect(viewer).toContainText('Could we settle that first, before a reply');
        await expect(viewer.getByRole('status', { name: 'Composing topic' })).toHaveCount(0);
      }
      await expect(field).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  for (const elsewhere of ['on another tab', 'presenting']) {
    test(`an author's unfinished topic returns with their turn, though it ended while they were ${elsewhere}`, async ({
      page,
      browser,
    }) => {
      const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
      try {
        await goToQueueTab(author);
        await author.getByRole('button', { name: 'Clarifying Question' }).click();
        await author.getByLabel('Topic description').fill('Could we settle that');
        const nextSpeaker = page.getByRole('button', { name: 'Next speaker' });
        await nextSpeaker.click();
        await expect(queueSection(author, 'You’re speaking')).toBeVisible();

        if (elsewhere === 'presenting') {
          await queueSection(author, 'Up next').click();
          await author.locator('body').press('f');
          await expect(author.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
        } else {
          await goToAgendaTab(author);
        }

        // The chair ends the turn too early, and gives it back.
        await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
        await nextSpeaker.click();
        await expect(queueSection(page, 'Speaking')).toContainText('Nobody is speaking.');
        await drawn(author);
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(queueSection(page, 'Speaking')).toContainText('alice');

        if (elsewhere === 'presenting') await author.locator('body').press('f');
        else await goToQueueTab(author);
        await expect(queueSection(author, 'You’re speaking').getByLabel('Topic description')).toHaveValue(
          'Could we settle that',
        );
      } finally {
        await context.close();
      }
    });
  }

  // As with the meeting open on a computer and a phone, where the editor is in
  // a sheet that any tap outside would cancel.
  test('a new entry is written only in the window that added it, whatever others its author has open', async ({
    page,
    browser,
  }) => {
    const meetingId = meetingIdOf(page);
    const author = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    const phone = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      await phone.page.setViewportSize({ width: 390, height: 844 });
      for (const window of [author.page, phone.page]) await goToQueueTab(window);
      await author.page.getByRole('button', { name: 'Clarifying Question' }).click();
      const field = author.page.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await author.page.keyboard.type('Could we settle that first');

      const composing = (window: Page) => window.getByRole('status', { name: 'Composing topic' });
      const expectOnlyComposing = async () => {
        await expect(composing(phone.page)).toBeVisible();
        await expect(phone.page.getByRole('dialog')).toHaveCount(0);
        await expect(phone.page.getByLabel('Topic description')).toHaveCount(0);
      };
      await expectOnlyComposing();

      // Nor does the editor open there once the entry is called.
      await page.getByRole('button', { name: 'Next speaker' }).click();
      await expect(queueSection(phone.page, 'You’re speaking')).toBeVisible();
      await expectOnlyComposing();
      await expect(field).toHaveValue('Could we settle that first');

      // Unless they choose to finish it there.
      await phone.page.getByRole('button', { name: 'Edit your topic' }).click();
      await phone.page.getByLabel('Topic description').fill('Could we settle that now');
      await phone.page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(queueSection(phone.page, 'You’re speaking')).toContainText('Could we settle that now');

      // They have more to say where they began.
      await field.press('Enter');
      for (const window of [author.page, phone.page]) {
        await expect(queueSection(window, 'You’re speaking')).toContainText('Could we settle that first');
        await expect(composing(window)).toHaveCount(0);
      }
    } finally {
      await author.context.close();
      await phone.context.close();
    }
  });

  test('refreshing the page opens the editor of a new entry again, in that window alone', async ({ page, browser }) => {
    const meetingId = meetingIdOf(page);
    const author = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    const elsewhere = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      for (const window of [author.page, elsewhere.page]) await goToQueueTab(window);
      await author.page.getByRole('button', { name: 'Clarifying Question' }).click();
      const field = author.page.getByLabel('Topic description');
      await expect(field).toBeFocused();

      const expectReopened = async () => {
        await Promise.all([author.page.reload(), elsewhere.page.reload()]);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('Clarifying Question');
        await expect(elsewhere.page.getByRole('status', { name: 'Composing topic' })).toBeVisible();
        await expect(elsewhere.page.getByLabel('Topic description')).toHaveCount(0);
      };
      await expectReopened();

      // It is in the now card once the entry has been called.
      await page.getByRole('button', { name: 'Next speaker' }).click();
      const speaking = queueSection(author.page, 'You’re speaking');
      await expect(speaking.getByLabel('Topic description')).toBeVisible();
      await expectReopened();

      // The topic is still selected, to type over.
      await author.page.keyboard.type('Could we settle that first');
      await author.page.keyboard.press('Enter');
      await expect(speaking).toContainText('Could we settle that first');
      await author.page.reload();
      await expect(speaking).toContainText('Could we settle that first');
      await expect(field).toHaveCount(0);
    } finally {
      await author.context.close();
      await elsewhere.context.close();
    }
  });

  test('an author called while editing a saved entry finishes in the now card, and others see it as it was saved', async ({
    page,
    browser,
  }) => {
    const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
    try {
      await goToQueueTab(author);
      await addQueueEntry(author, 'New Topic', 'As first saved');
      const row = author.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await entryAction(row.filter({ hasText: 'As first saved' }), 'Edit');
      await author.keyboard.type('Reworded');
      await page.getByRole('button', { name: 'Next speaker' }).click();

      const moved = queueSection(author, 'Speaking').getByLabel('Topic description');
      await expect(moved).toBeFocused();
      await author.keyboard.type(' for clarity');
      await expect(moved).toHaveValue('Reworded for clarity');

      const speaking = queueSection(page, 'Speaking');
      await expect(speaking).toContainText('As first saved');
      await expect(speaking.getByRole('status', { name: 'Composing topic' })).toHaveCount(0);
      await author.keyboard.press('Enter');
      await expect(speaking).toContainText('Reworded for clarity');
      await expect(moved).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Queue Display
// ---------------------------------------------------------------------------

test.describe('Queue Display', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('each entry shows position number, topic text, and speaker name', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Display test');

    const item = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first();
    // Position number
    await expect(item).toContainText('1');
    // Topic text
    await expect(item).toContainText('Display test');
    // Speaker name (default mock user is "Admin")
    await expect(item).toContainText('Admin');
  });

  test('entries are grouped under a header for each type, numbered continuously', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Topic A');
    await addQueueEntry(page, 'New Topic', 'Topic B');
    await addQueueEntry(page, 'Clarifying Question', 'Question A');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    await expect(list.locator('[data-queue-group]')).toHaveText(['Clarifying Questions · 1', 'New Topics · 2']);
    // The headers are hidden from assistive technology, so each row names
    // its type for screen readers.
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText(/1\s*Clarifying Question: Question A/);
    await expect(rows.nth(1)).toContainText(/2\s*New Topic: Topic A/);
    await expect(rows.nth(2)).toContainText(/3\s*New Topic: Topic B/);
    await expect(queueSection(page, 'Speaker queue')).toContainText('3 entries');
  });

  test('each user’s own entries are marked at their left edge', async ({ page }) => {
    const row = (topic: string) =>
      page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').filter({ hasText: topic });

    await addQueueEntry(page, 'New Topic', 'From admin');
    expect(await leftEdge(row('From admin'))).not.toBeNull();
    await switchUser(page, 'bob');
    await addQueueEntry(page, 'New Topic', 'From bob');
    expect(await leftEdge(row('From bob'))).not.toBeNull();
    expect(await leftEdge(row('From admin'))).toBeNull();
  });

  test("chairs find Edit and Delete… in an entry's actions menu", async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Editable entry');

    const item = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first();
    await item.getByRole('button', { name: 'Actions for: Editable entry' }).click();
    const menu = item.getByRole('menu', { name: 'Actions for: Editable entry' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Edit', 'Delete…']);
  });

  test('Delete… asks first, and deletes the entry only once that is confirmed', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Worth keeping');

    const entries = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    const actions = page.getByRole('button', { name: 'Actions for: Worth keeping' });
    const dialog = page.getByRole('dialog', { name: 'Delete queue entry' });

    await entryAction(entries.first(), 'Delete…');
    await expect(dialog).toContainText('Delete your entry, “Worth keeping”?');
    await expect(dialog.getByRole('heading', { name: 'Delete queue entry' })).toBeFocused();
    // Focus starts on the title, so this deletes nothing.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // The menu item that opened the dialog closed with the menu.
    await expect(actions).toBeFocused();

    // As the server has it, which a delete sent by mistake would have changed.
    await page.reload();
    await expect(entries).toHaveText([/Worth keeping/]);

    await deleteEntry(entries.first());
    await expect(page.getByRole('tabpanel', { name: 'Queue' }).getByText('The queue is empty.')).toBeVisible();
  });

  test('"Next speaker" advances the first queue entry to current speaker', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Speaker topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    // The speaking section should show the speaker's topic
    const speaking = queueSection(page, 'Speaking');
    await expect(speaking).toContainText('Speaker topic');
    await expect(speaking).toContainText('Admin');

    // Queue should now be empty
    await expect(page.getByText('The queue is empty.')).toBeVisible();
  });

  test('Next speaker waits a moment whenever someone different comes to the front', async ({ browser, page }) => {
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    const speaking = queueSection(page, 'Speaking');
    await addQueueEntry(page, 'New Topic', 'First topic');
    await addQueueEntry(page, 'New Topic', 'Second topic');

    // Calling the first topic brings the second to the front. The button
    // stays disabled well past the debounce that follows every press.
    await nextSpeaker.click();
    await expect(speaking).toContainText('First topic');
    await page.waitForTimeout(600);
    await expect(nextSpeaker).toBeDisabled();
    await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });

    const meetingId = meetingIdOf(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      // Bob's Clarifying Question goes ahead of the waiting topic, the moment
      // they start writing it.
      await goToQueueTab(second.page);
      await second.page
        .getByRole('region', { name: 'Queue entry types' })
        .getByRole('button', { name: 'Clarifying Question', exact: true })
        .click();
      await expect(nextSpeaker).toHaveAccessibleDescription(/^Up next: bob/i);
      await expect(nextSpeaker).toBeDisabled();
      // `s` waits with the button: had it called Bob, they would be speaking
      // once the button comes back.
      await page.locator('body').press('s');
      await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
      await expect(speaking).toContainText('First topic');

      await nextSpeaker.click();
      await expect(speaking).toContainText(/bob/i);
    } finally {
      await second.context.close();
    }
  });

  test('Next speaker waits a moment when someone joins just as it would hand the floor back', async ({
    browser,
    page,
  }) => {
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await addQueueEntry(page, 'New Topic', 'Only topic');
    await nextSpeaker.click();
    await expect(nextSpeaker).toHaveAccessibleDescription('Back to Admin');
    await expect(nextSpeaker).toBeEnabled();

    const meetingId = meetingIdOf(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      // A chair handing the floor back to the presenter as Bob joins would
      // call Bob instead, so the button waits until the chair can see that.
      await goToQueueTab(second.page);
      await second.page
        .getByRole('region', { name: 'Queue entry types' })
        .getByRole('button', { name: 'New Topic', exact: true })
        .click();
      await expect(nextSpeaker).toHaveAccessibleDescription(/^Up next: bob/i);
      await expect(nextSpeaker).toBeDisabled();
      await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
    } finally {
      await second.context.close();
    }
  });

  test('Conclude meeting waits a moment when someone different comes to the front', async ({ browser, page }) => {
    await addQueueEntry(page, 'New Topic', 'Waiting topic');
    const step = chairDock(page).getByRole('button', { name: 'Conclude meeting' });
    await expect(step).toBeEnabled();

    const meetingId = meetingIdOf(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      // Bob's Clarifying Question goes ahead of the waiting topic, just as the
      // chair reaches to end the meeting.
      await goToQueueTab(second.page);
      await second.page
        .getByRole('region', { name: 'Queue entry types' })
        .getByRole('button', { name: 'Clarifying Question', exact: true })
        .click();
      await expect(chairDock(page).getByRole('button', { name: 'Next speaker' })).toHaveAccessibleDescription(
        /^Up next: bob/i,
      );
      await expect(step).toBeDisabled();
      await expect(step).toBeEnabled({ timeout: 5_000 });

      // The dialog it opens shows the queue as it stands.
      await step.click();
      const dialog = page.getByRole('dialog', { name: 'Confirm agenda advancement' });
      await expect(dialog).toContainText('This clears 2 entries');
      await expect(dialog.getByRole('button', { name: 'Conclude meeting' })).toBeEnabled();
    } finally {
      await second.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// A participant's own entries
// ---------------------------------------------------------------------------

test.describe("A Participant's Own Entries", () => {
  test("participants can edit and delete their own entries, and not anyone else's", async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', "The chair's topic");
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(bob.page);
      await addQueueEntry(bob.page, 'New Topic', 'First draft');
      const entriesOn = (at: Page) => at.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await expect(entriesOn(bob.page)).toContainText(["The chair's topic", 'First draft']);
      await expect(
        entriesOn(bob.page)
          .first()
          .getByRole('button', { name: /^Actions for: / }),
      ).toHaveCount(0);

      await entryAction(entriesOn(bob.page).filter({ hasText: 'First draft' }), 'Edit');
      await bob.page.getByLabel('Topic description').fill('Second thoughts');
      await bob.page.getByRole('button', { name: 'Save', exact: true }).click();
      for (const at of [bob.page, page]) await expect(entriesOn(at).last()).toContainText('Second thoughts');

      await deleteEntry(entriesOn(bob.page).filter({ hasText: 'Second thoughts' }));
      for (const at of [bob.page, page]) {
        await expect(entriesOn(at)).toHaveCount(1);
        await expect(entriesOn(at)).toContainText("The chair's topic");
      }
    } finally {
      await bob.context.close();
    }
  });

  test("chairs can edit and delete anyone's entry", async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(bob.page);
      await addQueueEntry(bob.page, 'New Topic', "Bob's wording");
      const entriesOn = (at: Page) => at.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');

      await entryAction(entriesOn(page).filter({ hasText: "Bob's wording" }), 'Edit');
      const input = page.getByLabel('Topic description');
      await expect(input).toHaveValue("Bob's wording");
      await input.fill("The chair's wording");
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      for (const at of [page, bob.page]) await expect(entriesOn(at)).toHaveText([/The chair's wording/]);

      await deleteEntry(entriesOn(page).first());
      for (const at of [page, bob.page]) await expect(entriesOn(at)).toHaveCount(0);
    } finally {
      await bob.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// EOM Entries
// ---------------------------------------------------------------------------

test.describe('EOM Entries', () => {
  // Installed before createStartedMeeting navigates; see "Copy queue confirmation".
  test.beforeEach(async ({ page }) => {
    await installClipboardMock(page);
    await createStartedMeeting(page);
  });

  test('an EOM marker is shown as a pill, and editing it away makes the entry ordinary', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', '+1 <EOM>');

    const item = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first();
    await expect(item.getByTitle(/end of message/i)).toBeVisible();
    await expect(item.getByText('+1', { exact: true })).toBeVisible();
    await expect(item).not.toContainText('<EOM>');

    // The editor shows the marker as text; deleting it clears EOM.
    await entryAction(item, 'Edit');
    const input = page.getByLabel('Topic description');
    await expect(input).toHaveValue('+1 (EOM)');
    await input.fill('+1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(input).not.toBeVisible();
    await expect(item.getByTitle(/end of message/i)).toHaveCount(0);
  });

  test('Copy queue writes the EOM marker back into the text', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', '<end> +1 support </end>');
    await expect(queueSection(page, 'Speaker queue').getByTitle(/end of message/i)).toBeVisible();

    await chooseFromQueueMenu(page, 'Copy queue');
    await expect
      .poll(() => getClipboard(page))
      .toEqual([expect.stringMatching(/^New Topic: \+1 support \(EOM\) \(.+\)$/)]);
  });

  test("others can +1 an EOM entry and withdraw it, and editing the entry's text clears its +1s", async ({
    browser,
    page,
  }) => {
    await addQueueEntry(page, 'New Topic', 'Support <EOM>');
    const meetingId = meetingIdOf(page);
    const item = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first();
    const supporters = item.getByRole('group', { name: '+1s' });

    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const plusOne = second.page.getByRole('button', { name: '+1 entry: Support' });
      await expect(plusOne).toHaveAttribute('aria-pressed', 'false');
      await plusOne.click();
      await expect(plusOne).toHaveAttribute('aria-pressed', 'true');

      // The author sees the supporter's avatar, named on hover, but can't +1 their own entry.
      await expect(supporters.getByRole('img')).toHaveAttribute('title', /\(@bob · github\)$/);
      await expect(item.getByRole('button', { name: /^\+1 entry/ })).toHaveCount(0);

      await plusOne.click();
      await expect(plusOne).toHaveAttribute('aria-pressed', 'false');
      await expect(supporters).toHaveCount(0);

      await plusOne.click();
      await expect(supporters.getByRole('img')).toHaveCount(1);
      await entryAction(item, 'Edit');
      await page.getByLabel('Topic description').fill('Strong support (EOM)');
      await page.getByRole('button', { name: 'Save', exact: true }).click();

      await expect(item.getByText('Strong support', { exact: true })).toBeVisible();
      await expect(supporters).toHaveCount(0);
      await expect(second.page.getByRole('button', { name: '+1 entry: Strong support' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    } finally {
      await second.context.close();
    }
  });

  test('pressing the +1s lists everyone who gave one, scrolling past about 8', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Support <EOM>');
    const crowd = await joinCrowd(page, meetingIdOf(page), [
      'ljharb',
      ...Array.from({ length: 11 }, (_, i) => `supporter${i + 1}`),
    ]);
    try {
      const id = crowd.state.queue.orderedIds[0];
      for (const socket of crowd.sockets) socket.emit('queue:support', { id, supported: true });

      const stack = queueSection(page, 'Speaker queue').getByRole('group', { name: '+1s' });
      // "and 8 more" is underlined while the faces are hovered too, as they
      // are pressed with it, and always in the high contrast themes.
      const more = stack.getByText('and 8 more');
      await page.mouse.move(0, 0);
      await expect(more).toHaveCSS('text-decoration-line', 'none');
      await stack.getByRole('img').first().hover();
      await expect(more).toHaveCSS('text-decoration-line', 'underline');
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.documentElement.classList.add('high-contrast'));
      await expect(more).toHaveCSS('text-decoration-line', 'underline');
      await page.evaluate(() => document.documentElement.classList.remove('high-contrast'));

      await more.click();
      const list = stack.getByRole('list', { name: '+1s' });
      const lines = list.getByRole('listitem');
      await expect(lines).toHaveCount(12);
      // Each line has the participant's organisation too.
      await expect(lines.filter({ hasText: 'Jordan Harband' })).toHaveText('Jordan Harband (@socketdev @tc39)');

      // 8 lines show, and half of the next, which says that there are more.
      await expect(lines.nth(7)).toBeInViewport({ ratio: 1 });
      await expect(lines.nth(8)).toBeInViewport();
      await expect(lines.nth(8)).not.toBeInViewport({ ratio: 1 });
      await expect(lines.last()).not.toBeInViewport();
      await list.hover();
      await page.mouse.wheel(0, 500);
      await expect(lines.last()).toBeInViewport({ ratio: 1 });

      // It goes once the pointer has left both it and the faces, as a tooltip does.
      const button = stack.getByRole('button');
      await page.mouse.move(0, 0);
      await expect(list).toBeHidden();
      await expect(button).toHaveAttribute('aria-expanded', 'false');

      // And on a click, as nothing in it can be pressed.
      await button.click();
      await list.click();
      await expect(list).toBeHidden();

      // Brought into the list from the keyboard, the focus keeps it, wherever
      // the pointer goes, until Esc, which gives the focus back.
      await button.focus();
      await page.keyboard.press('Enter');
      // The list joins the Tab order once it has been drawn and found to
      // scroll, a frame after it opens, which nobody types quickly enough to beat.
      await drawn(page);
      await page.keyboard.press('Tab');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(1000);
      await expect(list).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(list).toBeHidden();
      await expect(button).toBeFocused();
    } finally {
      crowd.close();
    }
  });

  test('a called EOM entry is a message, not a speaker', async ({ browser, page }) => {
    await addQueueEntry(page, 'New Topic', 'Support <EOM>');
    await addQueueEntry(page, 'New Topic', 'A point to discuss');
    const meetingId = meetingIdOf(page);

    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const nextSpeaker = page.getByRole('button', { name: 'Next speaker' });
      await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
      await nextSpeaker.click();

      // The chair who called it is its author.
      const own = queueSection(page, 'Your message');
      const others = queueSection(second.page, 'Message from');
      const clock = /^\d+:\d\d$/;
      for (const message of [own, others]) {
        await expect(message).toContainText('Support');
        await expect(message.getByText(clock)).toHaveCount(0);
      }

      // Nor does the line above the other tabs time it.
      await goToAgendaTab(second.page);
      await expect(others.getByText('EOM', { exact: true })).toBeVisible();
      await expect(others.getByText(clock)).toHaveCount(0);

      // The next entry isn't EOM, so its author is speaking.
      await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
      await nextSpeaker.click();
      await expect(queueSection(page, 'You’re speaking').getByText(clock)).toBeVisible();
      await expect(queueSection(second.page, 'Speaking').getByText(clock)).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test("an EOM entry's +1s follow it onto the now card and into the Log", async ({ browser, page }) => {
    await addQueueEntry(page, 'New Topic', 'Support <EOM>');
    const meetingId = meetingIdOf(page);

    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await second.page.getByRole('button', { name: '+1 entry: Support' }).click();
      const queued = queueSection(page, 'Speaker queue').getByRole('group', { name: '+1s' });
      await expect(queued.getByRole('img')).toHaveCount(1);
    } finally {
      await second.context.close();
    }

    await expect(page.getByRole('button', { name: 'Next speaker' })).toBeEnabled({ timeout: 5_000 });
    await page.getByRole('button', { name: 'Next speaker' }).click();
    const message = queueSection(page, 'Your message');
    await expect(message.getByRole('group', { name: '+1s' }).getByRole('img')).toHaveAttribute(
      'title',
      /\(@bob · github\)$/,
    );
    await expect(message.getByRole('button', { name: /^\+1 entry/ })).toHaveCount(0);

    await goToLogTab(page);
    await expect(
      page.getByRole('tabpanel', { name: 'Log' }).getByRole('group', { name: '+1s' }).getByRole('img'),
    ).toHaveAttribute('title', /\(@bob · github\)$/);
  });
});

// ---------------------------------------------------------------------------
// Changing an Entry's Type
// ---------------------------------------------------------------------------

test.describe("Changing an Entry's Type", () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });
});

// ---------------------------------------------------------------------------
// Copy and Restore Queue
// ---------------------------------------------------------------------------

test.describe('Copy and Restore Queue', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('"Copy queue" is available once the queue has entries', async ({ page }) => {
    // Disabled while the queue is empty, saying why.
    let item = (await openQueueMenu(page)).getByRole('menuitem', { name: 'Copy queue' });
    await expect(item).toBeDisabled();
    await expect(item).toHaveAttribute('title', 'The queue is empty.');
    await page.keyboard.press('Escape');

    await addQueueEntry(page, 'New Topic', 'Copy test');

    item = (await openQueueMenu(page)).getByRole('menuitem', { name: 'Copy queue' });
    await expect(item).toBeEnabled();
  });

  test('"Restore queue" opens a focused textarea for pasting entries, which Cancel closes', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');

    const textarea = page.getByLabel(/Queue entries/);
    await expect(textarea).toBeFocused();
    await queueSection(page, 'Speaker queue').getByRole('button', { name: 'Cancel' }).click();
    await expect(textarea).not.toBeVisible();
  });

  test('restoring queue entries from pasted text', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');

    const textarea = page.getByLabel(/Queue entries/);
    await textarea.fill('New Topic: Restored topic\nClarifying Question: Restored question');
    await page.getByRole('button', { name: 'Restore queue' }).click();

    // Entries should appear in the queue (ordered by priority)
    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem')).toHaveCount(2);
    // Clarifying Question has higher priority, should be first
    await expect(queue.getByRole('listitem').nth(0)).toContainText('Restored question');
    await expect(queue.getByRole('listitem').nth(1)).toContainText('Restored topic');
  });

  test('restoring entries on behalf of their authors closes the paste once accepted', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');

    await page.getByLabel(/Queue entries/).fill('New Topic: Theirs (littledan)\nNew Topic: Mine');
    await page.getByRole('button', { name: 'Restore queue' }).click();

    const queue = page.getByRole('list', { name: 'Queued speakers' });
    await expect(queue.getByRole('listitem')).toHaveCount(2);
    await expect(queue.getByRole('listitem').nth(0)).toContainText('Theirs');
    await expect(queue.getByRole('listitem').nth(0)).toContainText('Daniel Ehrenberg');
    await expect(page.getByLabel(/Queue entries/)).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Copy queue — clipboard contents + confirmation feedback
// ---------------------------------------------------------------------------

test.describe('Copy queue confirmation', () => {
  // The clipboard mock is an addInitScript, so it must be installed *before*
  // the page navigates in createStartedMeeting — otherwise navigator.clipboard
  // isn't stubbed on the loaded page and the write never resolves.
  test.beforeEach(async ({ page }) => {
    await installClipboardMock(page);
    await createStartedMeeting(page);
  });

  test('"Copy queue" copies the queue text and shows a self-dismissing confirmation', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Copy test');
    await stopClock(page);

    // The menu closes as the item is chosen; the confirmation outlives it,
    // shown above the menu's button.
    await chooseFromQueueMenu(page, 'Copy queue');
    await expect(page.getByText('Copied')).toBeVisible();
    // One entry per line, "Type: topic (username)".
    expect(await getClipboard(page)).toEqual([expect.stringMatching(/^New Topic: Copy test \(.+\)$/)]);

    // The confirmation disappears on its own, with no dismissal action.
    await page.clock.runFor(2000);
    await expect(page.getByText('Copied')).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// Current Speaker and Topic
// ---------------------------------------------------------------------------

test.describe('Current Speaker and Topic', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('shows "Nobody is speaking." when current speaker is cleared', async ({ page }) => {
    // Call someone, then end their turn with nobody left to call.
    await addQueueEntry(page, 'New Topic', 'The only topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('The only topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    await expect(page.getByText('Nobody is speaking.')).toBeVisible();
  });

  test('current topic is shown in a dedicated section when a reply is speaking', async ({ page }) => {
    // Set up a topic
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    // Now add a reply and advance to it
    await addQueueEntry(page, 'Reply', 'My reply');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    // The Topic section should be visible with the original topic
    const topic = queueSection(page, 'Topic');
    await expect(topic).toBeVisible();
    await expect(topic).toContainText('The topic');

    // The Speaking section should show the reply
    const speaking = queueSection(page, 'Speaking');
    await expect(speaking).toContainText('My reply');
  });

  test("the current speaker is labelled as a presenter, and with their entry type unless it's a new topic", async ({
    browser,
    page,
  }) => {
    // Admin presents the item, so every turn of theirs is labelled as a
    // presenter's, starting with the opening one.
    const speaking = queueSection(page, 'Speaking');
    const presenter = speaking.getByText('Presenter', { exact: true });
    await expect(presenter).toBeVisible();

    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).toContainText('The topic');
    await expect(presenter).toBeVisible();
    await expect(speaking.getByText('New Topic', { exact: true })).toHaveCount(0);

    await addQueueEntry(page, 'Reply', 'My reply');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).toContainText('My reply');
    await expect(presenter).toBeVisible();
    await expect(speaking.getByText('Reply', { exact: true })).toBeVisible();

    // Bob isn't presenting.
    const meetingId = meetingIdOf(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await addQueueEntry(second.page, 'Reply', 'Another reply');
    } finally {
      await second.context.close();
    }
    await expect(page.getByRole('list', { name: 'Queued speakers' })).toContainText('Another reply');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).toContainText('Another reply');
    await expect(speaking.getByText('Reply', { exact: true })).toBeVisible();
    await expect(presenter).toHaveCount(0);
  });

  test('Up next names the head of the queue and follows it as speakers advance', async ({ page }) => {
    const upNext = queueSection(page, 'Up next');
    await expect(upNext).toContainText('Nobody is in the queue.');

    await addQueueEntry(page, 'New Topic', 'Later topic');
    await expect(upNext).toContainText('New Topic');
    await expect(upNext).toContainText('Admin');

    // A clarifying question jumps ahead of the new topic.
    await addQueueEntry(page, 'Clarifying Question', 'Quick question');
    await expect(upNext).toContainText('Clarifying Question');

    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(upNext).toContainText('New Topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(upNext).toContainText('Nobody is in the queue.');
  });
});

// ---------------------------------------------------------------------------
// Timers
// ---------------------------------------------------------------------------

test.describe('Timers', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('current agenda item shows a count-up timer', async ({ page }) => {
    // The agenda item section should contain a timer in M:SS format
    const agendaItem = queueSection(page, 'Agenda item');
    await expect(agendaItem.getByText(/\d+:\d{2}/)).toBeVisible();
  });

  test('current speaker shows a count-up timer', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Timed topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    const speaking = queueSection(page, 'Speaking');
    await expect(speaking.getByText(/\d+:\d{2}/)).toBeVisible();
  });
});

// Apart from the tests above, as it needs an estimate, and a fake clock
// installed before any navigation.
test.describe('Agenda timer', () => {
  test('gives the expected end until the estimate is exceeded, and measures the time against it', async ({ page }) => {
    // Install Playwright's fake clock before navigation so the agenda
    // start time and the post-fast-forward "now" both observe the same
    // mocked clock. Without this, the server would record a real wall-
    // clock start time and the client's subsequent fastForward wouldn't
    // affect it.
    await page.clock.install();

    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Short item', undefined, 1); // 1-min estimate
    await startMeeting(page);

    const agendaItem = queueSection(page, 'Agenda item');
    await expect(agendaItem.getByText(/expected to end by/)).toBeVisible();
    await expect(agendaItem.getByText('of 1m', { exact: true })).toBeVisible();

    // Fast-forward 2 minutes past the start, putting elapsed > estimate.
    // Pass milliseconds to avoid ambiguity in Playwright's string formats.
    await page.clock.fastForward(2 * 60_000);

    // The elapsed time "of" the estimate is left to show the overrun.
    await expect(agendaItem.getByText(/expected to end by/)).toHaveCount(0);
    await expect(agendaItem.getByText('of 1m', { exact: true })).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Queue Close / Open
// ---------------------------------------------------------------------------

test.describe('Queue Close / Open', () => {
  test('non-chair entry buttons give way to the reason before the meeting starts, and return after', async ({
    page,
  }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 1');

    // Switch to a non-chair user before starting
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    // Before starting: the entry buttons give way to the no-agenda-item
    // line, which supersedes the closed-queue notice.
    const untilStart = page.getByText('Until the meeting starts, you can only raise a Point of Order.');
    await expect(page.getByRole('button', { name: 'New Topic' })).toHaveCount(0);
    await expect(untilStart).toBeVisible();
    await expect(page.getByText('The queue is closed.')).not.toBeVisible();

    // Switch back to chair and start the meeting
    await switchUser(page, 'admin');
    await startMeeting(page);

    // Switch to non-chair — buttons should be enabled after start
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await expect(page.getByRole('button', { name: 'New Topic' })).toBeEnabled();
    await expect(page.getByText('The queue is closed.')).not.toBeVisible();
    await expect(untilStart).not.toBeVisible();
  });

  test('non-chair sees why in place of the entry buttons when the queue is closed', async ({ page }) => {
    await createStartedMeeting(page);

    // Close the queue as chair
    await chooseFromQueueMenu(page, 'Close queue');
    await expect(chairDock(page).getByRole('button', { name: 'Queue: closed' })).toBeVisible();

    // Switch to a non-chair user
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    // Every button but Point of Order gives way to the reason
    const entryTypes = page.getByRole('region', { name: 'Queue entry types' });
    await expect(entryTypes.getByText('The queue is closed.')).toBeVisible();
    await expect(entryTypes.getByRole('button')).toHaveCount(1);
    await expect(entryTypes.getByRole('button', { name: 'Point of Order' })).toBeEnabled();

    // Switch back to chair and reopen
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await chooseFromQueueMenu(page, 'Open queue');
    await expect(chairDock(page).getByRole('button', { name: 'Queue: open' })).toBeVisible();

    // Switch back to non-chair — buttons should be enabled
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await expect(page.getByRole('button', { name: 'New Topic' })).toBeEnabled();
    await expect(page.getByText('The queue is closed.')).not.toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Nobody can join the queue while no agenda item is current (issue #54)
// ---------------------------------------------------------------------------

test.describe('The queue while no agenda item is current', () => {
  test('a chair cannot add a discussion entry before starting, even with the queue open', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 1');
    await goToQueueTab(page);

    // The chair is not exempt from this rule, unlike the closed-queue one.
    await expect(page.getByRole('button', { name: 'New Topic' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Clarifying Question' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
    await expect(page.getByText('Until the meeting starts, you can only raise a Point of Order.')).toBeVisible();

    // There is no Queue menu to open the queue from before the meeting
    // starts, so the queue-closed default can't be lifted to work around the
    // rule — the pre-start hole reported in #54.
    await expect(chairDock(page).getByRole('button')).toHaveText(['Start meeting']);

    // The `n` shortcut is a no-op too, so the buttons aren't the only guard.
    // The server does as it is asked in order, so by the time it has answered
    // `p`, it would have refused what `n` asked for, with a toast.
    await page.locator('body').press('n');
    await page.locator('body').press('p');
    await expect(reasonField(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByLabel('Topic description')).toHaveCount(0);
  });

  test('starting the meeting puts Next speaker in the place of Start meeting, with its focus', async ({ page }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'Opening remarks');
    await goToQueueTab(page);
    const start = chairDock(page).getByRole('button', { name: 'Start meeting' });
    await expect(start).toHaveAccessibleDescription('First up: 1 · Opening remarks');
    const place = (await start.boundingBox())!;

    // Pressing Enter twice only opens the dialog, whose title has the focus.
    await start.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Start meeting' });
    await expect(dialog.getByRole('heading', { name: 'Start meeting' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Start meeting' }).press('Enter');
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(nextSpeaker).toBeFocused();
    const { x, y } = (await nextSpeaker.boundingBox())!;
    expect({ x, y }).toEqual({ x: place.x, y: place.y });
  });

  test('the rule applies again once the meeting has concluded, when the chair dock goes', async ({ page }) => {
    await createStartedMeeting(page);

    // Entries are addable while the single item is current…
    await expect(page.getByRole('button', { name: 'New Topic' })).toBeEnabled();

    // …then advance past the final item to conclude the meeting.
    await advanceAgenda(page);
    await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();

    await expect(page.getByRole('button', { name: 'New Topic' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
    await expect(page.getByText('You can still raise a Point of Order. Only the chairs will see it.')).toBeVisible();
    await expect(chairDock(page)).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// Queue Reordering
// ---------------------------------------------------------------------------

test.describe('Queue Reordering', () => {
  // Tall enough that each drop target sits clear of the bottom fifth of the
  // Queue tab's scroller, where dnd-kit auto-scrolls the list under the
  // pointer mid-drag and the entry lands a row further than aimed.
  test.use({ viewport: { width: 1280, height: 900 } });

  test("chair drags an entry down into another group: it takes that group's type", async ({ page }) => {
    await createStartedMeeting(page);

    // Build a queue: [Clarifying Question, Clarifying Question, New Topic].
    // Clarifying Question outranks New Topic, so the natural priority insert
    // is [Q1, Q2, T1]. Dragging Q1 to the last position, among the New
    // Topics, should demote it to New Topic.
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'Clarifying Question', 'Q2');
    await addQueueEntry(page, 'New Topic', 'T1');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(list.getByRole('listitem').nth(0)).toContainText('Q1');
    await expect(list.getByRole('listitem').nth(2)).toContainText('T1');

    const headers = list.locator('[data-queue-group]');
    await expect(headers).toHaveText(['Clarifying Questions · 2', 'New Topics · 1']);

    // Drag Q1 onto T1 — Q1 should land at the bottom and adopt New Topic.
    // While it's held there, it shows the type it will take, but the
    // headers keep their counts until it's dropped.
    const q1 = list
      .getByRole('listitem')
      .nth(0)
      .getByLabel(/Drag to reorder: Q1/);
    const t1 = list
      .getByRole('listitem')
      .nth(2)
      .getByLabel(/Drag to reorder: T1/);
    const q1Row = list.getByRole('listitem').filter({ hasText: 'Q1' });
    await dragAndDrop(page, q1, t1, async () => {
      await expect(q1Row).toContainText('Becomes New Topic');
      await expect(headers).toHaveText(['Clarifying Questions · 2', 'New Topics · 1']);
    });

    // After settle: Q1 sits last, among the New Topics.
    await expect(list.getByRole('listitem').last()).toContainText('New Topic: Q1');
    await expect(headers).toHaveText(['Clarifying Questions · 1', 'New Topics · 2']);
    await expect(q1Row).not.toContainText('Becomes');
  });

  test('an entry can be dragged below a last one that is shorter, and above a first', async ({ page }) => {
    // So narrow that the topic takes several lines.
    await page.setViewportSize({ width: 700, height: 900 });
    await createStartedMeeting(page);
    const tall = `Tall ${'and taller '.repeat(40)}`;
    for (const topic of [tall, 'Short']) await addQueueEntry(page, 'New Topic', topic);
    const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    const handle = rows.filter({ hasText: 'Tall' }).getByLabel(/Drag to reorder/);

    await dragAndDrop(page, handle, rows.filter({ hasText: 'Short' }), undefined, 3);
    await expect(rows).toContainText(['Short', 'Tall']);
    await dragAndDrop(page, handle, rows.filter({ hasText: 'Short' }), undefined, -2);
    await expect(rows).toContainText(['Tall', 'Short']);
  });

  // Counted with motion allowed too, to show that the count would notice any.
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`rows and headers ${reducedMotion === 'reduce' ? 'jump' : 'slide'} out of a dragged entry's way when reduced motion is '${reducedMotion}'`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await createStartedMeeting(page);
      await addQueueEntry(page, 'Clarifying Question', 'Q1');
      await addQueueEntry(page, 'Clarifying Question', 'Q2');
      await addQueueEntry(page, 'New Topic', 'T1');

      const list = page.getByRole('list', { name: 'Queued speakers' });
      await expect(list.getByRole('listitem')).toHaveCount(3);
      const slides = await list.evaluateHandle((element) => {
        const count = { rows: 0, headers: 0 };
        (element as HTMLElement).addEventListener('transitionrun', (event) => {
          if (event.propertyName !== 'transform') return;
          count[(event.target as Element).matches('[data-queue-group]') ? 'headers' : 'rows'] += 1;
        });
        return count;
      });

      const row = (topic: string) => list.getByRole('listitem').filter({ hasText: topic });
      await dragAndDrop(page, row('Q1').getByLabel(/Drag to reorder/), row('T1'), async () => {
        await expect(row('Q1')).toContainText('Becomes New Topic');
        // The header moves only as the entry passes it, and a drop before that
        // is drawn would leave it nothing to slide.
        await drawn(page);
      });
      await expect(list.getByRole('listitem').last()).toContainText('New Topic: Q1');

      const { rows, headers } = await slides.jsonValue();
      expect(rows > 0).toBe(reducedMotion === 'no-preference');
      expect(headers > 0).toBe(reducedMotion === 'no-preference');
    });
  }

  test("chair drags an entry up into another group: it takes that group's type", async ({ page }) => {
    await createStartedMeeting(page);

    // Build: [Clarifying Question, New Topic, New Topic]. Dragging T2 above
    // the Clarifying Question, among the Clarifying Questions, should
    // promote it to Clarifying Question.
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expect(list.getByRole('listitem').nth(0)).toContainText('Q1');
    await expect(list.getByRole('listitem').nth(2)).toContainText('T2');

    const t2 = list
      .getByRole('listitem')
      .nth(2)
      .getByLabel(/Drag to reorder: T2/);
    const q1 = list
      .getByRole('listitem')
      .nth(0)
      .getByLabel(/Drag to reorder: Q1/);
    const t2Row = list.getByRole('listitem').filter({ hasText: 'T2' });
    await dragAndDrop(page, t2, q1, async () => {
      await expect(t2Row).toContainText('Becomes Clarifying Question');
    });

    // T2 should now sit at the top, among the Clarifying Questions.
    await expect(list.getByRole('listitem').first()).toContainText('Clarifying Question: T2');
    await expect(list.locator('[data-queue-group]')).toHaveText(['Clarifying Questions · 2', 'New Topics · 1']);
  });

  test("dragging a group's only entry into another group fades out its header", async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    const headers = list.locator('[data-queue-group]');
    await expect(headers).toHaveText(['Clarifying Questions · 1', 'New Topics · 2']);

    await dragAndDrop(
      page,
      list.getByLabel(/Drag to reorder: Q1/),
      list.getByLabel(/Drag to reorder: T1/),
      async () => {
        await expect(headers.filter({ hasText: 'Clarifying Questions' })).toHaveCSS('opacity', '0');
        await expect(headers.filter({ hasText: 'New Topics' })).toHaveText('New Topics · 2');
      },
    );

    await expect(headers).toHaveText(['New Topics · 3']);
    await expect(list.getByRole('listitem').nth(1)).toContainText('New Topic: Q1');
  });

  test('which side of a group header an entry is dropped on decides its type', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    // A current topic, so that Replies can be queued.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await addQueueEntry(page, 'Reply', 'R1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    const rows = list.getByRole('listitem');
    const headers = list.locator('[data-queue-group]');
    const topicsHeader = list.locator('[data-queue-group="topic"]');
    const t2 = list.getByLabel(/Drag to reorder: T2/);
    const t2Row = rows.filter({ hasText: 'T2' });
    await expect(headers).toHaveText(['Replies · 1', 'New Topics · 2']);

    // Dropped just below the New Topics header, T2 stays a New Topic, ahead
    // of T1.
    await dragAndDrop(
      page,
      t2,
      topicsHeader,
      async () => {
        await expect(t2Row).not.toContainText('Becomes');
      },
      0.85,
    );
    await expect(rows).toContainText(['Reply: R1', 'New Topic: T2', 'New Topic: T1']);
    await expect(headers).toHaveText(['Replies · 1', 'New Topics · 2']);

    // Dropped just above it, after the Replies, T2 keeps its place in the
    // queue but becomes a Reply.
    await dragAndDrop(
      page,
      t2,
      topicsHeader,
      async () => {
        await expect(t2Row).toContainText('Becomes Reply');
        await expect(headers).toHaveText(['Replies · 1', 'New Topics · 2']);
      },
      0.15,
    );
    await expect(rows).toContainText(['Reply: R1', 'Reply: T2', 'New Topic: T1']);
    await expect(headers).toHaveText(['Replies · 2', 'New Topics · 1']);

    // The server took the change, as someone else's page shows.
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(bob.page);
      const theirList = bob.page.getByRole('list', { name: 'Queued speakers' });
      await expect(theirList.getByRole('listitem')).toContainText(['Reply: R1', 'Reply: T2', 'New Topic: T1']);
      await expect(theirList.locator('[data-queue-group]')).toHaveText(['Replies · 2', 'New Topics · 1']);
    } finally {
      await bob.context.close();
    }
  });

  test('a dropped entry eases into its place from where it was let go', async ({ page }) => {
    await createStartedMeeting(page);
    // A current topic, so that Replies can be queued.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await addQueueEntry(page, 'Reply', 'R1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    const t2Row = list.getByRole('listitem').filter({ hasText: 'T2' });

    // Let go just above the New Topics header, T2 is above the place it
    // drops into, after R1. Its top is recorded on every frame from just
    // before it's let go until well after it has settled.
    let settling: Promise<number[]> | undefined;
    await dragAndDrop(
      page,
      list.getByLabel(/Drag to reorder: T2/),
      list.locator('[data-queue-group="topic"]'),
      async () => {
        await expect(t2Row).toContainText('Becomes Reply');
        settling = t2Row.evaluate(
          (row) =>
            new Promise<number[]>((resolve) => {
              const tops: number[] = [];
              const start = performance.now();
              const sample = () => {
                tops.push(row.getBoundingClientRect().top);
                if (performance.now() - start < 1000) requestAnimationFrame(sample);
                else resolve(tops);
              };
              sample();
            }),
        );
      },
      0.15,
    );
    await expect(list.getByRole('listitem')).toContainText(['Reply: R1', 'Reply: T2', 'New Topic: T1']);

    // It moves only down into its place, never back towards where it was
    // picked up, further down the queue.
    const tops = await settling!;
    expect(Math.max(...tops)).toBeLessThanOrEqual(tops.at(-1)! + 1);
  });

  test('a keyboard drag stops on both sides of a group header, announcing the type the entry will take', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'New Topic', 'T1');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    // dnd-kit's live region, which reads out the queue's announcements.
    const announcement = page.locator('[id^="DndLiveRegion"]');

    await list.getByLabel(/Drag to reorder: Q1/).focus();
    await pickUpByKeyboard(page);
    await expect(announcement).toHaveText('Picked up entry 1 of 2, Clarifying Question: Q1.');
    // Just below the New Topics header, Q1 would keep its place.
    await page.keyboard.press('ArrowDown');
    await expect(announcement).toHaveText('Entry would stay at position 1, becoming a New Topic.');
    await page.keyboard.press('ArrowDown');
    await expect(announcement).toHaveText('Entry would move to position 2, becoming a New Topic.');
    await page.keyboard.press('Space');
    await expect(announcement).toHaveText('Entry moved to position 2, now a New Topic.');

    await expect(list.locator('[data-queue-group]')).toHaveText(['New Topics · 2']);
    await expect(list.getByRole('listitem').nth(1)).toContainText('New Topic: Q1');
  });

  test('a keyboard drag stops on both sides of a group header, even for an entry that is taller beyond it', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    // Beside the type that it would take, a topic this long wraps onto more lines.
    const topic = 'Q1 is as long as a topic may be. '.repeat(50).slice(0, MAX_QUEUE_TOPIC_LENGTH).trim();
    await addQueueEntry(page, 'Clarifying Question', topic);
    await addQueueEntry(page, 'New Topic', 'T1');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    const row = list.getByRole('listitem').filter({ hasText: 'Q1 is as long' });
    const announcement = page.locator('[id^="DndLiveRegion"]');
    // Everything announced, in order, which shows whether the entry goes back
    // and forth between slots.
    await announcement.evaluate((region) => {
      const said: string[] = [];
      (window as unknown as { said: string[] }).said = said;
      new MutationObserver(() => said.push(region.textContent ?? '')).observe(region, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });

    await list.getByLabel(/Drag to reorder: Q1/).focus();
    await pickUpByKeyboard(page);
    const height = (await row.boundingBox())!.height;
    const steps = [
      'Entry would stay at position 1, becoming a New Topic.',
      'Entry would move to position 2, becoming a New Topic.',
    ];
    for (const step of steps) {
      await page.keyboard.press('ArrowDown');
      await expect(announcement).toHaveText(step);
      // A moment for it to go elsewhere, as it shouldn't.
      await page.waitForTimeout(250);
    }
    expect((await row.boundingBox())!.height).toBeGreaterThan(height);
    await page.keyboard.press('Space');
    await expect(announcement).toHaveText('Entry moved to position 2, now a New Topic.');
    expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([
      expect.stringMatching(/^Picked up entry 1 of 2, Clarifying Question: Q1 is as long/),
      ...steps,
      'Entry moved to position 2, now a New Topic.',
    ]);
    await expect(list.getByRole('listitem').nth(1)).toContainText('New Topic: Q1');
  });

  test("a participant's drag raises their entry's type only past their own entry of that type", async ({ page }) => {
    await createStartedMeeting(page);
    // A current topic, so that Replies can be queued.
    await addQueueEntry(page, 'New Topic', 'The topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();

    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'Reply', 'B-reply');
    await addQueueEntry(page, 'New Topic', 'B-topic');

    const list = page.getByRole('list', { name: 'Queued speakers' });
    const rows = list.getByRole('listitem');
    const headers = list.locator('[data-queue-group]');
    const handle = list.getByLabel(/Drag to reorder: B-topic/);
    const row = rows.filter({ hasText: 'B-topic' });
    await expect(headers).toHaveText(['Replies · 1', 'New Topics · 1']);

    // Dropped just above the New Topics header, it would move above no one,
    // so it stays a New Topic.
    await dragAndDrop(
      page,
      handle,
      list.locator('[data-queue-group="topic"]'),
      async () => {
        await expect(row).not.toContainText('Becomes');
      },
      0.15,
    );
    await expect(rows).toContainText(['Reply: B-reply', 'New Topic: B-topic']);
    await expect(headers).toHaveText(['Replies · 1', 'New Topics · 1']);

    // Moved above their own Reply, it becomes a Reply.
    await dragAndDrop(page, handle, rows.filter({ hasText: 'B-reply' }), async () => {
      await expect(row).toContainText('Becomes Reply');
    });
    await expect(rows).toContainText(['Reply: B-topic', 'Reply: B-reply']);
    await expect(headers).toHaveText(['Replies · 2']);
  });

  test('a participant can drag only their own entry, deferring it but not jumping ahead of someone else', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A1');
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'B1');
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'A2');
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    const handle = rows.getByLabel(/^Drag to reorder:/);
    await expect(rows).toContainText(['A1', 'B1', 'A2']);
    await expect(handle).toHaveCount(1);
    await expect(rows.filter({ hasText: 'B1' }).getByLabel(/^Drag to reorder:/)).toBeVisible();

    // Dropped on the entry above, which is someone else's, it goes back.
    await dragAndDrop(page, handle, rows.filter({ hasText: 'A1' }));
    await expect(rows).toContainText(['A1', 'B1', 'A2']);

    await dragAndDrop(page, handle, rows.filter({ hasText: 'A2' }));
    await expect(rows).toContainText(['A1', 'A2', 'B1']);
    // That was its last move: it's at the end, below someone else's.
    await expect(handle).toHaveCount(0);

    // The server took the move, and only that one.
    await page.reload();
    await expect(rows).toContainText(['A1', 'A2', 'B1']);
  });

  test('an entry’s menu moves it to either end of its group, keeping its type and focus on its button', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');
    await addQueueEntry(page, 'New Topic', 'T3');

    const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    const t2 = rows.filter({ hasText: 'T2' });
    const actions = t2.getByRole('button', { name: 'Actions for: T2', exact: true });

    await entryAction(t2, 'To the top of New Topics');
    await expect(rows).toContainText(['Clarifying Question: Q1', 'New Topic: T2', 'New Topic: T1', 'New Topic: T3']);
    await expect(actions).toBeFocused();

    await entryAction(t2, 'To the bottom of New Topics');
    await expect(rows).toContainText(['Clarifying Question: Q1', 'New Topic: T1', 'New Topic: T3', 'New Topic: T2']);
    await expect(actions).toBeFocused();

    // Now that it's there, it can't go there again.
    await actions.click();
    await expect(t2.getByRole('menuitem', { name: 'To the bottom of New Topics' })).toBeDisabled();
  });

  test('Move to… moves an entry into another group, saying first what type it will become', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'Clarifying Question', 'Q1');
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');

    const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    await entryAction(rows.filter({ hasText: 'T2' }), 'Move to…');
    const dialog = page.getByRole('dialog', { name: 'Move “T2”' });
    const position = dialog.getByLabel('Position');
    // The entry's current position is chosen to begin with.
    await expect(position.locator('option:checked')).toHaveText('After 2, “T1”');
    await position.selectOption({ label: 'After 1, “Q1”' });
    await expect(dialog).toContainText('Becomes a Clarifying Question in this position');
    await dialog.getByRole('button', { name: 'Move' }).click();

    await expect(dialog).not.toBeVisible();
    await expect(rows).toContainText(['Clarifying Question: Q1', 'Clarifying Question: T2', 'New Topic: T1']);
    await expect(page.getByRole('button', { name: 'Actions for: T2', exact: true })).toBeFocused();

    // The server took the move.
    await page.reload();
    await expect(rows).toContainText(['Clarifying Question: Q1', 'Clarifying Question: T2', 'New Topic: T1']);
  });

  test('the Move dialog holds its button for a moment when the queue advances', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');
    await addQueueEntry(page, 'New Topic', 'T3');

    // The same chair, in a second window, opens the dialog.
    const other = await openSecondContext(browser, meetingId, { asUser: 'admin' });
    try {
      await goToQueueTab(other.page);
      const theirs = other.page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await entryAction(theirs.filter({ hasText: 'T3' }), 'Move to…');
      const move = other.page.getByRole('dialog', { name: 'Move “T3”' }).getByRole('button', { name: 'Move' });
      await expect(move).toHaveAttribute('aria-disabled', 'false');

      await page.getByRole('button', { name: 'Next speaker' }).click();
      await expect(move).toHaveAttribute('aria-disabled', 'true');
      await expect(move).toHaveAttribute('aria-disabled', 'false');
    } finally {
      await other.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Cancelling an existing-entry edit (not the initial edit)
// ---------------------------------------------------------------------------

test.describe('Cancel edit on existing entry', () => {
  test('pressing Escape while editing an existing entry does NOT remove it', async ({ page }) => {
    await createStartedMeeting(page);
    // Save an entry first so we're past the "initial edit" state.
    await addQueueEntry(page, 'New Topic', 'Saved entry');

    const item = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').first();
    // Open the edit form from the actions menu (existing entry, not initial).
    await entryAction(item, 'Edit');

    const input = page.getByLabel('Topic description');
    await expect(input).toHaveValue('Saved entry');

    // Escape during an existing-entry edit only closes the editor; the
    // contrast with the initial-edit path (which removes the entry) is
    // explicit in the PRD.
    await input.press('Escape');
    await expect(input).toHaveCount(0);

    // The entry is still present once the server has handled something since.
    await addQueueEntry(page, 'New Topic', 'Later entry');
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toContainText([
      'Saved entry',
      'Later entry',
    ]);
  });
});

// ---------------------------------------------------------------------------
// The footer on every tab
// ---------------------------------------------------------------------------

test.describe('The footer on every tab', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('a chair calls the next speaker from the Agenda tab, staying on it', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Called from the agenda');
    await goToAgendaTab(page);

    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
    await nextSpeaker.click();
    // With the queue's only entry called, Next speaker would hand the floor
    // back to the presenter.
    await expect(nextSpeaker).toHaveAccessibleDescription('Back to Admin');
    await expect(page).toHaveURL(/#agenda$/);

    await goToQueueTab(page);
    await expect(queueSection(page, 'Speaking')).toContainText('Called from the agenda');
  });

  test('a chair advances the agenda from the Log tab, staying on it', async ({ page }) => {
    await goToLogTab(page);
    await advanceAgenda(page, 'Concluded from the log');
    await expect(page).toHaveURL(/#log$/);
    await expect(page.getByRole('tabpanel', { name: 'Log' })).toContainText('Concluded from the log');
  });

  test('New Topic on the Log tab opens the Queue tab, with the new entry’s editor', async ({ page }) => {
    await goToLogTab(page);
    await page
      .getByRole('region', { name: 'Queue entry types' })
      .getByRole('button', { name: 'New Topic', exact: true })
      .click();
    await expect(page).toHaveURL(/#queue$/);
    await expect(page.getByLabel('Topic description')).toBeFocused();
  });

  test('Restore queue on the Agenda tab opens the Queue tab, ready for a paste', async ({ page }) => {
    await goToAgendaTab(page);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await expect(page).toHaveURL(/#queue$/);
    await expect(page.getByLabel(/Queue entries/)).toBeFocused();
  });

  test('a participant sees why the queue can’t be joined on any tab', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Close queue');
    await switchUser(page, 'bob');
    await goToHelpTab(page);
    const entryTypes = page.getByRole('region', { name: 'Queue entry types' });
    await expect(entryTypes).toContainText('The queue is closed. You can still raise a Point of Order.');
    await expect(entryTypes.getByRole('button', { name: 'Point of Order' })).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// The footer in a narrowing window
// ---------------------------------------------------------------------------

test.describe('The footer in a narrowing window', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('keeps a participant’s row to one line too, with Request poll the first to shorten', async ({ page }) => {
    await switchUser(page, 'bob');
    const entryTypes = page.getByRole('region', { name: 'Queue entry types' });
    const requestPoll = entryTypes.getByRole('button', { name: 'Request poll' });
    const saved = entryTypes.getByRole('button', { name: 'Saved topics' });
    const widest = { request: 0, saved: 0 };
    for (let width = 1000; width >= 640; width -= 20) {
      await page.setViewportSize({ width, height: 700 });
      await expect(async () => {
        const boxes = await entryTypes.evaluate((row) =>
          [...row.querySelectorAll('button')].map((button) => {
            const { top, right } = button.getBoundingClientRect();
            return { top, right };
          }),
        );
        const tops = boxes.map((box) => box.top);
        expect(Math.max(...tops) - Math.min(...tops), `spread of tops at ${width}px`).toBeLessThanOrEqual(1);
        expect(Math.max(...boxes.map((box) => box.right)), `right edge at ${width}px`).toBeLessThanOrEqual(width);
      }).toPass({ timeout: 5_000 });
      // The widest window at which each has become an icon.
      if ((await requestPoll.textContent()) === '') widest.request ||= width;
      if ((await saved.textContent()) === '') widest.saved ||= width;
    }
    expect(widest.saved).toBeGreaterThan(0);
    expect(widest.request).toBeGreaterThanOrEqual(widest.saved);
  });

  // 640px is the narrowest window that gets the full rows rather than a phone's.
  for (const { rows, widest, narrowest } of [
    { rows: 'full', widest: 900, narrowest: 640 },
    { rows: 'phone’s', widest: 620, narrowest: 320 },
  ]) {
    test(`keeps each of the ${rows} rows to one line of equally tall buttons, inside the window, at every width`, async ({
      page,
    }) => {
      // The height that the buttons have in every window, whether or not there
      // is room for their key hints, and whether they are filled or outlined.
      let expectedHeight: number | undefined;
      for (let width = widest; width >= narrowest; width -= 20) {
        await page.setViewportSize({ width, height: 700 });
        // Retried, as the rows shorten once the browser reports the resize.
        await expect(async () => {
          const measured = await page.evaluate(() =>
            ['Queue entry types', 'Chair controls'].map((name) => {
              const boxes = [...document.querySelectorAll(`[aria-label="${name}"] button`)].map((button) =>
                button.getBoundingClientRect(),
              );
              const tops = boxes.map((box) => box.top);
              return {
                name,
                spread: Math.max(...tops) - Math.min(...tops),
                heights: [...new Set(boxes.map((box) => Math.round(box.height)))],
                right: Math.max(...boxes.map((box) => box.right)),
              };
            }),
          );
          for (const { name, spread, heights, right } of measured) {
            expect(spread, `${name}: spread of tops at ${width}px`).toBeLessThan(0.5);
            expect(heights, `${name}: heights at ${width}px`).toEqual([expectedHeight ?? heights[0]]);
            expect(right, `${name}: right edge at ${width}px`).toBeLessThanOrEqual(width);
          }
          expectedHeight ??= measured[0].heights[0];
        }).toPass({ timeout: 5_000 });
      }
    });
  }

  test('shortens its buttons to make room, and restores them as the window widens', async ({ page }) => {
    const entryTypes = page.getByRole('region', { name: 'Queue entry types' });
    const saved = entryTypes.getByRole('button', { name: 'Saved topics' });
    const queueMenu = chairDock(page).getByRole('button', { name: 'Queue: open' });
    const chairActions = chairDock(page).getByRole('button', { name: 'Chair actions' });

    await page.setViewportSize({ width: 1000, height: 700 });
    await expect(saved).toHaveText('Saved');
    await expect(entryTypes.getByRole('button', { name: 'Clarifying Question' })).toContainText('Clarifying Question');
    await expect(queueMenu).toBeVisible();
    await expect(chairActions).toBeHidden();

    await page.setViewportSize({ width: 650, height: 700 });
    await expect(saved).toHaveText('');
    // Every button keeps its full name, however short its label.
    for (const name of ['New Topic', 'Reply', 'Clarifying Question', 'Point of Order']) {
      await expect(entryTypes.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // Create poll folds into a menu with the queue's actions; the rest stay out.
    await expect(queueMenu).toBeHidden();
    await expect(chairDock(page).getByRole('button', { name: 'Create poll' })).toBeHidden();
    await expect(chairDock(page).getByRole('button', { name: 'Conclude meeting' })).toBeVisible();
    await chairActions.click();
    await page.getByRole('menuitem', { name: 'Create poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await page.setViewportSize({ width: 1000, height: 700 });
    await expect(saved).toHaveText('Saved');
    await expect(queueMenu).toBeVisible();
    await expect(chairActions).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// Chair dock
// ---------------------------------------------------------------------------

test.describe('Chair dock', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('a long queue scrolls in one place, with one scrollbar', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page
      .getByLabel(/Queue entries/)
      .fill(Array.from({ length: 15 }, (_, i) => `New Topic: Long queue ${i + 1}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(15);

    // Measured, as headless browsers draw no scrollbars to look for.
    const scrolling = await page.evaluate(
      () =>
        [...document.querySelectorAll('[data-tab-scroller]')].filter((el) => el.scrollHeight > el.clientHeight).length,
    );
    expect(scrolling).toBe(1);
  });

  test('stays on screen with the entry buttons while a long queue scrolls, neither covering any of it', async ({
    page,
  }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page
      .getByLabel(/Queue entries/)
      .fill(Array.from({ length: 15 }, (_, i) => `New Topic: Long queue ${i + 1}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    await expect(rows).toHaveCount(15);

    const dock = chairDock(page);
    const viewportHeight = page.viewportSize()!.height;
    await expect(dock).toBeInViewport();
    const dockBox = (await dock.boundingBox())!;
    expect(dockBox.y + dockBox.height).toBeCloseTo(viewportHeight, 0);

    // Scrolled to the end of the queue, the last row sits wholly above the
    // entry buttons, which sit above the dock, and neither has moved.
    const entryBar = page.getByRole('region', { name: 'Queue entry types' });
    const entryBox = (await entryBar.boundingBox())!;
    expect(entryBox.y + entryBox.height).toBeLessThanOrEqual(dockBox.y + 1);
    await rows.last().scrollIntoViewIfNeeded();
    const lastBox = (await rows.last().boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(entryBox.y);
    expect((await entryBar.boundingBox())!.y).toBeCloseTo(entryBox.y, 0);
    expect((await dock.boundingBox())!.y).toBeCloseTo(dockBox.y, 0);
  });

  test('Next speaker says whom it will call', async ({ page }) => {
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    // Only the presenter's introduction is under way, and with nobody queued,
    // the floor is already the presenter's, so there is nothing to do.
    await expect(nextSpeaker).toHaveAccessibleDescription('The queue is empty.');
    await expect(nextSpeaker).toBeDisabled();

    // Someone other than the chair, whose name the button must find.
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'First up');
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await expect(nextSpeaker).toHaveAccessibleDescription('Up next: bob');
    await expect(chairDock(page)).toContainText('bob');

    await nextSpeaker.click();
    await expect(queueSection(page, 'Speaking')).toContainText('First up');
    // Signing back in as admin names them by their login.
    await expect(nextSpeaker).toHaveAccessibleDescription(/^Back to admin$/i);
  });
});
