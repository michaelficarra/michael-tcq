/**
 * The meeting page on a phone, below Tailwind's `sm` breakpoint (40rem): a
 * one-row header and a tab bar along the bottom (UI review 7A); the entry
 * buttons docked in one row above a one-row chair dock, and the strips that
 * stand in for the now card once it scrolls away, and on the other tabs (7B);
 * and agenda rows that fit the width (7C); a tab bar that slides away while a
 * tab scrolls down (8B); and a sheet to write in, whether a queue topic, part of
 * the agenda, or a conclusion. See the PRD's Navigation, Entering the Queue,
 * Chair Dock, Agenda, and Dialogs sections. Also what a tablet, whose layout is
 * the wide one, has in common with a phone: no drag handles.
 */

import { test, expect, type Locator, type Page } from './fixtures.js';
import { stopClock } from './mocks.js';
import {
  activePoll,
  addAgendaItem,
  addQueueEntry,
  addSession,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseChairAction,
  chooseMenuAction,
  createMeeting,
  entryAction,
  expectDismissed,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  importAgenda,
  importedItems,
  meetingIdOf,
  nextNamed,
  openSecondContext,
  openStartDialog,
  queueSection,
  raisePointOfOrder,
  startDefaultPoll,
  startMeeting,
  swipe,
  switchUser,
  createStartedMeeting,
  drawn,
} from './helpers.js';

/** The bottom tab bar. */
function tabBar(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Meeting sections' });
}

/** The entry type buttons, docked at the foot of every tab. */
function entryButtons(page: Page): Locator {
  return page.getByRole('region', { name: 'Queue entry types' });
}

/** The compact chair dock's ⋯ button. */
function chairActions(page: Page): Locator {
  return chairDock(page).getByRole('button', { name: /^Chair actions/ });
}

/** Open the compact chair dock's ⋯ menu, returning it. */
async function openChairActions(page: Page): Promise<Locator> {
  await chairActions(page).click();
  const menu = page.getByRole('menu', { name: 'Chair actions' });
  await expect(menu).toBeVisible();
  return menu;
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('not laid out');
  return rect;
}

/**
 * Whether every button in `locator` sits on one row: their centres share a
 * line. Call it while no menu is open, as a menu's items are buttons too.
 *
 * It measures in one `evaluate` on the row, not `evaluateAll` on its
 * buttons: in Playwright's Firefox, the page crashes on the next query after
 * an `evaluateAll` on the chair dock's buttons.
 */
async function expectOneRow(locator: Locator) {
  const buttons = await locator.evaluate((row) =>
    Array.from(row.querySelectorAll('button'), (b) => {
      const { top, left, right } = b.getBoundingClientRect();
      return { centre: Math.round(top + b.offsetHeight / 2), left, right };
    }),
  );
  expect(buttons.length).toBeGreaterThan(0);
  expect(new Set(buttons.map(({ centre }) => centre)).size).toBe(1);
  // Within the window, as nothing scrolls the row sideways to bring the rest in.
  const width = locator.page().viewportSize()!.width;
  for (const { left, right } of buttons) {
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width + 0.5);
  }
}

/** Whether `upper` ends where `lower` starts. */
async function expectDirectlyAbove(upper: Locator, lower: Locator) {
  const a = await box(upper);
  const b = await box(lower);
  expect(a.y + a.height).toBeCloseTo(b.y, 0);
}

/**
 * Check that `text` isn't cut short. What would cut it is found by its style, as
 * it may be the text's own element or one further out, and measuring any other
 * would find nothing wrong.
 */
async function expectWhole(text: Locator) {
  const cutOff = await text.evaluate((element) => {
    let box: Element | null = element;
    while (box && getComputedStyle(box).textOverflow !== 'ellipsis') box = box.parentElement;
    if (!box) throw new Error('Nothing would cut this short');
    return box.scrollWidth - box.clientWidth;
  });
  expect(cutOff).toBeLessThanOrEqual(0);
}

/**
 * Check that neither the page, nor any tab, nor the header scrolls sideways.
 * Each tab scrolls in a box of its own, as does the header's row.
 */
async function expectNoSidewaysOverflow(page: Page) {
  const overflows = await page.evaluate(() => {
    const header = document.querySelector('[aria-label="Main navigation"]')!;
    // What scrolls in the header, rather than what it cuts short, as its title.
    const headerScrollers = [header, ...header.querySelectorAll('*')].filter((element) =>
      ['auto', 'scroll'].includes(getComputedStyle(element).overflowX),
    );
    return [document.documentElement, ...document.querySelectorAll('[data-tab-scroller]'), ...headerScrollers].map(
      (scroller) => scroller.scrollWidth - scroller.clientWidth,
    );
  });
  expect(Math.max(...overflows)).toBe(0);
}

/**
 * Fill the queue with `count` entries through Restore queue, from the chair
 * dock's ⋯ menu, so a long queue takes one round trip to make.
 */
async function fillQueue(page: Page, count: number) {
  const menu = await openChairActions(page);
  await menu.getByRole('menuitem', { name: 'Restore queue…' }).click();
  const lines = Array.from({ length: count }, (_, i) => `New Topic: Point number ${i + 1}`);
  await page.getByLabel(/Queue entries/).fill(lines.join('\n'));
  // Scrolled to well before it is pressed. The tab bar would otherwise take that
  // for the chair's own scrolling, and stow itself, moving the button mid-press.
  const restore = page.getByRole('button', { name: 'Restore queue' });
  await restore.scrollIntoViewIfNeeded();
  await drawn(page);
  await restore.click();
  await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(count);
}

