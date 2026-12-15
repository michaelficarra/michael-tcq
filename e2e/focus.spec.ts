/**
 * Where the keyboard focus goes when the control that has it leaves the page,
 * which nobody using the keyboard, or a screen reader, can be left without.
 */

import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  closedPoll,
  addAgendaItem,
  addChair,
  addQueueEntry,
  addSession,
  advanceAgenda,
  chairDock,
  chooseFromQueueMenu,
  chooseMenuAction,
  createStartedMeeting,
  deleteEntry,
  drawn,
  entryAction,
  goToAgendaTab,
  goToQueueTab,
  openManageChairs,
  openSecondContext,
  pointsOfOrder,
  queueSection,
  raisePointOfOrder,
  startDefaultPoll,
  switchUser,
} from './helpers.js';

const entryButtons = (page: Page) => page.getByRole('group', { name: 'Queue entry types' });
const queued = (page: Page) => page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');

test.describe('When somebody else takes away the control that has the focus', () => {
  /** The participant whose focus it is. `page` is the chair's. */
  let participant: Page;
  let close: () => Promise<void>;

  test.beforeEach(async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const { page: other, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    await goToQueueTab(other);
    participant = other;
    close = () => context.close();
  });
  test.afterEach(() => close());

  /** Give `control` the focus, take it away by what `change` does, and wait for it to have gone. */
  async function takeAway(control: Locator, change: () => Promise<unknown>) {
    await control.focus();
    await expect(control).toBeFocused();
    await change();
    await expect(control).toHaveCount(0);
  }

  test('a poll that stops, open or hidden, passes the focus on to the rest of the page', async ({ page }) => {
    await startDefaultPoll(page);
    const stop = () => activePoll(page).getByRole('button', { name: 'Stop poll' }).click();
    await takeAway(activePoll(participant).getByRole('button', { name: /^Support:/ }), stop);
    // While the poll shows how it ended, it keeps the focus, and then gives it
    // back to wherever it came from.
    const closed = closedPoll(participant);
    await expect(closed.getByRole('heading', { name: 'Poll' })).toBeFocused();
    await closed.getByRole('button', { name: 'Close' }).press('Enter');
    await expect(closed).toHaveCount(0);
    await expect(participant.getByRole('tab', { name: 'Queue' })).toBeFocused();

    await startDefaultPoll(page);
    await activePoll(participant).getByRole('button', { name: 'Hide' }).click();
    await takeAway(participant.getByRole('region', { name: 'Poll' }).getByRole('button', { name: 'Vote' }), stop);
    await expect(entryButtons(participant)).toBeFocused();
  });

  test('an entry that is called passes it on to the next', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'I agree (EOM)');
    await addQueueEntry(page, 'New Topic', 'Further back');
    await takeAway(participant.getByRole('button', { name: /^\+1 entry: I agree/ }), () =>
      chairDock(page).getByRole('button', { name: 'Next speaker' }).click(),
    );
    await expect(queued(participant).filter({ hasText: 'Further back' })).toBeFocused();
  });

  test('a queue that closes passes it on from the buttons that go', async ({ page }) => {
    await takeAway(entryButtons(participant).getByRole('button', { name: 'New Topic' }), () =>
      chooseFromQueueMenu(page, 'Close queue'),
    );
    await expect(entryButtons(participant)).toBeFocused();
    // Tabbing carries on from there.
    await participant.keyboard.press('Tab');
    await expect(entryButtons(participant).getByRole('button', { name: 'Point of Order' })).toBeFocused();
  });

  test('an entry that is deleted as its author writes it passes it on to the queue', async ({ page }) => {
    await entryButtons(participant).getByRole('button', { name: 'New Topic' }).click();
    await takeAway(participant.getByLabel('Topic description'), () => deleteEntry(queued(page).first()));
    await expect(queueSection(participant, 'Speaker queue')).toBeFocused();
  });

  test('a meeting that concludes passes it on, from a chair’s dock too', async ({ page }) => {
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    await takeAway(chairDock(participant).getByRole('button', { name: 'Conclude meeting' }), () => advanceAgenda(page));
    await expect(entryButtons(participant)).toBeFocused();
  });

  for (const step of ['Conclude meeting', 'Conclude session']) {
    test(`${step} passes it on from the queue`, async ({ page }) => {
      await goToAgendaTab(page);
      if (step === 'Conclude session') {
        await addSession(page, 'Morning', 60);
        await addAgendaItem(page, 'Item 2');
        await addSession(page, 'Afternoon', 60);
        await addAgendaItem(page, 'Item 3');
        await advanceAgenda(page);
      }
      await addQueueEntry(participant, 'New Topic', 'A topic');
      await takeAway(queued(participant).getByRole('button', { name: /^Actions for: / }), () => advanceAgenda(page));
      await expect(participant.getByRole('tabpanel', { name: 'Queue' })).toBeFocused();
    });
  }

  test('a meeting that concludes passes it on from the dialog of a chair about to do the same', async ({ page }) => {
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    // By keyboard, as a click doesn't focus a button in every browser.
    await chairDock(participant).getByRole('button', { name: 'Conclude meeting' }).press('Enter');
    await takeAway(participant.getByLabel(/^Conclusion/), () => advanceAgenda(page));
    await expect(participant.getByRole('tabpanel', { name: 'Queue' })).toBeFocused();
  });

  for (const [place, goToTab] of [
    ['card', goToQueueTab],
    ['line above another tab', goToAgendaTab],
  ] as const) {
    test(`a point of order dealt with passes it on to the next, in the ${place}`, async ({ page }) => {
      await goToTab(participant);
      await raisePointOfOrder(page, 'No sound');
      await switchUser(page, 'carol');
      await goToTab(page);
      await raisePointOfOrder(page, 'No video');
      await switchUser(page, 'admin');
      await goToTab(page);
      await takeAway(participant.getByRole('button', { name: '+1 point of order: No sound' }), () =>
        page.getByRole('button', { name: 'Done with your point of order' }).click(),
      );
      await expect(pointsOfOrder(participant)).toHaveText(/No video/);
      await expect(pointsOfOrder(participant)).toBeFocused();
      // Tabbing carries on from there.
      await participant.keyboard.press('Tab');
      await expect(participant.getByRole('button', { name: '+1 point of order: No video' })).toBeFocused();
    });
  }

  test('becoming a chair passes it on from Request poll', async ({ page }) => {
    await goToAgendaTab(page);
    await takeAway(participant.getByRole('button', { name: 'Request poll' }), () => addChair(page, 'bob'));
    await expect(entryButtons(participant)).toBeFocused();
  });

  test('a chair removed while another is about to remove them passes it on within the dialog', async ({ page }) => {
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    await addChair(page, 'alice');
    await goToAgendaTab(participant);
    const dialog = await openManageChairs(participant);
    const manage = await openManageChairs(page);
    await takeAway(dialog.getByRole('button', { name: 'Remove chair alice' }), async () => {
      await manage.getByRole('button', { name: 'Remove chair alice' }).click();
      await manage.getByRole('button', { name: 'Remove', exact: true }).click();
    });
    await expect(dialog.getByRole('listitem').filter({ hasText: 'bob' })).toBeFocused();
  });
});

