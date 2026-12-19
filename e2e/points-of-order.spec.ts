/**
 * Points of order: problems with the meeting itself, which are raised, shown,
 * and dealt with apart from the queue, on every tab. See the PRD's Points of
 * Order section.
 */

import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  addAgendaItem,
  addQueueEntry,
  advanceAgenda,
  chairDock,
  chooseFromQueueMenu,
  createMeeting,
  createStartedMeeting,
  freshUsername,
  goToAgendaTab,
  goToHelpTab,
  goToLogTab,
  goToQueueTab,
  interceptSocket,
  openSecondContext,
  pointsOfOrder,
  queueSection,
  raisePointOfOrder,
  reasonField,
  startDefaultPoll,
  startMeeting,
  switchUser,
} from './helpers.js';
import { installFullscreenMock } from './mocks.js';
import { MAX_AGENDA_ITEM_NAME_LENGTH, MAX_QUEUE_TOPIC_LENGTH } from '@tcq/shared';

/** The button that raises one, along the bottom of every tab. */
function raiseButton(page: Page): Locator {
  return page
    .getByRole('region', { name: 'Queue entry types' })
    .getByRole('button', { name: 'Point of Order', exact: true });
}

/** In place of a reason that is still being written. */
function writingDots(page: Page): Locator {
  return pointsOfOrder(page).getByRole('status', { name: 'Writing the reason' });
}

/** What stands in for the card once it has scrolled away. */
function linesOverQueue(page: Page): Locator {
  return page.locator('[data-points-of-order-overlay]');
}

/** Put `count` topics in the queue at once. */
async function fillQueue(page: Page, count: number) {
  await chooseFromQueueMenu(page, 'Restore queue…');
  const lines = Array.from({ length: count }, (_, i) => `New Topic: Point number ${i + 1}`);
  await page.getByLabel(/Queue entries/).fill(lines.join('\n'));
  await page.getByRole('button', { name: 'Restore queue' }).click();
  await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(count);
}