test.describe('Phone layout', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.describe('7A: the header and the bottom tab bar', () => {
    test('the header is one row of logo, title, status, and avatar, and the views move to a bar along the bottom', async ({
      page,
    }) => {
      await createMeeting(page, { title: 'TC39 plenary' });
      const header = page.getByRole('navigation', { name: 'Main navigation' });
      await expect(header.getByText('TC39 plenary')).toBeVisible();
      await expect(header.getByRole('status')).toHaveText(/Live/);
      await expect(header.getByRole('tablist')).toHaveCount(0);
      await expect(header.getByRole('button', { name: 'Open menu' })).toHaveCount(0);
      expect((await box(header)).height).toBeLessThan(60);

      await expect(tabBar(page).getByRole('tab')).toHaveText(['Agenda', 'Queue', 'Log']);
      const bar = await box(tabBar(page));
      expect(bar.y + bar.height).toBeCloseTo(844, 0);

      await tabBar(page).getByRole('tab', { name: 'Log' }).click();
      await expect(page).toHaveURL(/#log$/);
      await expect(page.locator('#panel-log')).toBeVisible();
    });

    test('a long meeting title truncates between the logo and the status', async ({ page }) => {
      await createMeeting(page, { title: 'The 112th meeting of Ecma TC39, hosted remotely across many time zones' });
      const header = page.getByRole('navigation', { name: 'Main navigation' });
      const logo = await box(header.getByRole('link', { name: 'TCQ' }));
      const title = await box(header.getByText(/^The 112th meeting/));
      const status = await box(header.getByRole('status'));
      expect(logo.x).toBeGreaterThanOrEqual(0);
      expect(title.x).toBeGreaterThanOrEqual(logo.x + logo.width);
      expect(title.x + title.width).toBeLessThanOrEqual(status.x);
      await expectNoSidewaysOverflow(page);
    });

    test('More opens upwards, holding Help and the menu', async ({ page }) => {
      await createMeeting(page);
      const more = tabBar(page).getByRole('button', { name: 'More' });
      /** How a tab-bar item is coloured, which is how the active one is marked. */
      const colours = (item: Locator) =>
        item.evaluate((el) => {
          const { color, borderTopColor } = getComputedStyle(el);
          return { color, borderTopColor };
        });
      const active = await colours(tabBar(page).getByRole('tab', { selected: true }));
      expect(await colours(more)).not.toEqual(active);
      await more.click();
      const menu = page.getByRole('menu', { name: 'More' });
      // As it is drawn, which on a phone is without Present's keycap.
      await expect(menu.getByRole('menuitem')).toHaveText(
        ['Help', 'Share', 'Present', 'Preferences', 'Report an issue', 'Sign out'],
        { useInnerText: true },
      );
      const menuBox = await box(menu);
      expect(menuBox.y + menuBox.height).toBeLessThanOrEqual((await box(tabBar(page))).y);

      await menu.getByRole('menuitem', { name: 'Help' }).click();
      await expect(page.locator('#panel-help')).toBeVisible();
      // With Help open, More is marked as the active tab is.
      await expect.poll(() => colours(more)).toEqual(active);

      await more.click();
      await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Share' }).click();
      await expect(page.getByRole('dialog', { name: 'Invite participants' })).toBeVisible();
    });

    test('a participant’s entry buttons share one row, directly above the tab bar', async ({ page }) => {
      await createStartedMeeting(page);
      await switchUser(page, 'bob');
      await goToQueueTab(page);
      await expect(chairDock(page)).toHaveCount(0);
      await expect(entryButtons(page).getByRole('button')).toHaveCount(6);
      await expectOneRow(entryButtons(page));
      await expectDirectlyAbove(entryButtons(page), tabBar(page));
    });

    test('a chair’s entry buttons sit directly above the one-row dock, directly above the tab bar', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await expectOneRow(entryButtons(page));
      await expectOneRow(chairDock(page));
      await expectDirectlyAbove(entryButtons(page), chairDock(page));
      await expectDirectlyAbove(chairDock(page), tabBar(page));
    });

    test('the entry buttons and the dock stay at the foot of the Agenda tab, above the tab bar', async ({ page }) => {
      await createStartedMeeting(page);
      await goToAgendaTab(page);
      await expectDirectlyAbove(entryButtons(page), chairDock(page));
      await expectDirectlyAbove(chairDock(page), tabBar(page));
    });

    test('the last entry of a long queue scrolls clear of the bars', async ({ page }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 15);
      const last = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last();
      await last.scrollIntoViewIfNeeded();
      const lastBox = await box(last);
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual((await box(entryButtons(page))).y);
    });

    test('nothing overflows sideways on the Queue, Agenda, and Log tabs', async ({ page }) => {
      await createMeeting(page);
      await addSession(page, 'Morning session: proposals seeking stage advancement', 60);
      await addAgendaItem(page, 'Iterator helpers for Stage 4', ['admin', 'bob'], 30);
      await startMeeting(page);
      await fillQueue(page, 3);
      await expectNoSidewaysOverflow(page);
      await goToAgendaTab(page);
      await expectNoSidewaysOverflow(page);
      await goToLogTab(page);
      await expectNoSidewaysOverflow(page);
    });

    test('a link too long for the screen wraps, in names and topics alike', async ({ page }) => {
      const link = 'https://docs.google.com/presentation/d/1a2B3c4D5e6F7g8H9i0J1k2L3m4N5o6P7q8R9s0T1u2V/edit';
      await createMeeting(page);
      await addAgendaItem(page, `Slides: ${link}`, 'admin', 30);
      await startMeeting(page);
      await addQueueEntry(page, 'New Topic', `Called: ${link}`);
      await addQueueEntry(page, 'New Topic', `Waiting: ${link}`);
      await expectNoSidewaysOverflow(page);

      // The now card cuts off what doesn't fit it, so it never overflows.
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();
      const speaking = queueSection(page, 'Speaking');
      await expect(speaking).toContainText('Called: ');
      const card = await box(speaking);
      const topic = await box(speaking.getByRole('link', { name: link }));
      expect(topic.x + topic.width).toBeLessThanOrEqual(card.x + card.width);

      await goToAgendaTab(page);
      await expectNoSidewaysOverflow(page);
      await goToLogTab(page);
      await expect(page.getByRole('tabpanel', { name: 'Log' })).toContainText('Called: ');
      await expectNoSidewaysOverflow(page);
    });

    test('a wider window brings the tabs back to the top bar, the current one underlined', async ({ page }) => {
      await createMeeting(page);
      await goToQueueTab(page);
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(tabBar(page)).toHaveCount(0);

      const header = page.getByRole('navigation', { name: 'Main navigation' });
      const queueTab = header.getByRole('tab', { name: 'Queue' });
      await expect(queueTab).toHaveAttribute('aria-selected', 'true');
      const underline = header.getByRole('tablist').locator('[aria-hidden="true"]');
      await expect(underline).toHaveCSS('opacity', '1');
      const tab = await box(queueTab);
      const line = await box(underline);
      expect(line.x).toBeGreaterThanOrEqual(tab.x);
      expect(line.x + line.width).toBeLessThanOrEqual(tab.x + tab.width);
    });
  });

  test.describe('7B: the chair dock and the now strip', () => {
    test('Next speaker says who is up next, and calls them', async ({ page }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 1);
      const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
      await expect(nextSpeaker).toHaveAccessibleDescription(/^Up next: /);
      await nextSpeaker.click();
      await expect(page.getByRole('region', { name: 'Speaking' })).toContainText('Point number 1');
    });

    test('the ⋯ holds the agenda step, Create poll, and the queue’s actions, and says when the queue is closed', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      let menu = await openChairActions(page);
      await expect(menu.getByRole('menuitem')).toHaveText([
        'Conclude meeting',
        'Create poll',
        'Close queue',
        'Copy queue',
        'Restore queue…',
      ]);

      await menu.getByRole('menuitem', { name: 'Close queue' }).click();
      await expect(chairActions(page)).toHaveAccessibleName('Chair actions, queue closed');
      await expect(chairActions(page)).toHaveText('Closed');
      await expectOneRow(chairDock(page));

      menu = await openChairActions(page);
      await menu.getByRole('menuitem', { name: 'Open queue' }).click();
      await expect(chairActions(page)).toHaveAccessibleName('Chair actions');

      menu = await openChairActions(page);
      await menu.getByRole('menuitem', { name: 'Conclude meeting' }).click();
      await expect(page.getByRole('dialog', { name: /confirm agenda advancement/i })).toBeVisible();
    });

    test('Start meeting has the dock to itself before the meeting starts', async ({ page }) => {
      await createMeeting(page);
      await addAgendaItem(page, 'Iterator helpers: a name too long to fit beside another button');
      await goToQueueTab(page);
      const start = chairDock(page).getByRole('button', { name: 'Start meeting' });
      await expect(chairDock(page).getByRole('button')).toHaveCount(1);
      await expect(start).toContainText('1 · Iterator helpers');

      await expectNoSidewaysOverflow(page);

      const dialog = await openStartDialog(page);
      await expectNoSidewaysOverflow(page);
      await dialog.getByRole('button', { name: 'Start meeting' }).click();
      await expect(chairActions(page)).toBeVisible();
      await expect(start).toHaveCount(0);
    });

    test('the now card heads the speaker’s part “Speaking”, as in a wider window', async ({ page }) => {
      await createMeeting(page);
      await addAgendaItem(page, 'Iterator helpers', 'bob');
      await startMeeting(page);
      const heading = queueSection(page, 'Speaking').getByRole('heading', { name: 'Speaking', exact: true });
      // Text left to screen readers is clipped, so none of it counts as in view.
      await expect(heading).toBeInViewport({ ratio: 1 });
    });

    test('more +1s than there are faces for go below the current topic, rather than crowding it out', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await addQueueEntry(page, 'New Topic', 'I support this <EOM>');
      for (const supporter of ['alice', 'bob', 'carol', 'dave', 'erin']) {
        await switchUser(page, supporter);
        const plusOne = page.getByRole('button', { name: '+1 entry: I support this' });
        await plusOne.click();
        await expect(plusOne).toHaveAttribute('aria-pressed', 'true');
      }
      await switchUser(page, 'admin');
      const nextSpeaker = chairDock(page).getByRole('button', { name: /^Next speaker/ });
      await nextSpeaker.click();
      await expect(queueSection(page, 'Your message')).toContainText('I support this');
      await addQueueEntry(page, 'Reply', 'Me too');
      await nextSpeaker.click();

      const line = queueSection(page, 'Topic');
      const topic = line.getByTitle('I support this');
      const supporters = line.getByRole('group', { name: '+1s' });
      await expect(supporters).toContainText('and 1 more');
      await expectWhole(topic.getByText('I support this'));
      const above = await box(topic);
      expect((await box(supporters)).y).toBeGreaterThanOrEqual(above.y + above.height);
      await expectNoSidewaysOverflow(page);

      // There is room for both on 1 line in a wider window.
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect
        .poll(async () => (await box(supporters)).y - (await box(topic)).y)
        .toBeLessThan((await box(topic)).height);
    });

    test('a strip stands in for the now card once it scrolls away', async ({ page }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 15);
      const strip = page.locator('[data-now-strip]');
      await expect(strip).toHaveCount(0);

      await page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last().scrollIntoViewIfNeeded();
      await expect(strip).toBeVisible();
      await expect(strip).toHaveAttribute('aria-hidden', 'true');
      await expect(strip).toContainText('Item 1');

      await page.getByRole('region', { name: 'Agenda item' }).scrollIntoViewIfNeeded();
      await expect(strip).toHaveCount(0);
    });

    test.describe('with the now card further down than the screen reaches, below the points of order', () => {
      const strip = (page: Page) => page.locator('[data-now-strip]');
      /** The lines that stand in for the points of order, which go back up to them when pressed. */
      const lines = (page: Page) => page.locator('[data-points-of-order-overlay]');

      test.beforeEach(async ({ page }) => {
        await createStartedMeeting(page);
        // Each person can have only 1 up. The chair is last, to fill the queue.
        for (const who of ['bob', 'carol', 'admin']) {
          await switchUser(page, who);
          await goToQueueTab(page);
          await raisePointOfOrder(page, `No sound for ${who}, `.padEnd(200, 'nor for anybody else here, '));
        }
        await fillQueue(page, 8);
        await page.setViewportSize({ width: 390, height: 600 });
        await page.getByRole('region', { name: 'Points of Order' }).evaluate((el) => {
          el.closest('[data-tab-scroller]')!.scrollTop = 0;
        });
        await expect(page.locator('[data-now-card]')).not.toBeInViewport();
        await expect(strip(page)).toHaveCount(0);
      });

      test('the strip comes as the tab jumps past the card', async ({ page }) => {
        await addQueueEntry(page, 'New Topic', 'What I have to say');
        await expect(page.getByRole('listitem').filter({ hasText: 'What I have to say' })).toBeInViewport();
        await expect(strip(page)).toBeVisible();
      });

      test('the strip goes as the tab jumps back up past the card', async ({ page }) => {
        // By way of the card, which shows the strip as it goes off the top.
        await page.locator('[data-now-card]').evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
        await expect(page.locator('[data-now-card]')).toBeInViewport();
        await page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last().scrollIntoViewIfNeeded();
        await expect(strip(page)).toBeVisible();

        await lines(page).click({ position: { x: 60, y: 12 } });
        await expect(page.locator('[data-now-card]')).not.toBeInViewport();
        await expect(strip(page)).toHaveCount(0);
      });
    });

    test('a line under the header says who is speaking on every tab but Queue', async ({ page }) => {
      await createStartedMeeting(page);
      await addQueueEntry(
        page,
        'New Topic',
        'A point that is much too long to fit on the single line that the strip has',
      );
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();
      await expect(queueSection(page, 'Speaking')).toContainText('A point that is');

      const header = page.getByRole('navigation', { name: 'Main navigation' });
      const strip = page.locator('[data-speaker-strip]');
      await expect(strip).toHaveCount(0);
      const goToHelp = async () => {
        await tabBar(page).getByRole('button', { name: 'More' }).click();
        await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'Help' }).click();
        await expect(page.getByRole('tabpanel', { name: 'Help' })).toBeVisible();
      };
      for (const goToTab of [goToAgendaTab, goToLogTab, goToHelp]) {
        await goToTab(page);
        await expect(strip).toContainText('A point that is');
        await expectDirectlyAbove(header, strip);
        await expectDirectlyAbove(strip, page.getByRole('main'));
        // The topic is cut short, rather than taking another line, or pushing the timer off this one.
        const topicLines = await strip
          .getByText(/^A point that is/)
          .evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
        expect(topicLines).toBeLessThan(1.5);
        const timer = await box(strip.getByText(/^\d+:\d\d$/));
        expect(timer.x + timer.width).toBeLessThanOrEqual(390);
        await expectNoSidewaysOverflow(page);
      }
    });

    test('the strips give the speaker’s whole name, leaving out their organisation', async ({ page }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 12);
      // The longest name of any mock user, and one with an organisation.
      await switchUser(page, 'necccc');
      // Ahead of the rest.
      await addQueueEntry(page, 'Clarifying Question', 'A question too long to fit on the line beside the name');
      await switchUser(page, 'admin');
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();
      await expect(queueSection(page, 'Speaking')).toContainText('Szabolcs Szabolcsi-Toth (BinX Zrt)');

      const expectWholeName = async (strip: Locator) => {
        const name = strip.getByText('Szabolcs Szabolcsi-Toth', { exact: true });
        await expect(name).toBeVisible();
        await expect(strip.getByText('BinX Zrt')).toBeHidden();
        await expectWhole(name);
        await expectNoSidewaysOverflow(page);
      };
      await page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last().scrollIntoViewIfNeeded();
      await expectWholeName(page.locator('[data-now-strip]'));
      await goToAgendaTab(page);
      const strip = page.locator('[data-speaker-strip]');
      await expectWholeName(strip);

      // There is room for it in a wider window.
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(strip.getByText('BinX Zrt')).toBeVisible();
    });

    test('tapping the line that says who is speaking opens the Queue tab', async ({ page }) => {
      await createStartedMeeting(page);
      await goToAgendaTab(page);
      const strip = page.locator('[data-speaker-strip]');
      // The link is there for screen readers, taking no room from the line.
      expect((await box(strip.getByRole('link', { name: 'Queue' }))).width).toBeLessThanOrEqual(1);

      await strip.click();
      await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
    });

    test('an entry added at the top of a scrolled queue is in view, below the strip, once written', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 15);
      const rows = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      await rows.last().scrollIntoViewIfNeeded();
      await expect(page.locator('[data-now-strip]')).toBeVisible();

      // A Clarifying Question goes to the head of the queue, far above.
      await addQueueEntry(page, 'Clarifying Question', 'What does “chained” mean here?');
      const row = rows.filter({ hasText: 'What does “chained” mean here?' });
      await expect(row).toBeInViewport({ ratio: 1 });
      // Measured in 1 go, as the strip may go at any moment, once the entry has
      // scrolled into view.
      await expect
        .poll(() =>
          row.evaluate((entry) => {
            const strip = document.querySelector('[data-now-strip]');
            return !strip || entry.getBoundingClientRect().top >= strip.getBoundingClientRect().bottom - 1;
          }),
        )
        .toBe(true);
    });

    test('a toast sits above the entry buttons, the dock, and the tab bar', async ({ page }) => {
      await createStartedMeeting(page);
      // A restore too big to send in one message is refused with a toast
      // before anything is sent, leaving the chair on the Queue tab.
      const menu = await openChairActions(page);
      await menu.getByRole('menuitem', { name: 'Restore queue…' }).click();
      await page.getByLabel(/Queue entries/).fill(`New Topic: ${'a'.repeat(70_000)}`);
      await page.getByRole('button', { name: 'Restore queue' }).click();

      const toast = page.getByRole('alert').filter({ hasText: 'Couldn’t restore this much at once' });
      await expect(toast).toBeVisible();
      await expect
        .poll(async () => {
          const rect = await box(toast);
          return rect.y + rect.height;
        })
        .toBeLessThanOrEqual((await box(entryButtons(page))).y);
    });
  });

  // --- The sheet ---

  const sheetFor = (page: Page, title: string) => page.getByRole('dialog', { name: title, exact: true });

  /** Wait for the sheet to have slid into place, along the bottom edge of what is in view, `bottom`. */
  const expectRisen = (sheet: Locator, bottom = 844) =>
    expect
      .poll(async () => {
        const { x, y, width, height } = await box(sheet);
        return [x, width, Math.round(y + height)];
      })
      .toEqual([0, 390, bottom]);

  /** Where the top of a phone's keyboard is, once `raiseKeyboard` has. */
  const KEYBOARD_TOP = 844 - 336;

  /**
   * Cover the foot of the page as a phone's keyboard does. Headless browsers
   * have none, so the visual viewport is made to shrink as it does above one.
   */
  const raiseKeyboard = (page: Page) =>
    page.evaluate((top) => {
      const viewport = window.visualViewport!;
      Object.defineProperty(viewport, 'height', { configurable: true, value: top });
      viewport.dispatchEvent(new Event('resize'));
    }, KEYBOARD_TOP);

  /** Expect all of `part` to be in view above the keyboard. */
  async function expectAboveKeyboard(part: Locator) {
    const { y, height } = await box(part);
    expect(y).toBeGreaterThan(0);
    expect(y + height).toBeLessThanOrEqual(KEYBOARD_TOP);
  }

  /** Expect `field` to have text large enough that iOS doesn't zoom the page into it. */
  const expectNoZoom = (field: Locator) => expect(field).toHaveCSS('font-size', '16px');

  /** Expect the sheet's buttons, the first of which is `submit`, to fit a finger. */
  async function expectFingerSized(sheet: Locator, submit: string) {
    for (const name of [submit, 'Cancel']) {
      const { height } = await box(sheet.getByRole('button', { name, exact: true }));
      // Part way down a page, a height can come out a tiny fraction of a pixel short.
      expect(Math.round(height)).toBeGreaterThanOrEqual(44);
    }
  }

  test.describe('writing a queue entry’s topic', () => {
    const LONG_TOPIC = 'Could we agree on how null is handled, and settle that before anything else?';
    const queued = (page: Page) => page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    const field = (page: Page) => page.getByLabel('Topic description');

    /** Start an entry of the given type, and wait for its sheet. */
    async function startEntry(page: Page, type: 'New Topic' | 'Clarifying Question'): Promise<Locator> {
      await entryButtons(page).getByRole('button', { name: type, exact: true }).click();
      const sheet = sheetFor(page, type);
      await expect(field(page)).toBeFocused();
      await expectRisen(sheet);
      return sheet;
    }

    test.beforeEach(async ({ page }) => {
      await createStartedMeeting(page);
      await goToQueueTab(page);
    });

    test('a new entry is written in a sheet that names its type, shows all of it, and has buttons to fit a finger', async ({
      page,
    }) => {
      const sheet = await startEntry(page, 'New Topic');
      await expect(sheet).toContainText('You’re already in the queue');
      await expect(queued(page).filter({ hasText: 'Admin' })).toHaveCount(1);

      // The placeholder is selected, for typing to replace.
      await page.keyboard.type(LONG_TOPIC);
      await expect(field(page)).toHaveValue(LONG_TOPIC);
      expect(await field(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      await expectNoZoom(field(page));
      await expectFingerSized(sheet, 'Save');

      // Far more than fits scrolls within the field, and leaves the buttons in view.
      await field(page).fill('All of this is 1 topic. '.repeat(60));
      await expect(sheet.getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
      expect((await box(sheet)).y).toBeGreaterThanOrEqual(844 * 0.35 - 1);
      const scrolled = () => field(page).evaluate((el) => el.scrollTop);
      await field(page).evaluate((el) => (el.scrollTop = 0));
      await field(page).hover();
      await page.mouse.wheel(0, 200);
      await expect.poll(scrolled).toBeGreaterThan(50);

      await field(page).fill(LONG_TOPIC);
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(queued(page)).toContainText([LONG_TOPIC]);
      await expectNoSidewaysOverflow(page);
    });

    test('Edit opens the same sheet, with the whole of a long topic in view', async ({ page }) => {
      const topic = `${LONG_TOPIC} ${LONG_TOPIC}`;
      await addQueueEntry(page, 'New Topic', topic);
      await entryAction(queued(page).filter({ hasText: LONG_TOPIC }), 'Edit');
      const sheet = sheetFor(page, 'New Topic');
      await expect(sheet).toContainText('Editing your entry');
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue(topic);
      await expect.poll(() => field(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);

      // As opening an edit in a row does, it selects the topic to type over.
      await page.keyboard.type('Reworded');
      await page.keyboard.press('Enter');
      await expect(sheet).toBeHidden();
      await expect(queued(page)).toContainText(['Reworded']);
    });

    for (const [how, dismiss] of [
      ['Cancel', (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true }).click()],
      ['Esc', (page: Page) => page.keyboard.press('Escape')],
      ['a tap outside', (page: Page) => page.mouse.click(195, 80)],
      ['a swipe down', (page: Page) => swipe(page, page.getByRole('heading', { name: 'New Topic', exact: true }), 100)],
    ] as const) {
      test(`${how} takes a new entry out of the queue, but leaves a saved one as it was`, async ({ page }) => {
        const saved = queued(page).filter({ hasText: 'As saved' });
        await addQueueEntry(page, 'New Topic', 'As saved');
        await entryAction(saved, 'Edit');
        const sheet = sheetFor(page, 'New Topic');
        await expectRisen(sheet);
        await page.keyboard.type('Reworded');
        await dismiss(page);
        await expect(sheet).toBeHidden();
        await expect(saved).toHaveCount(1);

        await startEntry(page, 'New Topic');
        await page.keyboard.type('Half a tho');
        await expect(queued(page).filter({ hasText: 'Admin' })).toHaveCount(2);
        await dismiss(page);
        await expect(sheet).toBeHidden();
        await expect(queued(page).filter({ hasText: 'Admin' })).toHaveCount(1);
        await expect(saved).toHaveCount(1);
      });
    }

    test('a double tap on an entry button neither closes the sheet nor saves the placeholder', async ({ page }) => {
      const button = await box(entryButtons(page).getByRole('button', { name: 'New Topic', exact: true }));
      const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
      await page.mouse.click(x, y);
      await expect(sheetFor(page, 'New Topic')).toBeVisible();
      // Some of these land above the sheet as it slides up, and the rest on it.
      for (let i = 0; i < 4; i++) await page.mouse.click(x, y);
      await expectRisen(sheetFor(page, 'New Topic'));
      await expect(field(page)).toHaveValue('New Topic');
      await expect(queued(page).filter({ hasText: 'Admin' })).toHaveCount(1);
    });

    test('its buttons do nothing until it has been open for long enough to be meant', async ({ page }) => {
      await stopClock(page);
      const sheet = await startEntry(page, 'New Topic');
      const press = async (name: string) => {
        const { x, y, width, height } = await box(sheet.getByRole('button', { name }));
        await page.mouse.click(x + width / 2, y + height / 2);
      };
      for (const name of ['Save', 'Cancel']) await press(name);
      await expect(sheet).toBeVisible();
      await expect(field(page)).toHaveValue('New Topic');

      await page.clock.runFor(1000);
      await press('Save');
      await expect(sheet).toBeHidden();
      await expect(queued(page)).toContainText(['New Topic']);
    });

    test('it stays open, mid-word, when the entry is called', async ({ page, browser }) => {
      const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
      try {
        await author.setViewportSize({ width: 390, height: 844 });
        await goToQueueTab(author);
        const sheet = await startEntry(author, 'Clarifying Question');
        await author.keyboard.type('Could we set');
        // Any key that reached the page instead would run as a shortcut: R adds
        // a Reply, and F starts presentation mode.
        await Promise.all([
          author.keyboard.type('tle that first, before a reply', { delay: 50 }),
          chairDock(page)
            .getByRole('button', { name: /^Next speaker/ })
            .click(),
        ]);
        await expect(sheet).toContainText(
          'You’ve been called. Finish your Clarifying Question here, or just start speaking.',
        );
        await expect(field(author)).toBeFocused();
        await expect(field(author)).toHaveValue('Could we settle that first, before a reply');
        await expectRisen(sheet);

        await author.keyboard.press('Enter');
        await expect(sheet).toBeHidden();
        await expect(queueSection(page, 'Speaking')).toContainText('Could we settle that first, before a reply');
      } finally {
        await context.close();
      }
    });

    test('a poll that starts opens over it, and gives it back with the text once hidden', async ({ page, browser }) => {
      const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
      try {
        await author.setViewportSize({ width: 390, height: 844 });
        await goToQueueTab(author);
        const sheet = await startEntry(author, 'New Topic');
        await author.keyboard.type('Could we set');
        await startDefaultPoll(page);
        await expect(activePoll(author)).toBeVisible();
        // The entry being called meanwhile makes no difference.
        await activePoll(page).getByRole('button', { name: 'Hide' }).click();
        await chairDock(page)
          .getByRole('button', { name: /^Next speaker/ })
          .click();
        await expect(queueSection(page, 'Speaking')).toContainText('alice');
        await activePoll(author).getByRole('button', { name: 'Hide' }).click();
        await expect(activePoll(author)).toBeHidden();
        await expect(field(author)).toBeFocused();
        await author.keyboard.type('tle that first');
        await expect(field(author)).toHaveValue('Could we settle that first');
        await expect(sheet).toContainText('You’ve been called.');
      } finally {
        await context.close();
      }
    });

    test('it waits for a poll request to be written when undoing Next speaker brings it back', async ({
      page,
      browser,
    }) => {
      const { context, page: author } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'alice' });
      try {
        await author.setViewportSize({ width: 390, height: 844 });
        await goToQueueTab(author);
        await startEntry(author, 'New Topic');
        await author.keyboard.type('Half a topic');
        const nextSpeaker = chairDock(page).getByRole('button', { name: /^Next speaker/ });
        await nextSpeaker.click();
        await expect(queueSection(page, 'Speaking')).toContainText('alice');
        await nextSpeaker.click();
        await expect(author.getByRole('dialog')).toHaveCount(0);

        await entryButtons(author).getByRole('button', { name: 'Request poll' }).click();
        const request = author.getByRole('dialog', { name: 'Request poll' });
        const question = request.getByRole('textbox', { name: /topic/i });
        await question.pressSequentially('Shall');
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(queueSection(page, 'Speaking')).toContainText('alice');
        await expect(author.getByRole('tabpanel', { name: 'Queue', includeHidden: true })).toContainText('alice');
        await author.keyboard.type(' we?');
        await expect(question).toHaveValue('Shall we?');

        await request.getByRole('button', { name: 'Cancel' }).click();
        await expect(field(author)).toHaveValue('Half a topic');
        await expect(field(author)).toBeFocused();
      } finally {
        await context.close();
      }
    });

    test('going back to another tab puts it away, and it is there again on the Queue tab', async ({ page }) => {
      await goToAgendaTab(page);
      const sheet = await startEntry(page, 'New Topic');
      await page.keyboard.type('Could we');
      await page.goBack();
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
      await expect(sheet).toBeHidden();
      // Nothing is left over the page, which can still be used.
      await goToQueueTab(page);
      await expect(sheet).toBeVisible();
      await expect(field(page)).toHaveValue('Could we');
    });

    test('it sits on top of the keyboard, with the field and the buttons in view', async ({ page }) => {
      const sheet = await startEntry(page, 'New Topic');
      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);

      // However long the topic.
      await field(page).fill('All of this is 1 topic. '.repeat(60));
      for (const part of [
        sheet.getByRole('heading', { name: 'New Topic' }),
        field(page),
        sheet.getByRole('button', { name: 'Save' }),
      ]) {
        await expectAboveKeyboard(part);
      }
    });
  });

  test.describe('editing the agenda', () => {
    test.beforeEach(async ({ page }) => {
      await createMeeting(page);
      await addAgendaItem(page, 'Iterator helpers', 'admin', 30);
    });

    test('an item is edited in the sheet, above the keyboard, over its row as it was', async ({ page }) => {
      await chooseMenuAction(page, 'Actions for Iterator helpers', 'Edit');
      const sheet = sheetFor(page, 'Edit agenda item');
      await expectRisen(sheet);
      const name = sheet.getByLabel('Agenda item name');
      const presenters = sheet.getByLabel('Presenters');
      await expect(name).toBeFocused();
      await expect(agendaRows(page).first()).toContainText('Iterator helpers');
      for (const field of [name, presenters, sheet.getByLabel('Estimate in minutes')]) await expectNoZoom(field);
      await expectFingerSized(sheet, 'Save');

      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);
      for (const part of [name, presenters, sheet.getByRole('button', { name: 'Save' })])
        await expectAboveKeyboard(part);

      // The suggestions too, though there is no room for them below the field.
      await presenters.pressSequentially('adm');
      const suggestions = page.getByRole('listbox');
      await expect(suggestions).toBeVisible();
      await expectAboveKeyboard(suggestions);
      // Esc puts them away before it cancels the form.
      await presenters.press('Escape');
      await expect(suggestions).toBeHidden();
      await expect(sheet).toBeVisible();
      await presenters.fill('');

      await name.fill('Iterator helpers for Stage 4');
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(agendaRows(page).first()).toContainText('Iterator helpers for Stage 4');
      await expect(page.getByRole('button', { name: 'Actions for Iterator helpers for Stage 4' })).toBeFocused();
      await expectNoSidewaysOverflow(page);
    });

    test('an item with many presenters scrolls, leaving the buttons above the keyboard', async ({ page }) => {
      await chooseMenuAction(page, 'Actions for Iterator helpers', 'Edit');
      const sheet = sheetFor(page, 'Edit agenda item');
      await expectRisen(sheet);
      const presenters = sheet.getByLabel('Presenters');
      for (let i = 1; i <= 12; i++) {
        await presenters.fill(`A presenter with a name that fills a line ${i}`);
        await presenters.press('Enter');
      }
      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);
      for (const part of [
        sheet.getByRole('heading', { name: 'Edit agenda item' }),
        sheet.getByRole('button', { name: 'Save' }),
      ]) {
        await expectAboveKeyboard(part);
      }
      const estimate = sheet.getByLabel('Estimate in minutes');
      await estimate.scrollIntoViewIfNeeded();
      await expectAboveKeyboard(estimate);
    });

    test('a new item or session says which row it goes below', async ({ page }) => {
      await addAgendaItem(page, 'Decimal');
      await chooseMenuAction(page, 'Actions for Iterator helpers', 'Add session below');
      const session = sheetFor(page, 'Add session');
      await expect(session).toContainText('Below “Iterator helpers”');
      await expectFingerSized(session, 'Add');
      await page.keyboard.type('Afternoon');
      await session.getByLabel('Capacity').fill('90');
      await page.keyboard.press('Enter');
      await expect(session).toBeHidden();
      await expect(agendaRows(page)).toContainText(['Iterator helpers', 'Afternoon', 'Decimal']);
    });

    test('a phone turned on its side keeps what was typed, in place, and back', async ({ page }) => {
      await page.getByRole('button', { name: 'Add an agenda prologue' }).click();
      const sheet = sheetFor(page, 'Prologue');
      const field = page.getByLabel('Agenda prologue', { exact: true }).and(page.getByRole('textbox'));
      await expectRisen(sheet);
      await expectNoZoom(field);
      await page.keyboard.type('Welcome, ');

      await page.setViewportSize({ width: 844, height: 390 });
      await expect(sheet).toBeHidden();
      await expect(field).toBeFocused();
      await page.keyboard.type('all');

      await page.setViewportSize({ width: 390, height: 844 });
      await expectRisen(sheet);
      await expect(field).toBeFocused();
      await page.keyboard.type(', to the plenary');
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText('Welcome, all, to the plenary');
    });

    test('of 2 drafts in place, the one being typed in is in the sheet once the window narrows', async ({ page }) => {
      await page.setViewportSize({ width: 844, height: 390 });
      await page.getByRole('button', { name: 'Add an agenda prologue' }).click();
      await page.keyboard.type('Welcome');
      await page.getByRole('button', { name: 'Add an agenda epilogue' }).click();
      await page.keyboard.type('Thank you');

      await page.setViewportSize({ width: 390, height: 844 });
      const epilogue = sheetFor(page, 'Epilogue');
      await expectRisen(epilogue);
      await page.keyboard.type(' all');
      await epilogue.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText('Thank you all');
      // The other follows it.
      await expectRisen(sheetFor(page, 'Prologue'));
      await expect(sheetFor(page, 'Prologue').getByRole('textbox')).toHaveValue('Welcome');
    });
  });

  test.describe('correcting a conclusion', () => {
    const conclusion = (page: Page) => page.getByRole('region', { name: /Iterator helpers/ });
    const field = (page: Page) => page.getByRole('textbox', { name: 'Conclusion' });
    const editButton = (page: Page) => conclusion(page).getByRole('button', { name: 'Edit conclusion' });

    test.beforeEach(async ({ page }) => {
      // The dock has a button for each step only in a wider window.
      await page.setViewportSize({ width: 1280, height: 844 });
      await createMeeting(page);
      await addAgendaItem(page, 'Iterator helpers');
      await addAgendaItem(page, 'Decimal');
      await startMeeting(page);
      await advanceAgenda(page, 'Stage 3');
      await goToLogTab(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(tabBar(page)).toBeVisible();
    });

    async function openSheet(page: Page) {
      // With a key, as not every browser gives a button that is clicked the focus.
      await editButton(page).press('Enter');
      const sheet = sheetFor(page, 'Conclusion');
      await expect(field(page)).toBeFocused();
      await expectRisen(sheet);
      return sheet;
    }

    for (const [how, dismiss] of [
      ['Esc', (page: Page) => page.keyboard.press('Escape')],
      ['a tap outside', (page: Page) => page.mouse.click(195, 80)],
      [
        'a swipe down',
        (page: Page) => swipe(page, page.getByRole('heading', { name: 'Conclusion', exact: true }), 100),
      ],
    ] as const) {
      test(`${how} closes the sheet unless the text has changed, which only Cancel discards`, async ({ page }) => {
        const sheet = await openSheet(page);
        await expect(sheet).toContainText('Iterator helpers');
        await expect(field(page)).toHaveValue('Stage 3');
        // The sheet holds back a tap that follows its opening too closely.
        await expect(async () => {
          await dismiss(page);
          await expect(sheet).toBeHidden({ timeout: 500 });
        }).toPass();
        await expect(editButton(page)).toBeFocused();

        await expectDismissed(page, 'Conclusion');
        await openSheet(page);
        await page.keyboard.type(', with reviewers');
        // Twice, as a browser may let a page refuse only the first.
        for (let i = 0; i < 2; i++) {
          await dismiss(page);
          await expectRisen(sheet);
          await expect(field(page)).toHaveValue('Stage 3, with reviewers');
        }

        await sheet.getByRole('button', { name: 'Cancel' }).click();
        await expect(sheet).toBeHidden();
        await expect(conclusion(page)).toContainText('Conclusion: Stage 3');
        await expect(conclusion(page)).not.toContainText('reviewers');
      });
    }

    test('an editor that opened in place moves to the sheet as the window narrows, and then closes to its button', async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 844 });
      await expect(tabBar(page)).toHaveCount(0);
      await editButton(page).press('Enter');
      await expect(field(page)).toBeFocused();

      await page.setViewportSize({ width: 390, height: 844 });
      const sheet = sheetFor(page, 'Conclusion');
      await expectRisen(sheet);
      await expect(field(page)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(editButton(page)).toBeFocused();
    });

    test('a long one scrolls in its field, above the keyboard, and is saved', async ({ page }) => {
      const sheet = await openSheet(page);
      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);
      await expectNoZoom(field(page));
      await expectFingerSized(sheet, 'Save');
      await field(page).fill(`${'A line of it.\n'.repeat(40)}The last line.`);
      for (const part of [
        sheet.getByRole('heading', { name: 'Conclusion' }),
        field(page),
        sheet.getByRole('button', { name: 'Save' }),
      ]) {
        await expectAboveKeyboard(part);
      }
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(conclusion(page)).toContainText('The last line.');
    });

    test('a long one that another chair saves meanwhile scrolls too, below the field', async ({ page, browser }) => {
      const sheet = await openSheet(page);
      await page.keyboard.type(', with reviewers');
      const { context, page: other } = await openSecondContext(browser, meetingIdOf(page));
      try {
        await goToLogTab(other);
        await editButton(other).click();
        await field(other).fill(`${'One sentence of it. '.repeat(120)}The last of it.`);
        await other.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(field(other)).toHaveCount(0);
      } finally {
        await context.close();
      }
      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);
      const theirs = sheet.getByRole('alert');
      await expect(theirs).toContainText('Saving replaces their version');
      for (const part of [field(page), theirs, sheet.getByRole('button', { name: 'Save' })]) {
        await expectAboveKeyboard(part);
      }
      await expect
        .poll(() =>
          theirs.evaluate((text) => {
            text.scrollTop = text.scrollHeight;
            return text.scrollTop;
          }),
        )
        .toBeGreaterThan(0);
    });
  });

  test.describe('ending an agenda item', () => {
    const dialogFor = (page: Page) => page.getByRole('dialog', { name: /confirm agenda advancement/i });
    const conclusionButton = (page: Page, name: 'Add a conclusion' | 'Edit conclusion') =>
      dialogFor(page).getByRole('button', { name });
    const field = (page: Page) => page.getByRole('textbox', { name: 'Conclusion' });

    test.beforeEach(async ({ page }) => {
      await createStartedMeeting(page);
      await goToQueueTab(page);
      await fillQueue(page, 2);
      await chooseChairAction(page, 'Conclude meeting');
      await expect(dialogFor(page)).toBeVisible();
    });

    /** Open the sheet from the dialog, whose button is called `name`. */
    async function openSheet(page: Page, name: 'Add a conclusion' | 'Edit conclusion') {
      // With a key, as not every browser gives a button that is clicked the focus.
      await conclusionButton(page, name).press('Enter');
      const sheet = sheetFor(page, 'Conclusion');
      await expect(field(page)).toBeFocused();
      await expectRisen(sheet);
      return sheet;
    }

    test('everything that the step does is in view, with no keyboard, and a conclusion is written above one', async ({
      page,
    }) => {
      const dialog = dialogFor(page);
      const confirm = dialog.getByRole('button', { name: 'Conclude meeting' });
      // A focused field would bring up the keyboard.
      await expect(dialog.getByRole('heading', { name: 'Conclude meeting' })).toBeFocused();
      await expect(dialog.getByRole('textbox')).toHaveCount(0);
      for (const part of [dialog.getByText('This clears 2 entries from the queue.'), confirm]) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
      const add = conclusionButton(page, 'Add a conclusion');
      // Once the dialog has finished growing into place.
      await expect.poll(async () => Math.round((await box(add)).height)).toBeGreaterThanOrEqual(44);

      const sheet = await openSheet(page, 'Add a conclusion');
      await raiseKeyboard(page);
      await expectRisen(sheet, KEYBOARD_TOP);
      await expectNoZoom(field(page));
      await expectFingerSized(sheet, 'Save');
      await field(page).fill(`${'A line of it.\n'.repeat(40)}The last line.`);
      for (const part of [
        sheet.getByRole('heading', { name: 'Conclusion' }),
        field(page),
        sheet.getByRole('button', { name: 'Save' }),
      ]) {
        await expectAboveKeyboard(part);
      }
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();

      // Back in the dialog, which a long conclusion doesn't fill.
      await expect(conclusionButton(page, 'Edit conclusion')).toBeFocused();
      await expect(dialog).toContainText('A line of it.');
      await expect(confirm).toBeInViewport({ ratio: 1 });
      // It takes a tap only a moment after the sheet has closed.
      await expect(dialog).toHaveAttribute('closedby', 'any');
      await confirm.click();
      await expect(dialog).toBeHidden();
      await goToLogTab(page);
      await expect(page.getByRole('tabpanel', { name: 'Log' })).toContainText('The last line.');
    });

    for (const [how, dismiss] of [
      ['Esc', (page: Page) => page.keyboard.press('Escape')],
      ['a tap outside', (page: Page) => page.mouse.click(195, 80)],
    ] as const) {
      test(`${how} closes the sheet, and not the dialog under it`, async ({ page }) => {
        const sheet = await openSheet(page, 'Add a conclusion');
        // The sheet holds back a tap that follows its opening too closely.
        await expect(async () => {
          if (await sheet.isVisible()) await dismiss(page);
          await expect(sheet).toBeHidden({ timeout: 500 });
        }).toPass();
        await expect(conclusionButton(page, 'Add a conclusion')).toBeFocused();
        await expect(dialogFor(page)).toBeVisible();
      });
    }

    test('a double tap on Save neither closes the dialog under it nor presses its button', async ({ page }) => {
      await stopClock(page);
      const sheet = await openSheet(page, 'Add a conclusion');
      await page.keyboard.type('Stage 3');
      const centre = async (button: Locator) => {
        const { x, y, width, height } = await box(button);
        return [x + width / 2, y + height / 2] as const;
      };
      const save = await centre(sheet.getByRole('button', { name: 'Save' }));
      // Save is below the dialog here, but how tall the keyboard is decides what it is over.
      await page.mouse.dblclick(...save);
      await expect(sheet).toBeHidden();
      const confirm = dialogFor(page).getByRole('button', { name: 'Conclude meeting' });
      await page.mouse.click(...(await centre(confirm)));
      await expect(dialogFor(page)).toContainText('Stage 3');

      await page.clock.runFor(1000);
      await page.mouse.click(...(await centre(confirm)));
      await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    });

    test('the sheet goes with the dialog when another chair ends the item first', async ({ page, browser }) => {
      const { context, page: other } = await openSecondContext(browser, meetingIdOf(page), { asUser: 'admin' });
      try {
        await openSheet(page, 'Add a conclusion');
        await page.keyboard.type('Stage 3');
        await chooseChairAction(other, 'Conclude meeting');
        await dialogFor(other).getByRole('button', { name: 'Conclude meeting' }).click();
        await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeFocused();
      } finally {
        await context.close();
      }
    });
  });

  test('the dialog that advances the agenda has room for a long name, and for what else it offers', async ({
    page,
  }) => {
    const name =
      'Error.captureStackTrace for Stage 3, with a discussion of whether the own-property or the accessor form ' +
      'should be standardised';
    await createMeeting(page);
    for (const item of ['Iterator join', name, 'Amount']) await addAgendaItem(page, item);
    await startMeeting(page);
    await fillQueue(page, 2);
    await chooseChairAction(page, 'Next agenda item');

    const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
    const starting = nextNamed(dialog, name);
    await expect(starting).toBeVisible();
    const list = dialog.getByRole('combobox', { name: 'Change what comes next' });
    for (const part of [starting, list, dialog.getByRole('button', { name: 'Advance' })]) {
      await expect(part).toBeInViewport({ ratio: 1 });
    }

    // The list lies over all of the button drawn for it, within its border, so a tap anywhere there opens it.
    await expect(dialog).toContainText('Change…');
    // Measured once the dialog has finished opening, as it grows until then.
    await dialog.evaluate((d) => Promise.all(d.getAnimations().map((animation) => animation.finished)));
    const [taps, button] = [await box(list), await box(list.locator('..'))];
    expect(taps.width).toBeCloseTo(button.width - 2, 0);
    expect(taps.height).toBeCloseTo(button.height - 2, 0);
    await list.click({ trial: true });

    await list.selectOption({ label: 'Amount' });
    await expect(nextNamed(dialog, 'Amount')).toBeVisible();
    await dialog.getByRole('button', { name: 'Advance' }).click();
    await expect(queueSection(page, 'Agenda item')).toContainText('Amount');
  });

  test.describe('7C: agenda rows that fit', () => {
    test.beforeEach(async ({ page }) => {
      await createMeeting(page);
      await addSession(page, 'Morning session: proposals seeking stage advancement', 60);
      await addAgendaItem(page, 'Iterator helpers for Stage 4', 'admin', 30);
      await addAgendaItem(page, 'Pattern matching');
    });

    test('a long session name wraps, with the free time and the bar beneath it', async ({ page }) => {
      const session = agendaRows(page).first();
      const name = session.getByText('Morning session: proposals seeking stage advancement');
      const status = session.getByText(/free/);
      const nameBox = await box(name);
      // Wrapped onto a second line, rather than truncated.
      expect(nameBox.height).toBeGreaterThan(30);
      expect((await box(status)).y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1);
    });

    test('items aren’t indented, have no drag handles, and show their estimates, then presenters, beneath their names', async ({
      page,
    }) => {
      await expect(page.getByLabel(/^Drag to reorder/)).toHaveCount(0);
      const session = await box(agendaRows(page).first());
      const item = agendaRows(page).nth(1);
      expect((await box(item)).x).toBeCloseTo(session.x, 0);
      const name = await box(item.getByText('Iterator helpers for Stage 4'));
      const estimate = await box(item.getByText('30m'));
      expect(estimate.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
      // In the same order as in a wider window.
      const presenter = await box(item.getByText('Admin'));
      expect(presenter.x).toBeGreaterThanOrEqual(estimate.x + estimate.width);
    });

    test('Move to… reorders a row', async ({ page }) => {
      await chooseMenuAction(page, 'Actions for Pattern matching', 'Move to…');
      const dialog = page.getByRole('dialog', { name: 'Move “Pattern matching”' });
      await dialog.getByLabel('Position').selectOption({ label: 'At the start' });
      await dialog.getByRole('button', { name: 'Move' }).click();
      await expect(agendaRows(page).first()).toContainText('Pattern matching');
    });
  });

  test('queue entries have no drag handles, and move from their menus', async ({ page }) => {
    await createStartedMeeting(page);
    await fillQueue(page, 3);
    await expect(page.getByLabel(/^Drag to reorder/)).toHaveCount(0);

    const rows = queueSection(page, 'Speaker queue').getByRole('listitem');
    const third = rows.filter({ hasText: 'Point number 3' });
    await entryAction(third, 'To the top of New Topics');
    await expect(rows).toContainText(['Point number 3', 'Point number 1', 'Point number 2']);

    await entryAction(third, 'Move to…');
    const dialog = page.getByRole('dialog', { name: 'Move “Point number 3”' });
    await dialog.getByLabel('Position').selectOption({ label: 'After 2, “Point number 1”' });
    await dialog.getByRole('button', { name: 'Move' }).click();
    await expect(rows).toContainText(['Point number 1', 'Point number 3', 'Point number 2']);
  });

  test.describe('8B: a tab bar that steps aside', () => {
    /**
     * Scroll the Queue tab by `dy` pixels with the wheel, from the middle of
     * the screen. A wheel gesture makes many scroll events, but each of
     * Playwright's wheel turns makes one, and the first can arrive before
     * the wheel event, so the tab bar can't tell where it started from (see
     * useStowOnScroll). So this turns the wheel twice.
     */
    async function scrollQueue(page: Page, dy: number) {
      await page.mouse.move(195, 400);
      await page.mouse.wheel(0, dy / 2);
      await page.mouse.wheel(0, dy / 2);
    }

    test('the tab bar slides away as a tab scrolls down, leaving the footer, and comes back as it scrolls up', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 15);
      await expect(tabBar(page)).toBeInViewport();

      await scrollQueue(page, 400);
      await expect(tabBar(page)).not.toBeInViewport();
      // The entry buttons and the dock take the tab bar's room, rather than
      // sitting over a gap where it was.
      await expect
        .poll(async () => {
          const dock = await box(chairDock(page));
          return Math.round(dock.y + dock.height);
        })
        .toBe(844);
      await expectDirectlyAbove(entryButtons(page), chairDock(page));

      await scrollQueue(page, -100);
      await expect(tabBar(page)).toBeInViewport();
      await expect
        .poll(async () => {
          const bar = await box(tabBar(page));
          return Math.round(bar.y + bar.height);
        })
        .toBe(844);
    });

    test('a stowed tab bar comes back once the tab has nothing left to scroll', async ({ page, browser }) => {
      const meetingId = await createStartedMeeting(page);
      await fillQueue(page, 15);
      await scrollQueue(page, 400);
      await expect(tabBar(page)).not.toBeInViewport();

      // The queue is cleared from another window, after which there is no scrolling up
      // to bring the bar back.
      const { page: other, context } = await openSecondContext(browser, meetingId, { asUser: 'admin' });
      await chooseChairAction(other, 'Conclude meeting');
      const dialog = other.getByRole('dialog', { name: /confirm agenda advancement/i });
      await dialog.getByRole('button', { name: 'Conclude meeting' }).click();
      await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
      await expect(tabBar(page)).toBeInViewport();
      await context.close();
    });

    test('a stowed tab bar comes back while it holds keyboard focus, and on a switch of tab', async ({ page }) => {
      await createStartedMeeting(page);
      await fillQueue(page, 15);
      await scrollQueue(page, 400);
      await expect(tabBar(page)).not.toBeInViewport();

      await page.keyboard.press('Tab');
      await tabBar(page).getByRole('tab', { name: 'Agenda' }).focus();
      await expect(tabBar(page)).toBeInViewport();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/#agenda$/);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(tabBar(page)).toBeInViewport();
    });

    test('it slides away though one of its tabs was the last thing tapped, so a menu opened at the foot of the agenda stays open', async ({
      page,
    }) => {
      await createStartedMeeting(page);
      await importAgenda(page, importedItems(30));
      await tabBar(page).getByRole('tab', { name: 'Agenda' }).click();
      const addMenu = page.getByRole('button', { name: 'More ways to add' });
      // Once down the page, and once to its end.
      await scrollQueue(page, 400);
      await expect(addMenu).not.toBeInViewport();
      await scrollQueue(page, 10_000);
      await expect(addMenu).toBeInViewport();
      await expect(tabBar(page)).not.toBeInViewport();

      await addMenu.click();
      await expect(page.getByRole('menu')).toBeVisible();
      // For longer than the bar takes to slide away.
      await page.waitForTimeout(400);
      await expect(page.getByRole('menu')).toBeVisible();
    });

    for (const [when, isFocusedFirst] of [
      ['before the tab was scrolled down', true],
      ['once the bar had slid away', false],
    ] as const) {
      test(`a menu stays open as the keyboard focus leaves the tab bar, which it reached ${when}`, async ({ page }) => {
        await createStartedMeeting(page);
        await importAgenda(page, importedItems(30));
        const tab = tabBar(page).getByRole('tab', { name: 'Agenda' });
        await tab.click();
        // Only after a key press does focusing it count as the keyboard's doing.
        const focusByKeyboard = async () => {
          await page.keyboard.press('Tab');
          await tab.focus();
        };
        if (isFocusedFirst) await focusByKeyboard();
        await scrollQueue(page, 400);
        await scrollQueue(page, 10_000);
        const addMenu = page.getByRole('button', { name: 'More ways to add' });
        await expect(addMenu).toBeInViewport();
        if (!isFocusedFirst) {
          await expect(tabBar(page)).not.toBeInViewport();
          await focusByKeyboard();
        }
        await expect(tabBar(page)).toBeInViewport({ ratio: 1 });

        await addMenu.click();
        await expect(page.getByRole('menu')).toBeVisible();
        // For longer than the bar takes to slide away.
        await page.waitForTimeout(400);
        await expect(page.getByRole('menu')).toBeVisible();

        // The bar still goes once the tab is next scrolled down.
        await page.keyboard.press('Escape');
        await scrollQueue(page, -400);
        await scrollQueue(page, 400);
        await expect(tabBar(page)).not.toBeInViewport();
      });
    }
  });
});