test.describe('When somebody else moves the rows around what has the focus', () => {
  /** The participant whose focus it is, with an entry of theirs, "Mine", in the queue. `page` is the chair's. */
  let participant: Page;
  let close: () => Promise<void>;

  const entry = (on: Page, topic: string) => queued(on).filter({ hasText: topic });

  /** Add the participant's entry, whose row has the focus once they have saved it. */
  async function addMine() {
    await entryButtons(participant).getByRole('button', { name: 'New Topic' }).click();
    await participant.getByLabel('Topic description').fill('Mine');
    await participant.keyboard.press('Enter');
    await expect(entry(participant, 'Mine')).toBeFocused();
  }

  /** Put the participant's entry in the queue, between 2 of the chair's. */
  async function addMineBetween2(page: Page) {
    await addQueueEntry(page, 'New Topic', 'Alpha');
    await addMine();
    await addQueueEntry(page, 'New Topic', 'Bravo');
    await expect(queued(participant)).toHaveCount(3);
  }

  test.beforeEach(async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const { page: other, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    await goToQueueTab(other);
    participant = other;
    close = () => context.close();
  });
  test.afterEach(() => close());

  test('a row keeps it, whichever way it is moved', async ({ page }) => {
    await addMineBetween2(page);
    for (const [end, place] of [
      ['top', 0],
      ['bottom', 2],
    ] as const) {
      await entryAction(entry(page, 'Mine'), `To the ${end} of New Topics`);
      await expect(queued(participant).nth(place)).toContainText('Mine');
      await expect(entry(participant, 'Mine')).toBeFocused();
    }
  });

  /** Open the menu of the participant's entry. Returns it, and a check that it is beside its button. */
  async function openMenu() {
    const button = entry(participant, 'Mine').getByRole('button', { name: /^Actions for: / });
    await button.click();
    const menu = participant.getByRole('menu');
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    const expectBesideButton = async () => {
      await drawn(participant);
      const [from, to] = [(await button.boundingBox())!, (await menu.boundingBox())!];
      // Their right edges line up, and it is just below the button, or above it.
      expect(Math.abs(to.x + to.width - from.x - from.width)).toBeLessThanOrEqual(1);
      const gap = Math.max(to.y - from.y - from.height, from.y - to.y - to.height);
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeLessThan(10);
    };
    await expectBesideButton();
    return { menu, expectBesideButton };
  }

  for (const [what, topic, end, order] of [
    ['its row is moved', 'Mine', 'bottom', ['Alpha', 'Bravo', 'Mine']],
    ['another is moved past its row', 'Bravo', 'top', ['Bravo', 'Alpha', 'Mine']],
  ] as const) {
    test(`a menu stays open beside its button, and keeps it, as ${what}`, async ({ page }) => {
      await addMineBetween2(page);
      const { menu, expectBesideButton } = await openMenu();
      await entryAction(entry(page, topic), `To the ${end} of New Topics`);
      await expect(queued(participant)).toContainText([...order]);
      await expect(menu.getByRole('menuitem').first()).toBeFocused();
      await expectBesideButton();
      // It is as it was to whoever is using it, too.
      await participant.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    });
  }

  test('a menu stays open as the tab scrolls to keep its place', async ({ page }) => {
    await chooseFromQueueMenu(page, 'Restore queue');
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await page.getByLabel(/Paste queue items/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Add to queue' }).click();
    await expect(queued(participant)).toHaveCount(24);
    await addMine();
    const { menu, expectBesideButton } = await openMenu();
    const scrolledTo = () =>
      entry(participant, 'Mine').evaluate((row) => row.closest('[data-tab-scroller]')!.scrollTop);
    const before = await scrolledTo();
    await addQueueEntry(page, 'Clarifying Question', 'Which draft?');
    await expect(queued(participant).first()).toContainText('Which draft?');
    await expectBesideButton();
    expect(await scrolledTo()).toBeGreaterThan(before);
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
  });
});

test.describe('Closing an editor', () => {
  test('on a phone leaves the focus on the tab if what opened it has gone', async ({ page, browser }) => {
    const meetingId = await createStartedMeeting(page);
    const { page: author, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(author);
      await addQueueEntry(author, 'New Topic', 'A topic');
      await author.setViewportSize({ width: 390, height: 844 });
      const actions = queued(author).getByRole('button', { name: /^Actions for: / });
      // The page moving as it changes layout would close the menu.
      await actions.scrollIntoViewIfNeeded();
      await drawn(author);
      // By keyboard, as a click doesn't focus a button in every browser.
      await actions.press('Enter');
      await queued(author).getByRole('menuitem', { name: 'Edit', exact: true }).press('Enter');
      const sheet = author.getByRole('dialog', { name: 'New Topic' });
      await sheet.getByLabel('Topic description').fill('Reworded');
      await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
      await expect(queueSection(page, 'Speaking')).toContainText('A topic');
      await drawn(author);

      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(queueSection(author, 'You’re speaking')).toContainText('Reworded');
      await expect(author.getByRole('tabpanel', { name: 'Queue' })).toBeFocused();
    } finally {
      await context.close();
    }
  });

  for (const [place, goToTab] of [
    ['card', goToQueueTab],
    ['line above another tab', goToAgendaTab],
  ] as const) {
    test(`leaves the focus on the point of order written in it, in the ${place}`, async ({ page }) => {
      await createStartedMeeting(page);
      await goToTab(page);
      await raisePointOfOrder(page);
      await page.keyboard.type('No sound');
      await page.keyboard.press('Enter');
      await expect(pointsOfOrder(page)).toHaveText(/No sound/);
      await expect(pointsOfOrder(page)).toBeFocused();
      await page.keyboard.press('Tab');
      const edit = page.getByRole('button', { name: 'Edit your point of order' });
      await expect(edit).toBeFocused();

      await edit.press('Enter');
      await page.keyboard.press('Escape');
      await expect(pointsOfOrder(page)).toBeFocused();
    });
  }

  test('gives the focus back to the menu that opened it', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'A topic');
    await entryAction(queued(page).first(), 'Edit');
    const actions = queued(page).getByRole('button', { name: /^Actions for: / });
    await page.keyboard.type('Reworded');
    await page.keyboard.press('Enter');
    await expect(actions).toBeFocused();
    await expect(actions).toHaveAccessibleName('Actions for: Reworded');

    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 2');
    await chooseMenuAction(page, 'Actions for Item 2', 'Edit');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Actions for Item 2' })).toBeFocused();

    await page.getByRole('button', { name: 'Add an agenda epilogue' }).click();
    await page.getByRole('textbox', { name: 'Agenda epilogue' }).fill('See you in May.');
    await page.keyboard.press('ControlOrMeta+Enter');
    // The section is new, so the focus is on it, or on its menu if it was there
    // before the editor closed. Editing it again goes back to the menu.
    const epilogue = page.getByRole('region', { name: 'Agenda epilogue' });
    await expect(page.locator('section:focus-within')).toContainText('See you in May.');
    await chooseMenuAction(page, 'Epilogue actions', 'Edit');
    await epilogue.getByRole('button', { name: 'Cancel' }).click();
    await expect(epilogue.getByRole('button', { name: 'Epilogue actions' })).toBeFocused();
  });
});
