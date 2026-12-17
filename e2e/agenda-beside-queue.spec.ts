/**
 * PRD → Queue → The Agenda Beside the Queue.
 */

import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  addAgendaItem,
  addQueueEntry,
  advanceAgenda,
  advancePastItems,
  agendaRows,
  chooseMenuAction,
  createMeeting,
  drawn,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  importAgenda,
  importedItems,
  importSessions,
  leftEdge,
  openSecondContext,
  startMeeting,
} from './helpers.js';

/** The narrowest window, in CSS pixels, with room for the panel. */
const ROOM = 1152;
/** How much of the bottom of the list fades out, in CSS pixels. */
const FADE = 36;

const panel = (page: Page): Locator => page.getByRole('complementary', { name: 'Agenda' });
/** The panel's scrolling list, as opposed to the `list` inside it. */
const scroller = (page: Page): Locator => panel(page).getByRole('group', { name: 'Agenda items' });
const rows = (page: Page): Locator => panel(page).getByRole('listitem');
const current = (page: Page): Locator => page.getByRole('region', { name: 'Agenda item' });
const show = (page: Page): Locator => page.getByRole('button', { name: 'Show the agenda' });
const hide = (page: Page): Locator => page.getByRole('button', { name: 'Hide the agenda' });
const backToTop = (page: Page): Locator => page.getByRole('button', { name: 'Back to top' });

/** A started meeting with a long agenda, on the Queue tab. */
async function startLongMeeting(page: Page) {
  await createMeeting(page);
  await importSessions(page, 6);
  await startMeeting(page);
}

/** Advance the agenda from item number `from` to item number `to`. */
async function advanceTo(page: Page, from: number, to: number) {
  await advancePastItems(page, to - from);
  await expect(current(page)).toContainText(`Item ${to}`);
}

const scrollTop = (locator: Locator) => locator.evaluate((el) => Math.round(el.scrollTop));

/** Whether `inner` lies within `outer`, to the nearest pixel. */
async function expectWithin(inner: Locator, outer: Locator) {
  await expect(async () => {
    const a = (await inner.boundingBox())!;
    const b = (await outer.boundingBox())!;
    expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
    expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
  }).toPass({ timeout: 5_000 });
}