test.describe('Phone layout at 360px', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test('a chair’s entry buttons and dock each fit one row, with nothing overflowing', async ({ page }) => {
    await createStartedMeeting(page);
    await fillQueue(page, 2);
    await expectOneRow(entryButtons(page));
    await expectOneRow(chairDock(page));
    await expectNoSidewaysOverflow(page);

    // "Closed" takes room from Next speaker's preview, not from the row.
    const menu = await openChairActions(page);
    await menu.getByRole('menuitem', { name: 'Close queue' }).click();
    await expect(chairActions(page)).toHaveText('Closed');
    await expectOneRow(chairDock(page));
    await expectNoSidewaysOverflow(page);
  });

  test('a participant’s 6 entry buttons fit one row, with Reply as an arrow', async ({ page }) => {
    await createStartedMeeting(page);
    await switchUser(page, 'bob');
    const buttons = entryButtons(page).getByRole('button');
    await expect(buttons).toHaveCount(6);
    await expect(entryButtons(page).getByRole('button', { name: 'Reply' })).toHaveText('');
    await expect(entryButtons(page).getByRole('button', { name: 'New Topic' })).toHaveText('Topic');
    await expect(entryButtons(page).getByRole('button', { name: 'Clarifying Question' })).toHaveText('Question');
    await expectOneRow(entryButtons(page));
    await expectNoSidewaysOverflow(page);

    // Reply's label comes back once there is room for it.
    await page.setViewportSize({ width: 480, height: 780 });
    await expect(entryButtons(page).getByRole('button', { name: 'Reply' })).toHaveText('Reply');
    await expectOneRow(entryButtons(page));
  });
});