test.describe('Points of order', () => {
  test('one goes up for everyone at once, and says what is wrong once that is written', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToAgendaTab(bob.page);
      await raiseButton(bob.page).click();
      await expect(reasonField(bob.page)).toBeFocused();
      await expect(pointsOfOrder(page)).toContainText('bob');
      await expect(writingDots(page)).toBeVisible();

      // The default is selected, so typing replaces it.
      await bob.page.keyboard.type('Nobody can hear the presenter');
      await bob.page.keyboard.press('Enter');
      await expect(reasonField(bob.page)).toBeHidden();
      for (const at of [page, bob.page]) {
        await expect(pointsOfOrder(at)).toContainText('Nobody can hear the presenter');
        await expect(writingDots(at)).toHaveCount(0);
      }
      // Raising it left Bob where they were, and the queue alone.
      await expect(bob.page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
      await expect(page.getByRole('tabpanel', { name: 'Queue' }).getByText('The queue is empty.')).toBeVisible();
    } finally {
      await bob.context.close();
    }
  });

  test('it is above who is speaking on every tab, and pressing it opens the Queue tab', async ({ page }) => {
    await createStartedMeeting(page);
    await raisePointOfOrder(page, 'Nobody can hear the presenter');
    /** Whether the first ends above where the second starts. */
    const expectAbove = async (upper: Locator, lower: Locator) => {
      const [a, b] = [(await upper.boundingBox())!, (await lower.boundingBox())!];
      expect(a.y + a.height).toBeLessThanOrEqual(b.y + 0.5);
    };
    await expectAbove(pointsOfOrder(page), queueSection(page, 'Speaking'));

    for (const goToTab of [goToAgendaTab, goToLogTab, goToHelpTab]) {
      await goToTab(page);
      await expect(pointsOfOrder(page)).toContainText('Nobody can hear the presenter');
      await expectAbove(pointsOfOrder(page), page.locator('[data-speaker-strip]'));
      await expectAbove(page.locator('[data-speaker-strip]'), page.getByRole('main'));
    }
    await pointsOfOrder(page).getByText('Nobody can hear the presenter').click();
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
    await expect(pointsOfOrder(page)).toContainText('Nobody can hear the presenter');
  });

  test('its raiser can change tab halfway through writing it', async ({ page }) => {
    await createStartedMeeting(page);
    await goToLogTab(page);
    await raisePointOfOrder(page);
    await page.keyboard.type('Nobody can h');
    let typed = 'Nobody can h';
    for (const [goToTab, more] of [
      [goToQueueTab, 'ear '],
      [() => page.goBack(), 'wh'],
      [() => page.goForward(), 'at'],
      [goToAgendaTab, ' Bob says'],
    ] as const) {
      await goToTab(page);
      await expect(reasonField(page)).toHaveCount(1);
      await expect(reasonField(page)).toHaveValue(typed);
      await expect(reasonField(page)).toBeFocused();
      await page.keyboard.type(more);
      typed += more;
    }
    await page.keyboard.press('Enter');
    await expect(pointsOfOrder(page)).toContainText('Nobody can hear what Bob says');
  });

  test('changing tab by keyboard while writing one leaves the focus on the tabs', async ({ page }) => {
    await createStartedMeeting(page);
    await goToLogTab(page);
    await raisePointOfOrder(page);
    for (const name of ['Queue', 'Agenda']) {
      await page.getByRole('tab', { name }).press('Enter');
      await expect(reasonField(page)).toBeVisible();
      await expect(page.getByRole('tab', { name })).toBeFocused();
    }
  });

  for (const [place, goToTab] of [
    ['the card', goToQueueTab],
    ['the line above another tab', goToLogTab],
  ] as const) {
    test(`a long reason can be read in full as it is written in ${place}`, async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 700 });
      await createStartedMeeting(page);
      await goToTab(page);
      await raisePointOfOrder(page);
      const field = reasonField(page);
      const { height: heightOfOneLine } = (await field.boundingBox())!;

      await page.keyboard.type(
        'Nobody in the overflow room can hear the presenter, and whoever is controlling the slides ' +
          'there is 3 slides behind everyone who is in the main room or joined remotely',
      );
      const box = (await field.boundingBox())!;
      expect(box.height).toBeGreaterThan(heightOfOneLine);
      expect(await field.evaluate((el) => el.scrollHeight - el.clientHeight), 'how far the field scrolls').toBe(0);

      // It is in the red of the point of order, with its buttons below it.
      const save = (await page.getByRole('button', { name: 'Save', exact: true }).boundingBox())!;
      const around = (await pointsOfOrder(page).boundingBox())!;
      expect(save.y).toBeGreaterThanOrEqual(box.y + box.height);
      expect(save.y + save.height).toBeLessThanOrEqual(around.y + around.height);
    });
  }

  // Unlike the card, the line doesn't scroll with the tab, so it can only take so much of the window.
  test('the longest reason leaves room for the tab that it is written above', async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 600 });
    await createStartedMeeting(page);
    await goToLogTab(page);
    await raisePointOfOrder(page);
    await reasonField(page).fill('No sound. '.repeat(150));

    for (const control of [
      page.getByRole('button', { name: 'Save', exact: true }),
      chairDock(page).getByRole('button', { name: 'Next speaker' }),
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
    }
    const main = (await page.getByRole('main').boundingBox())!;
    expect(main.height).toBeGreaterThan(100);
  });

  test('cancelling takes a new one down, and leaves one that was saved as it was', async ({ page }) => {
    await createStartedMeeting(page);
    await raisePointOfOrder(page);
    await page.keyboard.press('Escape');
    await expect(pointsOfOrder(page)).toHaveCount(0);

    await raisePointOfOrder(page, 'No sound');
    // Nobody can have 2 up.
    await expect(raiseButton(page)).toBeDisabled();
    await pointsOfOrder(page).getByRole('button', { name: 'Edit your Point of Order' }).click();
    await reasonField(page).fill('Never mind');
    await page.keyboard.press('Escape');
    await expect(pointsOfOrder(page)).toContainText('No sound');
  });

  test('a chair deals with one while the speaker carries on', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'The topic');
    await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
    const speaking = queueSection(page, 'Speaking');
    await expect(speaking).toContainText('The topic');

    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await raisePointOfOrder(bob.page, 'No sound');
      await expect(bob.page.getByRole('button', { name: /^Done/ })).toHaveCount(0);

      const secondsSpoken = async () => {
        const [minutes, seconds] = (await speaking.getByText(/^\d+:\d\d$/).innerText()).split(':');
        return Number(minutes) * 60 + Number(seconds);
      };
      await expect.poll(secondsSpoken).toBeGreaterThanOrEqual(2);
      const before = await secondsSpoken();
      await expect(pointsOfOrder(page)).toContainText('No sound');
      await pointsOfOrder(page).getByRole('button', { name: 'Done with bob’s Point of Order' }).click();
      for (const at of [page, bob.page]) await expect(pointsOfOrder(at)).toHaveCount(0);
      await expect(speaking).toContainText('The topic');
      expect(await secondsSpoken()).toBeGreaterThanOrEqual(before);

      // It was no part of the discussion.
      await goToLogTab(page);
      const log = page.getByRole('tabpanel', { name: 'Log' });
      await expect(log).toContainText('The topic');
      await expect(log).not.toContainText('No sound');
      await expect(log).not.toContainText('bob');
    } finally {
      await bob.context.close();
    }
  });

  test('a chair is told of one by a glow around the window, and by the browser tab', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    await goToAgendaTab(page);
    const icon = (at: Page) => at.locator('link[rel~="icon"]');
    const glow = (at: Page) => at.locator('[data-point-of-order-glow]');
    await expect(page).toHaveTitle('TCQ');

    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await raisePointOfOrder(bob.page, 'No sound');
      await expect(page).toHaveTitle('Point of Order · TCQ');
      await expect(icon(page)).toHaveAttribute('href', '/favicon-point-of-order.svg');
      await expect(glow(page)).toBeVisible();
      // Only the chairs, who deal with it.
      await expect(bob.page).toHaveTitle('TCQ');
      await expect(icon(bob.page)).toHaveAttribute('href', '/favicon.svg');
      await expect(glow(bob.page)).toHaveCount(0);

      await pointsOfOrder(page).getByRole('button', { name: 'Done with bob’s Point of Order' }).click();
      await expect(page).toHaveTitle('TCQ');
      await expect(icon(page)).toHaveAttribute('href', '/favicon.svg');
      await expect(glow(page)).toHaveCount(0);
    } finally {
      await bob.context.close();
    }
  });

  test('others with the same problem can +1 it, until it is reworded', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await raisePointOfOrder(bob.page, 'No sound');
      const plusOne = page.getByRole('button', { name: '+1 Point of Order: No sound' });
      await plusOne.click();
      for (const at of [page, bob.page]) {
        await expect(pointsOfOrder(at).getByRole('group', { name: '+1s' })).toBeVisible();
      }

      await bob.page.getByRole('button', { name: 'Edit your Point of Order' }).click();
      await reasonField(bob.page).fill('No sound at all');
      await bob.page.keyboard.press('Enter');
      await expect(pointsOfOrder(page)).toContainText('No sound at all');
      for (const at of [page, bob.page]) {
        await expect(pointsOfOrder(at).getByRole('group', { name: '+1s' })).toHaveCount(0);
      }
    } finally {
      await bob.context.close();
    }
  });

  test('the Queue tab is held for a moment as a reason comes to need more lines, or fewer', async ({
    page,
    browser,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      const held = page.locator('main[data-interaction-locked]');
      const card = pointsOfOrder(page);
      const rewordTo = async (reason: string) => {
        await reasonField(bob.page).fill(reason);
        await bob.page.keyboard.press('Enter');
        await expect(card).toContainText(reason);
      };
      const long = 'Nobody who is joining from home can hear what is being said in the room. '.repeat(4).trim();

      await raiseButton(bob.page).click();
      await expect(writingDots(page)).toBeVisible();
      await expect(held).toHaveCount(0);
      const height = (await card.boundingBox())!.height;
      // As long as the dots were, so nothing moves.
      await rewordTo('No sound');
      expect(await held.count()).toBe(0);
      expect((await card.boundingBox())!.height).toBe(height);

      for (const reason of [long, 'No sound at home']) {
        await bob.page.getByRole('button', { name: 'Edit your Point of Order' }).click();
        await rewordTo(reason);
        await expect(held).toHaveCount(1);
        await expect(held).toHaveCount(0);
      }
      await expect(bob.page.locator('main[data-interaction-locked]')).toHaveCount(0);
    } finally {
      await bob.context.close();
    }
  });

  test('one raised before the meeting starts stays up until it is dealt with', async ({ page }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'Item 1');
    await addAgendaItem(page, 'Item 2');
    await switchUser(page, 'bob');
    await raisePointOfOrder(page, 'No sound');
    await switchUser(page, 'admin');
    await goToQueueTab(page);

    const stillUp = () => expect(pointsOfOrder(page)).toContainText('No sound');
    await stillUp();
    await startMeeting(page);
    await expect(queueSection(page, 'Speaking')).toContainText('Introducing');
    await stillUp();
    await addQueueEntry(page, 'New Topic', 'The topic');
    await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('The topic');
    await stillUp();
    await advanceAgenda(page);
    await stillUp();
    await advanceAgenda(page);
    await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    await stillUp();

    await pointsOfOrder(page).getByRole('button', { name: 'Done with bob’s Point of Order' }).click();
    await expect(pointsOfOrder(page)).toHaveCount(0);
  });

  test('once the meeting has concluded, only the chairs and whoever raised one see it', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const username = freshUsername();
    const raiser = await openSecondContext(browser, meetingId, { asUser: username });
    const reader = await openSecondContext(browser, meetingId, { asUser: 'carol' });
    const NOTE = 'Only the chairs see this.';
    try {
      await raisePointOfOrder(raiser.page, 'No sound');
      for (const at of [page, raiser.page, reader.page]) {
        await expect(pointsOfOrder(at)).toContainText('No sound');
        await expect(pointsOfOrder(at)).not.toContainText(NOTE);
      }

      // The one still up goes from the reader's page as the meeting concludes.
      await advanceAgenda(page);
      await expect(reader.page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
      await expect(pointsOfOrder(reader.page)).toHaveCount(0);
      for (const at of [page, raiser.page]) await expect(pointsOfOrder(at)).toContainText(NOTE);

      // So it is for somebody who comes for the minutes, whatever is raised by then.
      await raiser.page.getByRole('button', { name: 'Edit your Point of Order' }).click();
      await reasonField(raiser.page).fill('The conclusion is wrong');
      await raiser.page.keyboard.press('Enter');
      await expect(pointsOfOrder(page)).toContainText('The conclusion is wrong');
      await reader.page.goto(`/meeting/${meetingId}`);
      await expect(reader.page.getByRole('tabpanel', { name: 'Log' })).toContainText('This meeting has concluded.');
      await expect(pointsOfOrder(reader.page)).toHaveCount(0);

      await pointsOfOrder(page)
        .getByRole('button', { name: `Done with ${username}’s Point of Order` })
        .click();
      await expect(pointsOfOrder(raiser.page)).toHaveCount(0);

      // Another, which everyone sees once the meeting has an item to resume
      // with. Each page's tabs are held for a moment by what the other has just
      // done.
      const released = (at: Page) => expect(at.locator('main[data-interaction-locked]')).toHaveCount(0);
      await released(raiser.page);
      await raisePointOfOrder(raiser.page, 'One more item');
      await expect(pointsOfOrder(page)).toContainText('One more item');
      await expect(pointsOfOrder(reader.page)).toHaveCount(0);
      await goToAgendaTab(page);
      await released(page);
      await addAgendaItem(page, 'Item 2');
      for (const at of [page, raiser.page, reader.page]) {
        await expect(pointsOfOrder(at)).toContainText('One more item');
        await expect(pointsOfOrder(at)).not.toContainText(NOTE);
      }
    } finally {
      await raiser.context.close();
      await reader.context.close();
    }
  });

  test('anyone can raise one while the queue is closed', async ({ page }) => {
    await createStartedMeeting(page);
    await chooseFromQueueMenu(page, 'Close queue');
    await expect(chairDock(page).getByRole('button', { name: 'Queue: closed' })).toBeVisible();
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    const notice = page.getByText('The queue is closed. You can still raise a Point of Order.');
    await expect(notice).toBeVisible();

    await raisePointOfOrder(page, 'We are off-topic');
    await expect(page.getByText('The queue is empty.')).toBeVisible();
    await expect(notice).toBeVisible();
  });

  test('a saved topic can raise one that is already written', async ({ page }) => {
    await createStartedMeeting(page);
    await page.getByRole('button', { name: 'Saved topics' }).click();
    await page.getByRole('menuitem', { name: /Edit saved topics/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Preferences' });
    const row = dialog.getByRole('list', { name: 'Saved topics' }).getByRole('listitem').first();
    await row.getByRole('textbox').fill('The notes are locked');
    await row.getByRole('textbox').press('Enter');
    await row.getByLabel('Saved topic type').selectOption('point-of-order');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await goToLogTab(page);
    await page.getByRole('button', { name: 'Saved topics' }).click();
    await page.getByRole('menuitem', { name: 'The notes are locked' }).click();
    await expect(pointsOfOrder(page)).toContainText('The notes are locked');
    await expect(reasonField(page)).toHaveCount(0);
    await expect(page.getByRole('tabpanel', { name: 'Log' })).toBeVisible();
  });

  test('a line stands in for the card once it has scrolled away, and leads back to it', async ({ page }) => {
    await createStartedMeeting(page);
    await raisePointOfOrder(page, 'No sound');
    await fillQueue(page, 25);
    const lines = linesOverQueue(page);
    await expect(lines).toHaveCount(0);

    const last = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last();
    await last.scrollIntoViewIfNeeded();
    await expect(lines).toContainText('No sound');
    // It takes up no room in the tab, which scrolls as it did.
    await expect(last).toBeInViewport({ ratio: 1 });

    await lines.getByText('No sound').click();
    await expect(page.locator('[data-points-of-order]')).toBeInViewport({ ratio: 1 });
    await expect(lines).toHaveCount(0);

    // Its Edit leads to the card's field, as there is none in the line.
    await last.scrollIntoViewIfNeeded();
    await lines.getByText('Edit', { exact: true }).click();
    await expect(reasonField(page)).toBeFocused();
    await expect(reasonField(page)).toBeInViewport({ ratio: 1 });
    await expect(lines).toHaveCount(0);
  });

  for (const [count, screen, width, height] of [
    [1, 'a computer', 1280, 720],
    [4, 'a computer', 1280, 720],
    [1, 'a phone', 390, 844],
    [4, 'a phone', 390, 844],
  ] as const) {
    test(`with ${count} up, the lines over the queue come as the last of the card goes on ${screen}`, async ({
      page,
    }) => {
      await createStartedMeeting(page);
      for (const raiser of ['alice', 'bob', 'carol', 'dave'].slice(0, count)) {
        await switchUser(page, raiser);
        await raisePointOfOrder(page, `No sound for ${raiser}`);
      }
      await switchUser(page, 'admin');
      await goToQueueTab(page);
      await fillQueue(page, 25);
      await page.setViewportSize({ width, height });

      /** Scroll to where the card ends `below` the top of the queue. */
      const endCardAt = (below: number) =>
        page.locator('[data-points-of-order]').evaluate((card, below) => {
          const scroller = card.closest('[data-tab-scroller]')!;
          scroller.scrollBy(0, card.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - below);
        }, below);
      const lines = linesOverQueue(page);
      await endCardAt(0);
      await expect(lines.getByRole('listitem', { includeHidden: true })).toHaveCount(count);

      const { height: covered } = (await lines.boundingBox())!;
      await endCardAt(covered + 2);
      await expect(lines).toHaveCount(0);
      await endCardAt(covered - 2);
      await expect(lines).toBeVisible();
    });
  }

  test('it stays up while its raiser’s connection is down, saying so, for them to finish', async ({
    page,
    browser,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    const connection = await interceptSocket(bob.page);
    try {
      // So that the connection is one that can be cut.
      await bob.page.reload();
      await raisePointOfOrder(bob.page);
      await expect(writingDots(page)).toBeVisible();
      await connection.cut();
      await expect(pointsOfOrder(page)).toContainText('Disconnected');
      await expect(writingDots(page)).toBeVisible();

      await reasonField(bob.page).fill('My network keeps dropping');
      await expect(bob.page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      await connection.reconnect();
      await expect(pointsOfOrder(page)).not.toContainText('Disconnected');
      await bob.page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pointsOfOrder(page)).toContainText('My network keeps dropping');
    } finally {
      await bob.context.close();
    }
  });

  /** Have `count` people each raise a point of order with the longest reason there can be. */
  async function raiseLongest(page: Page, count: number) {
    for (let i = 1; i <= count; i++) {
      // Long text uses up more of what each person may send in a few seconds.
      await switchUser(page, freshUsername());
      const reason = `Reason number ${i} goes on and on `.repeat(99);
      await raisePointOfOrder(page, reason.slice(0, MAX_QUEUE_TOPIC_LENGTH).trim());
    }
    await switchUser(page, 'admin');
    await goToQueueTab(page);
  }

  for (const [count, screen, width, height] of [
    [1, 'a projector', 1920, 1080],
    [2, 'a projector', 1920, 1080],
    [4, 'a projector', 1920, 1080],
    [4, 'an old projector', 1024, 768],
    [4, 'a phone', 390, 844],
  ] as const) {
    test(`with ${count} up, the longest reasons leave room for who is speaking and next on ${screen}`, async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await raiseLongest(page, count);
      await addQueueEntry(page, 'New Topic', 'Who is speaking');
      await addQueueEntry(page, 'New Topic', 'Who is next');
      await page.locator('body').press('s');
      await expect(queueSection(page, 'Speaking')).toContainText('Who is speaking');
      await page.setViewportSize({ width, height });
      await page.locator('body').press('f');
      await expect(pointsOfOrder(page)).toHaveCount(count);
      if (count > 3) await expect(pointsOfOrder(page).last()).toHaveText('1 more Point of Order');
      for (const topic of ['Who is speaking', 'Who is next']) {
        // All of it, but for what WebKit loses by rounding.
        await expect(page.getByText(topic)).toBeInViewport({ ratio: 0.99 });
      }
    });
  }

  // The card that says what is happening now is at its tallest during a reply,
  // as it gives the topic too, and a hidden poll's bar takes more of the screen.
  for (const count of [1, 2, 3, 4]) {
    test(`with ${count} up, the longest name, topic, and reply leave room for who is next on a projector, even with a hidden poll`, async ({
      page,
    }) => {
      const longest = (text: string, max: number) => `${text} goes on and on `.repeat(199).slice(0, max).trim();
      await installFullscreenMock(page);
      await createMeeting(page);
      await addAgendaItem(page, longest('The item', MAX_AGENDA_ITEM_NAME_LENGTH));
      await startMeeting(page);
      await raiseLongest(page, count);
      const next = chairDock(page).getByRole('button', { name: /^Next speaker/ });
      await addQueueEntry(page, 'New Topic', longest('The topic', MAX_QUEUE_TOPIC_LENGTH));
      await next.click();
      await expect(queueSection(page, 'Speaking')).toContainText('The topic goes on');
      // Long text uses up more of what each person may send in a few seconds.
      await switchUser(page, freshUsername());
      await addQueueEntry(page, 'Reply', longest('The reply', MAX_QUEUE_TOPIC_LENGTH));
      await switchUser(page, 'admin');
      await addQueueEntry(page, 'New Topic', 'Who is next');
      await next.click();
      await expect(queueSection(page, 'Speaking')).toContainText('The reply goes on');
      await startDefaultPoll(page);
      await activePoll(page).getByRole('button', { name: 'Hide' }).click();
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.locator('body').press('f');
      await expect(page.getByLabel('Open menu')).toBeHidden();
      // All of each, however short what it says is cut.
      const shown = [
        ...['Agenda item', 'Speaking', 'Topic'].map((name) => queueSection(page, name)),
        page.getByText('Who is next'),
        page.getByRole('status').filter({ hasText: /^Live$/ }),
      ];
      for (const one of shown) await expect(one).toBeInViewport({ ratio: 0.99 });
    });
  }

  test('a room can read it while the meeting is presented, with nothing to press', async ({ page }) => {
    await installFullscreenMock(page);
    await createStartedMeeting(page);
    await raisePointOfOrder(page, 'No sound');
    await page.locator('body').press('f');
    for (const key of ['2', '1', '3']) {
      await page.locator('body').press(key);
      await expect(pointsOfOrder(page)).toContainText('No sound');
      await expect(pointsOfOrder(page)).toBeInViewport({ ratio: 1 });
      await expect(pointsOfOrder(page).getByRole('button')).toHaveCount(0);
    }
  });
});

test.describe('Points of order on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the reason is written in a sheet, over whichever tab is open', async ({ page }) => {
    await createStartedMeeting(page);
    await goToAgendaTab(page);
    await raiseButton(page).click();
    const sheet = page.getByRole('dialog', { name: 'Point of Order' });
    await expect(sheet.getByLabel('Reason for your Point of Order')).toBeFocused();
    // Above it, the line shows what everyone else sees.
    await expect(writingDots(page)).toBeInViewport();

    await page.keyboard.type('No sound');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    await expect(pointsOfOrder(page)).toContainText('No sound');
    await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
  });
});