test.describe('The agenda beside the queue', () => {
  test('is open in a wide window, starting at the current session', async ({ page }) => {
    await startLongMeeting(page);
    await expect(rows(page).first()).toContainText('Session 1');

    await advanceTo(page, 1, 6);
    await expect(rows(page).first()).toContainText('Session 2');
    // The session's finished item stays; the session before it is gone.
    await expect(rows(page).nth(1)).toContainText('Item 5');
    await expect(rows(page).filter({ hasText: 'Session 1' })).toHaveCount(0);

    // The current item is in the panel alone, beside the speaker and queue.
    await expect(panel(page).getByRole('region', { name: 'Agenda item' })).toContainText('Item 6');
    await expect(current(page)).toHaveCount(1);
    const panelBox = (await panel(page).boundingBox())!;
    const speaking = (await page.getByRole('region', { name: 'Speaking' }).boundingBox())!;
    expect(panelBox.width).toBe(384);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(speaking.x);
  });

  test('a session’s name looks as it does on the Agenda tab and in the Log', async ({ page }) => {
    await startLongMeeting(page);
    const look = (name: Locator) =>
      name.evaluate((el) => {
        const { color, fontSize, fontWeight, letterSpacing, textTransform } = getComputedStyle(el);
        return { color, fontSize, fontWeight, letterSpacing, textTransform };
      });
    const beside = await look(rows(page).first().getByText('Session 1', { exact: true }));

    await goToAgendaTab(page);
    expect(await look(agendaRows(page).first().getByText('Session 1', { exact: true }))).toEqual(beside);
    await goToLogTab(page);
    expect(await look(page.getByRole('heading', { name: 'Session 1', exact: true }))).toEqual(beside);
  });

  test('marks the items that the user presents at their left edge, with every number in line', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Under way', 'otheruser');
    await addAgendaItem(page, 'Mine');
    await addAgendaItem(page, 'Theirs', 'otheruser');
    await startMeeting(page);
    await goToQueueTab(page);

    const row = (name: string) => rows(page).filter({ hasText: name });
    expect(await leftEdge(row('Mine'))).not.toBeNull();
    expect(await leftEdge(row('Theirs'))).toBeNull();
    expect(await leftEdge(row('Under way'))).toBeNull();
    const numberAt = async (name: string, number: string) =>
      (await row(name).getByText(number, { exact: true }).boundingBox())!.x;
    expect(await numberAt('Mine', '2')).toBe(await numberAt('Theirs', '3'));

    await advanceAgenda(page);
    await expect(current(page)).toContainText('Mine');
    expect(await leftEdge(row('Mine'))).not.toBeNull();
  });

  test('closes from anywhere on its header, and opens from anywhere on the now card’s agenda line', async ({
    page,
  }) => {
    await startLongMeeting(page);
    const header = (await panel(page).getByRole('heading', { name: 'Agenda', exact: true }).boundingBox())!;
    await page.mouse.click(header.x + header.width - 4, header.y + header.height / 2);
    await expect(panel(page)).toBeHidden();
    await expect(current(page)).toContainText('Item 1');

    const line = (await current(page).boundingBox())!;
    await page.mouse.click(line.x + line.width - 8, line.y + 8);
    await expect(panel(page)).toBeVisible();

    // A second click in the same place undoes the first.
    const button = (await hide(page).boundingBox())!;
    const middle = [button.x + button.width / 2, button.y + button.height / 2] as const;
    await page.mouse.click(...middle);
    await expect(panel(page)).toBeHidden();
    await page.mouse.click(...middle);
    await expect(panel(page)).toBeVisible();
  });

  test('the agenda line shows who its presenters are on hover, and opens from them too', async ({ page }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'Item 1', 'admin');
    await startMeeting(page);
    await hide(page).click();

    // Hovering checks that nothing covers the name, and so its tooltip.
    const presenter = current(page).getByTitle('@admin · github');
    await presenter.hover();
    await presenter.click();
    await expect(panel(page)).toBeVisible();
  });

  test('the agenda line leaves links in the item’s name working', async ({ page, context }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'Read the [notes](https://example.com/notes)');
    await context.route('https://example.com/**', (route) => route.fulfill({ body: 'Notes' }));
    await startMeeting(page);

    await hide(page).click();
    const popup = page.waitForEvent('popup');
    await current(page).getByRole('link', { name: 'notes' }).click();
    expect((await popup).url()).toBe('https://example.com/notes');
    await expect(panel(page)).toBeHidden();
  });

  test.describe('and the window’s width', () => {
    test('it goes in a narrower window, with its switch, and comes back as the window widens', async ({ page }) => {
      await startLongMeeting(page);
      await page.setViewportSize({ width: ROOM, height: 720 });
      await expect(panel(page)).toBeVisible();

      await page.setViewportSize({ width: ROOM - 1, height: 720 });
      await expect(panel(page)).toBeHidden();
      await expect(show(page)).toBeHidden();
      await expect(current(page)).toContainText('Item 1');

      await page.setViewportSize({ width: ROOM, height: 720 });
      await expect(panel(page)).toBeVisible();
    });

    test('once closed, it stays closed at every width', async ({ page }) => {
      await startLongMeeting(page);
      await hide(page).click();
      for (const width of [ROOM - 1, 1600, ROOM]) {
        await page.setViewportSize({ width, height: 720 });
        await expect(show(page)).toBeVisible({ visible: width >= ROOM });
        await expect(panel(page)).toBeHidden();
      }
    });

    test('a page loaded in a narrow window has it open once there is room', async ({ page }) => {
      await startLongMeeting(page);
      await page.setViewportSize({ width: 800, height: 720 });
      await page.reload();
      await expect(current(page)).toContainText('Item 1');
      await expect(panel(page)).toBeHidden();

      await page.setViewportSize({ width: 1280, height: 720 });
      await expect(panel(page)).toBeVisible();
    });

    test('closing it lasts until the page is loaded again', async ({ page }) => {
      await startLongMeeting(page);
      await hide(page).click();
      await goToLogTab(page);
      await goToQueueTab(page);
      await expect(show(page)).toBeVisible();

      await page.reload();
      await expect(panel(page)).toBeVisible();
    });
  });

  test.describe('scrolling', () => {
    test('the list scrolls on its own, whole, and Back to top returns from it', async ({ page }) => {
      await startLongMeeting(page);
      await expect(backToTop(page)).toBeHidden();

      await scroller(page).hover();
      await page.mouse.wheel(0, 300);
      await expect(backToTop(page)).toBeVisible();
      // The current item scrolls away with the rest.
      await expect(current(page)).not.toBeInViewport();

      await backToTop(page).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => scrollTop(scroller(page))).toBe(0);
      await expect(backToTop(page)).toBeHidden();
      await expect(scroller(page)).toBeFocused();
    });

    test('from the keyboard, its last row scrolls clear of the fade', async ({ page }) => {
      await startLongMeeting(page);
      await scroller(page).focus();
      await page.keyboard.press('End');
      const last = rows(page).last();
      await expect(last).toContainText('Item 24');
      await expect(async () => {
        const row = (await last.boundingBox())!;
        const list = (await scroller(page).boundingBox())!;
        expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height - FADE);
      }).toPass({ timeout: 5_000 });
    });

    test('nothing but the list and the queue scrolls, at any size', async ({ page }) => {
      await startLongMeeting(page);
      await addQueueEntry(page, 'New Topic', 'A topic');
      for (const size of [
        { width: 1440, height: 900 },
        { width: ROOM, height: 500 },
        { width: ROOM, height: 360 },
      ]) {
        await page.setViewportSize(size);
        // Once the page has laid itself out for the new size, which it does
        // in part after the browser's own layout.
        await drawn(page);
        // Measured, as headless browsers draw no scrollbars to look for.
        const scrolling = await page.evaluate(() =>
          [...document.querySelectorAll('*')]
            .filter(
              (el) =>
                el.scrollHeight > el.clientHeight + 1 &&
                (el === document.documentElement || /auto|scroll/.test(getComputedStyle(el).overflowY)),
            )
            .map((el) =>
              el.matches('[role="group"][aria-label="Agenda items"]')
                ? 'Agenda items'
                : el.matches('#panel-queue [data-tab-scroller]')
                  ? 'Queue'
                  : el.outerHTML.slice(0, 120),
            ),
        );
        expect(scrolling.filter((name) => name !== 'Agenda items' && name !== 'Queue')).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
          0,
        );
      }
    });

    test('returns to the current item when the agenda moves on', async ({ page }) => {
      await startLongMeeting(page);
      await scroller(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await expect(backToTop(page)).toBeVisible();

      await advanceTo(page, 1, 2);
      await expect.poll(() => scrollTop(scroller(page))).toBe(0);
      await expectWithin(current(page), scroller(page));
    });

    test('keeps the current item in view as a chair moves it', async ({ browser, page }) => {
      const meetingId = await createMeeting(page);
      await importAgenda(page, importedItems(40));
      await startMeeting(page);
      const { page: other, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
      try {
        await goToQueueTab(other);
        await expectWithin(current(other), scroller(other));
        await goToAgendaTab(page);
        for (const [action, row] of [
          ['To the bottom of the agenda', rows(other).last()],
          ['To the top of the agenda', rows(other).first()],
        ] as const) {
          await chooseMenuAction(page, 'Actions for Item 1', action);
          await expect(row).toHaveAttribute('aria-current', 'true');
          await expectWithin(current(other), scroller(other));
        }
      } finally {
        await context.close();
      }
    });

    test('keeps the current item in view as the list gets shorter, and then stays there', async ({ page }) => {
      await createMeeting(page);
      // In a session after the first, what is listed is only part of the agenda.
      await importAgenda(page, [
        { type: 'session', name: 'Morning', capacity: 60 },
        ...importedItems(1),
        { type: 'session', name: 'Afternoon', capacity: 600 },
        ...importedItems(20, 1),
      ]);
      await startMeeting(page);
      await advanceTo(page, 1, 7);
      await addQueueEntry(page, 'New Topic', 'Who is next');
      const bottomOf = async (locator: Locator) => {
        const { y, height } = (await locator.boundingBox())!;
        return y + height;
      };
      const item = rows(page).filter({ has: current(page) });
      const roomBelow = (await bottomOf(scroller(page))) - (await bottomOf(item));
      expect(roomBelow).toBeGreaterThan(FADE);
      expect(await scrollTop(scroller(page))).toBe(0);

      // Short enough for the item to reach 10px into the fade.
      const { width, height } = page.viewportSize()!;
      await page.setViewportSize({ width, height: height - Math.round(roomBelow) + FADE - 10 });
      await expect.poll(() => scrollTop(scroller(page))).toBeGreaterThanOrEqual(9);
      const scrolledTo = await scrollTop(scroller(page));
      expect(scrolledTo).toBeLessThanOrEqual(11);

      await page.locator('body').press('s');
      await expect(page.getByRole('region', { name: 'speaking' })).toContainText('Who is next');
      await drawn(page);
      expect(await scrollTop(scroller(page))).toBe(scrolledTo);
    });

    test('scrolls only as far as keeps the current item in view as its session goes over capacity', async ({
      page,
    }) => {
      await createMeeting(page);
      await importAgenda(page, [{ type: 'session', name: 'Afternoon', capacity: 310 }, ...importedItems(10)]);
      await startMeeting(page);
      await advanceTo(page, 1, 6);
      const item = rows(page).filter({ has: current(page) });
      /** How far above the bottom of the list the current item ends. */
      const roomBelow = async () => {
        const [list, row] = [(await scroller(page).boundingBox())!, (await item.boundingBox())!];
        return list.y + list.height - (row.y + row.height);
      };
      // Just above where the list fades.
      const { width, height } = page.viewportSize()!;
      await page.setViewportSize({ width, height: height - Math.round(await roomBelow()) + FADE + 4 });
      await expect.poll(roomBelow).toBeLessThan(FADE + 6);
      expect(await scrollTop(scroller(page))).toBe(0);

      // The session's bar then has a line more, to say where its capacity is.
      const header = rows(page).first();
      const before = (await header.boundingBox())!.height;
      await importAgenda(page, [{ type: 'topic', name: 'A long one', duration: 300 }]);
      await expect(rows(page)).toHaveCount(12);
      await drawn(page);
      const grownBy = (await header.boundingBox())!.height - before;
      expect(grownBy).toBeGreaterThan(5);
      expect(await scrollTop(scroller(page))).toBeGreaterThan(0);
      expect(await scrollTop(scroller(page))).toBeLessThanOrEqual(grownBy);
      expect(await roomBelow()).toBeGreaterThanOrEqual(FADE - 1);
    });

    test('keeps what is being read where it is as a chair moves another item in view', async ({ browser, page }) => {
      const meetingId = await createMeeting(page);
      await importAgenda(page, importedItems(50));
      await startMeeting(page);
      const { page: other, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
      try {
        await goToQueueTab(other);
        await goToAgendaTab(page);
        const item = (number: number) =>
          rows(other).filter({ has: other.getByText(`Item ${number}`, { exact: true }) });
        const top = async (number: number) => (await item(number).boundingBox())!.y;
        // The row that the browser holds on to isn't always the first in view, so
        // the first moves, then the second of those then in view, and so on. The
        // rows below one that goes close up, so what stays is the first that is left.
        for (const [first, moved, read] of [
          [8, 8, 9],
          [12, 13, 12],
          [16, 18, 16],
          [20, 23, 20],
        ]) {
          await item(first).evaluate((row) => {
            const list = row.closest('[role=group]')!;
            list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - 2;
          });
          await drawn(other);
          const place = await top(read);

          await chooseMenuAction(page, `Actions for Item ${moved}`, 'To the top of the agenda');
          await expect(rows(other).first()).toContainText(`Item ${moved}`);
          await drawn(other);
          expect(Math.abs((await top(read)) - place), `as Item ${moved} moves`).toBeLessThanOrEqual(1);
        }
      } finally {
        await context.close();
      }
    });

    test('opens at the current item when that is out of view from the top', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 480 });
      await createMeeting(page);
      await importAgenda(page, importedItems(20));
      await startMeeting(page);
      await advanceTo(page, 1, 12);

      await expectWithin(current(page), scroller(page));
      await expect(backToTop(page)).toBeVisible();
      // The pill floats above the item rather than over it.
      const pill = (await backToTop(page).boundingBox())!;
      expect(pill.y + pill.height).toBeLessThanOrEqual((await current(page).boundingBox())!.y);

      // And again each time it opens.
      await backToTop(page).click();
      await expect(backToTop(page)).toBeHidden();
      await hide(page).click();
      await show(page).click();
      await expectWithin(current(page), scroller(page));
    });
  });

  test('shows the whole agenda before the meeting starts, and goes once it has concluded', async ({ page }) => {
    await createMeeting(page);
    await importSessions(page, 1);
    await goToQueueTab(page);
    await expect(panel(page)).toContainText('Waiting for the meeting to start…');
    await expect(rows(page)).toHaveCount(5);

    // The card has the switch while the panel is closed.
    const card = page.getByRole('region', { name: 'This meeting hasn’t started' });
    await expect(card).toBeVisible();
    await hide(page).click();
    await expect(panel(page)).toBeHidden();
    await card.getByRole('button', { name: 'Show the agenda' }).click();
    await expect(panel(page)).toBeVisible();

    await startMeeting(page);
    await advanceTo(page, 1, 4);
    await advanceAgenda(page);
    await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expect(show(page)).toBeHidden();
  });

  test('is left out while the agenda has no items', async ({ page }) => {
    await createMeeting(page);
    await goToQueueTab(page);
    await expect(page.getByText('No agenda yet')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expect(show(page)).toBeHidden();
  });

  test.describe('from the keyboard', () => {
    test('A opens and closes it, on the Queue tab alone', async ({ page }) => {
      await startLongMeeting(page);
      await page.locator('body').press('a');
      await expect(panel(page)).toBeHidden();
      await page.locator('body').press('a');
      await expect(panel(page)).toBeVisible();

      await goToAgendaTab(page);
      await page.locator('body').press('a');
      await goToQueueTab(page);
      await expect(panel(page)).toBeVisible();
    });

    test('its switch keeps focus as it moves between the panel and the now card', async ({ page }) => {
      await startLongMeeting(page);
      await hide(page).focus();
      await page.keyboard.press('Enter');
      await expect(show(page)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(hide(page)).toBeFocused();
    });

    test('its switch keeps focus as another chair starts the meeting', async ({ browser, page }) => {
      const meetingId = await createMeeting(page);
      await importSessions(page, 1);
      await goToQueueTab(page);
      await hide(page).focus();
      await page.keyboard.press('Enter');
      await expect(show(page)).toBeFocused();

      const other = await openSecondContext(browser, meetingId);
      try {
        await startMeeting(other.page);
      } finally {
        await other.context.close();
      }
      await expect(current(page)).toContainText('Item 1');
      await expect(show(page)).toBeFocused();
    });

    test('closing it leaves the queue where it was scrolled to', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 360 });
      await startLongMeeting(page);
      for (const topic of ['First', 'Second', 'Third']) await addQueueEntry(page, 'New Topic', topic);
      const queue = page.locator('#panel-queue [data-tab-scroller]');
      await queue.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      expect(await scrollTop(queue)).toBeGreaterThan(0);

      // Where the entries are in the window, rather than `scrollTop`: closing
      // the panel puts the agenda line back above them, and browsers scroll by
      // its height to keep them where they were.
      const entries = page.getByRole('list', { name: 'Queued speakers' });
      const top = () => entries.evaluate((el) => el.getBoundingClientRect().top);
      const before = await top();
      // `locator.focus()` would have WebKit scroll a moment later, to whatever
      // has the focus by then. If Enter came first, that would be the switch
      // that replaces this one, at the top of the queue.
      await hide(page).evaluate((button) => button.focus({ preventScroll: true }));
      await page.keyboard.press('Enter');
      await expect(show(page)).toBeFocused();
      // Any scroll that the new switch's focus causes may be a moment late too.
      await drawn(page);
      expect(Math.abs((await top()) - before)).toBeLessThan(1);
    });
  });
});