test.describe('Phone layout at 320px', () => {
  // A dialog grows as it opens, unless the user prefers less motion, and would
  // be measured on the way.
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

  test('the ✕ of a poll option has room for a fingertip, clear of its label and of the next ✕', async ({ page }) => {
    await createStartedMeeting(page);
    await chooseChairAction(page, 'Create poll');
    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog.getByRole('button', { name: 'Remove option' }).first()).toBeVisible();

    // The labels and the ✕s, each in the order of the options.
    const [labels, removes] = await dialog.evaluate((el) =>
      ['Option label', 'Remove option'].map((name) =>
        Array.from(el.querySelectorAll(`[aria-label="${name}"]`), (control) => {
          const { top, bottom, left, right } = control.getBoundingClientRect();
          return { top, bottom, left, right };
        }),
      ),
    );
    expect(removes.length).toBe(labels.length);
    expect(removes.length).toBeGreaterThan(1);
    for (const [i, { top, bottom, left, right }] of removes.entries()) {
      expect(right - left).toBeGreaterThanOrEqual(36);
      expect(bottom - top).toBeGreaterThanOrEqual(36);
      expect(left).toBeGreaterThanOrEqual(labels[i].right);
      if (i > 0) expect(top).toBeGreaterThanOrEqual(removes[i - 1].bottom);
    }
  });
});

// Wide enough for the computer's layout, but touch is its only pointer.
test.describe('Tablet', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test('neither the agenda nor the queue has drag handles, and both move entries from their menus', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'T1');
    await addQueueEntry(page, 'New Topic', 'T2');
    // Its width isn't why there are none, as it isn't laid out for a phone.
    await expect(tabBar(page)).toHaveCount(0);
    await expect(page.getByLabel(/^Drag to reorder/)).toHaveCount(0);
    const rows = queueSection(page, 'Speaker queue').getByRole('listitem');
    await entryAction(rows.filter({ hasText: 'T2' }), 'To the top of New Topics');
    await expect(rows).toContainText(['T2', 'T1']);

    await goToAgendaTab(page);
    await addSession(page, 'Morning', 60);
    await addAgendaItem(page, 'Alpha');
    await expect(page.getByLabel(/^Drag to reorder/)).toHaveCount(0);
    await chooseMenuAction(page, 'Actions for Alpha', 'Move to…');
    const dialog = page.getByRole('dialog', { name: 'Move “Alpha”' });
    await dialog.getByLabel('Position').selectOption({ label: 'At the start' });
    await dialog.getByRole('button', { name: 'Move' }).click();
    await expect(agendaRows(page).first()).toContainText('Alpha');
  });
});
