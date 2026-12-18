/**
 * Multi-context Playwright tests. Each spec opens a second browser
 * context and asserts behaviour that depends on real cross-client
 * propagation through the live server.
 *
 * Coverage groups:
 *   - broadcast convergence: a mutation in one context appears in another
 *   - reading along: a reader's page stays where it is as others change the lists
 *   - role changes: becoming a chair, or ceasing to be one, while in the meeting
 *   - simultaneous-action races: precondition guards under real browser-level concurrency
 *   - presence/identity: connection counts and user-switch propagation
 *   - network disruption: offline / reconnect behaviour
 */

import { expect, test, type Browser, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  addAgendaItem,
  addChair,
  addQueueEntry,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseFromQueueMenu,
  chooseMenuAction,
  createMeeting,
  drawn,
  entryAction,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  importAgenda,
  importedItems,
  interceptSocket,
  openSecondContext,
  meetingIdOf,
  createStartedMeeting,
  deleteEntry,
  startDefaultPoll,
  startMeeting,
  openManageChairs,
  pickUpByKeyboard,
  queueSection,
  raisePointOfOrder,
  resumeMeeting,
} from './helpers.js';

// ---------------------------------------------------------------------------
// Broadcast convergence — one context mutates, the other observes.
// ---------------------------------------------------------------------------

test.describe('broadcast convergence', () => {
  test('agenda:add in one context becomes visible in another', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await goToAgendaTab(page);

    const second = await openSecondContext(browser, meetingId);
    try {
      await second.page.getByRole('tab', { name: 'Agenda' }).click();

      await addAgendaItem(page, 'Cross-context item');

      // The second context should pick up the broadcast and render
      // the new item without any reload.
      const secondAgendaPanel = second.page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(secondAgendaPanel.getByText('Cross-context item')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('queue:add in one context becomes visible in another', async ({ browser, page }) => {
    await createStartedMeeting(page);

    const meetingId = meetingIdOf(page);

    // The second context joins as a different mock user so it's a pure
    // viewer of the author's entry. If both contexts shared an identity,
    // each would treat the freshly-added pending entry as their own and
    // auto-open its inline editor — the viewer would never fall through
    // to display mode, so the saved topic would only live in the input's
    // `value` (which `getByText` doesn't match).
    const second = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      await goToQueueTab(second.page);

      await addQueueEntry(page, 'New Topic', 'Cross-context topic');

      await expect(second.page.getByText('Cross-context topic')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('speaker advance in one context updates the current-speaker UI in another', async ({ browser, page }) => {
    await createStartedMeeting(page);

    const meetingId = meetingIdOf(page);

    // Add an entry the chair can advance into.
    await addQueueEntry(page, 'New Topic', 'first speaker topic');

    const second = await openSecondContext(browser, meetingId);
    try {
      await goToQueueTab(second.page);
      // Pre-condition: second context sees the entry in the queue
      // before the advance.
      await expect(second.page.getByText('first speaker topic')).toBeVisible();

      await page.getByRole('button', { name: 'Next speaker' }).click();

      // The topic leaves the queue and is spoken to.
      await expect(queueSection(second.page, 'Speaking')).toContainText('first speaker topic');
      const secondQueueList = second.page.getByRole('list', { name: 'Queued speakers' });
      await expect(secondQueueList.getByText('first speaker topic')).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a poll started in one context appears in another', async ({ browser, page }) => {
    await createStartedMeeting(page);

    const meetingId = meetingIdOf(page);

    const second = await openSecondContext(browser, meetingId);
    try {
      // Both contexts are looking at the same current agenda item, so both
      // will see the poll.
      await goToQueueTab(second.page);

      await startDefaultPoll(page);

      // Both contexts now see the poll. The chair sees the chair view;
      // another chair (same identity) sees the same.
      await expect(activePoll(second.page)).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Reading along — a reader's page stays where it is as others change the lists.
// ---------------------------------------------------------------------------

test.describe('reading along while others make changes', () => {
  /** Scroll `row` to just below the top of its tab, so that the tab's first rows are out of view. */
  async function readFrom(row: Locator) {
    await row.evaluate((el) => {
      const scroller = el.closest('[data-tab-scroller]')!;
      scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 2;
    });
    await drawn(row.page());
  }

  /** How far `row` is from the top of the window, once the page has settled. */
  async function placeOf(row: Locator): Promise<number> {
    await drawn(row.page());
    return (await row.boundingBox())!.y;
  }

  /** Expect `row` to be where it was, at `place`, or within a pixel, as browsers may scroll only by whole ones. */
  async function expectStillAt(row: Locator, place: number) {
    expect(Math.abs((await placeOf(row)) - place)).toBeLessThanOrEqual(1);
  }

  test('the Agenda tab stays where it is as a chair moves an item that is in view', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, importedItems(40));
    await goToAgendaTab(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToAgendaTab(second.page);
      const rows = second.page.getByRole('list', { name: 'Agenda items' }).getByRole('listitem');
      const rowOf = (name: string) => rows.filter({ has: second.page.getByText(name, { exact: true }) });

      // Both an item further down the page and the one at the top of it.
      for (const [moved, kept] of [
        ['Item 18', 'Item 15'],
        ['Item 15', 'Item 16'],
      ]) {
        await readFrom(rowOf('Item 15'));
        const place = await placeOf(rowOf(kept));
        await chooseMenuAction(page, `Actions for ${moved}`, 'To the top of the agenda');
        await expect(rows.first()).toContainText(moved);
        await expectStillAt(rowOf(kept), place);
      }
    } finally {
      await second.context.close();
    }
  });

  test('the Agenda tab stays where it is as a session fills up above', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, [{ type: 'session', name: 'Morning', capacity: 750 }, ...importedItems(45)]);
    await goToAgendaTab(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToAgendaTab(second.page);
      // The heading over the items that don't fit is the first row in view, and
      // moves up past 2 of them as the added item takes their time.
      const overflow = second.page.getByRole('listitem', { name: 'Over capacity' });
      await readFrom(overflow);
      const next = second.page.getByRole('listitem').filter({ hasText: 'Item 26' });
      const place = await placeOf(next);
      await chooseMenuAction(page, 'Actions for Item 2', 'Add item below');
      await page.getByLabel('Agenda item name').fill('Added');
      await page.getByLabel('Estimate', { exact: true }).fill('60');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(second.page.getByText('Added', { exact: true })).toBeAttached();
      await expectStillAt(next, place);
    } finally {
      await second.context.close();
    }
  });

  test('the Agenda tab stays where it is as an item is added out of view, between it and the form being written in', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, importedItems(40));
    await goToAgendaTab(page);
    // Another window of the chair's.
    const second = await openSecondContext(browser, meetingId);
    try {
      await goToAgendaTab(second.page);
      await second.page.getByRole('button', { name: 'Add item', exact: true }).click();
      const field = second.page.getByLabel('Agenda item name');
      await field.fill('Half of a na');
      const item = second.page.getByRole('listitem').filter({ has: second.page.getByText('Item 10', { exact: true }) });
      await readFrom(item);
      await expect(field).not.toBeInViewport();
      const place = await placeOf(item);

      await chooseMenuAction(page, 'Actions for Item 35', 'Add item below');
      await page.getByLabel('Agenda item name').fill('Added');
      await page.getByRole('button', { name: 'Add', exact: true }).click();
      await expect(second.page.getByText('Added', { exact: true })).toBeAttached();
      await expectStillAt(item, place);
      await expect(field).toBeFocused();
    } finally {
      await second.context.close();
    }
  });

  test('the Agenda tab stays where it is as its list of sessions comes and goes with the width of the window, and as the prologue then grows', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, [
      { type: 'session', name: 'Morning', capacity: 600 },
      ...importedItems(20),
      { type: 'session', name: 'Afternoon', capacity: 600 },
      ...importedItems(20, 20),
    ]);
    await goToAgendaTab(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToAgendaTab(second.page);
      const list = second.page.getByRole('navigation', { name: 'Contents' });
      await expect(list).toBeVisible();
      const item = second.page.getByRole('listitem').filter({ has: second.page.getByText('Item 15', { exact: true }) });
      const prologue = page.getByRole('textbox', { name: /agenda prologue/i });
      for (const [width, lists, openEditor, lines] of [
        [900, 0, () => page.getByRole('button', { name: 'Add an agenda prologue' }).click(), 5],
        [1280, 1, () => chooseMenuAction(page, 'Prologue actions', 'Edit'), 10],
      ] as const) {
        await readFrom(item);
        const place = await placeOf(item);
        await second.page.setViewportSize({ width, height: 720 });
        await expect(list).toHaveCount(lists);
        await expectStillAt(item, place);

        await openEditor();
        await prologue.fill(Array.from({ length: lines }, (_, i) => `Line ${i + 1}`).join('\n\n'));
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(second.page.getByText(`Line ${lines}`, { exact: true })).toBeAttached();
        await expectStillAt(item, place);
      }
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays where it is as a chair turns an entry in view into a Clarifying Question', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const rowOf = (on: Page, topic: string) =>
        on
          .getByRole('list', { name: 'Queued speakers' })
          .getByRole('listitem')
          .filter({ has: on.getByText(topic, { exact: true }) });

      await readFrom(rowOf(second.page, 'Queued 12'));
      const place = await placeOf(rowOf(second.page, 'Queued 12'));
      await entryAction(rowOf(page, 'Queued 14'), 'Clarifying Question');
      await expect(second.page.locator('[data-queue-group]').first()).toHaveText('Clarifying Questions · 1');
      await expectStillAt(rowOf(second.page, 'Queued 12'), place);
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays where it is as an entry is deleted out of view, between it and the one being written', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const rowOf = (on: Page, topic: string) =>
        on
          .getByRole('list', { name: 'Queued speakers' })
          .getByRole('listitem')
          .filter({ has: on.getByText(topic, { exact: true }) });
      await expect(rowOf(second.page, 'Queued 24')).toBeAttached();
      await second.page
        .getByRole('region', { name: 'Queue entry types' })
        .getByRole('button', { name: 'New Topic' })
        .click();
      const field = second.page.getByLabel('Topic description');
      await field.fill('Half of a to');
      await readFrom(rowOf(second.page, 'Queued 5'));
      await expect(field).not.toBeInViewport();
      const place = await placeOf(rowOf(second.page, 'Queued 5'));

      await deleteEntry(rowOf(page, 'Queued 22'));
      await expect(rowOf(second.page, 'Queued 22')).toHaveCount(0);
      await expectStillAt(rowOf(second.page, 'Queued 5'), place);
      await expect(field).toBeFocused();
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays where it is as the entry being written is moved, out of view', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const rows = (on: Page) => on.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      const rowOf = (on: Page, topic: string) => rows(on).filter({ has: on.getByText(topic, { exact: true }) });
      await expect(rowOf(second.page, 'Queued 24')).toBeAttached();
      await addQueueEntry(second.page, 'New Topic', 'Mine');
      await entryAction(rowOf(second.page, 'Mine'), 'Edit');
      const field = second.page.getByLabel('Topic description');
      await field.fill('Half of a to');

      // Up past others, and down past them again. Moving a row can mean taking
      // it out of the page and putting it back, with its focus.
      for (const [end, place] of [
        ['top', 0],
        ['bottom', 24],
      ] as const) {
        await readFrom(rowOf(second.page, 'Queued 8'));
        await expect(field).not.toBeInViewport();
        const readingAt = await placeOf(rowOf(second.page, 'Queued 8'));
        await entryAction(rowOf(page, 'Mine'), `To the ${end} of New Topics`);
        await expect(rows(second.page).nth(place).getByLabel('Topic description')).toBeAttached();
        await expectStillAt(rowOf(second.page, 'Queued 8'), readingAt);
        await expect(field).toBeFocused();
        await expect(field).toHaveValue('Half of a to');
      }
    } finally {
      await second.context.close();
    }
  });

  // Each of these fills the view of a phone.
  const LONG = 'This goes on, and on, and not a word shorter. '.repeat(30).trim();

  /** Scroll to the middle of `row`, which is longer than the tab is tall. */
  async function readMiddleOf(row: Locator) {
    await row.evaluate((el) => {
      const view = el.closest('[data-tab-scroller]')!;
      const { top, height } = el.getBoundingClientRect();
      view.scrollTop += top - view.getBoundingClientRect().top + (height - view.clientHeight) / 2;
    });
    await drawn(row.page());
    expect((await row.boundingBox())!.y).toBeLessThan(0);
  }

  test('the Agenda tab stays at an item whose conclusion fills it, as that is corrected to a short one', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, importedItems(20));
    await startMeeting(page);
    for (let i = 1; i <= 2; i++) await advanceAgenda(page);
    await advanceAgenda(page, LONG);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await second.page.setViewportSize({ width: 390, height: 700 });
      await goToAgendaTab(second.page);
      const item = agendaRows(second.page).filter({ has: second.page.getByText('Item 3', { exact: true }) });
      await expect(item).toContainText(LONG);
      await readMiddleOf(item);

      await goToLogTab(page);
      const correctTo = async (conclusion: string) => {
        await page.getByRole('button', { name: 'Edit conclusion' }).click();
        await page.getByRole('textbox', { name: /conclusion/i }).fill(conclusion);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(item).toContainText(conclusion);
        await drawn(second.page);
      };
      await correctTo('Agreed.');
      await expect(item).toBeInViewport({ ratio: 0.99 });

      // Its start stays there as it grows again, though rounding can leave that
      // a fraction of a pixel above the view.
      const place = await placeOf(item);
      await correctTo(LONG);
      await expectStillAt(item, place);
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays at an entry whose topic fills it, as that is corrected to a short one', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = [
      ...Array.from({ length: 5 }, (_, i) => `Before ${i}`),
      LONG,
      ...Array.from({ length: 9 }, (_, i) => `After ${i}`),
    ];
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.map((topic) => `New Topic: ${topic}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await second.page.setViewportSize({ width: 390, height: 700 });
      await goToQueueTab(second.page);
      const rowOf = (on: Page, topic: string) =>
        on.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').filter({ hasText: topic });
      await readMiddleOf(rowOf(second.page, LONG));

      await entryAction(rowOf(page, LONG), 'Edit');
      await page.getByLabel('Topic description').fill('In short');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const entry = rowOf(second.page, 'In short');
      await expect(entry).toBeAttached();
      await drawn(second.page);
      await expect(entry).toBeInViewport({ ratio: 0.99 });
      // Nor is it under the strip over the top that says who is speaking.
      const strip = second.page.locator('[data-now-strip]');
      const { y, height } = (await strip.boundingBox())!;
      expect((await entry.boundingBox())!.y).toBeGreaterThanOrEqual(y + height - 1);
    } finally {
      await second.context.close();
    }
  });

  /** Fill the queue with `entries`, each a topic, with its author in parentheses if that isn't the chair whose page this is. */
  async function fillQueue(page: Page, entries: string[]) {
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(entries.map((entry) => `New Topic: ${entry}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(entries.length);
  }

  /** The queue's row for `topic`. */
  const entryRow = (page: Page, topic: string) =>
    page
      .getByRole('list', { name: 'Queued speakers' })
      .getByRole('listitem')
      .filter({ has: page.getByText(topic, { exact: true }) });

  /** Scroll its tab so that the edge of `row` that is named is `distance` below the top of the tab, or above its bottom. */
  async function scrollTo(row: Locator, edge: 'top' | 'bottom', distance: number) {
    await row.evaluate(
      (el, { edge, distance }) => {
        const scroller = el.closest('[data-tab-scroller]')!;
        const from = el.getBoundingClientRect()[edge] - scroller.getBoundingClientRect()[edge];
        scroller.scrollTop += edge === 'top' ? from - distance : from + distance;
      },
      { edge, distance },
    );
    await drawn(row.page());
  }

  test('the Queue tab stays at a long entry that ends in view, as the one below it is deleted', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    await fillQueue(page, ['Before', LONG, 'Just below', ...Array.from({ length: 9 }, (_, i) => `After ${i}`)]);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await second.page.setViewportSize({ width: 390, height: 700 });
      await goToQueueTab(second.page);
      const long = entryRow(second.page, LONG);
      await scrollTo(long, 'bottom', 70);
      const place = await placeOf(long);
      expect(place).toBeLessThan(0);

      await deleteEntry(entryRow(page, 'Just below'));
      await expect(entryRow(second.page, 'Just below')).toHaveCount(0);
      await expectStillAt(long, place);
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays where it is as an entry is deleted under what is pinned over its top', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    await fillQueue(
      page,
      Array.from({ length: 24 }, (_, i) => `Queued ${i + 1}`),
    );
    await raisePointOfOrder(page, 'No sound');
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await raisePointOfOrder(second.page, 'No captions');
      await second.page.setViewportSize({ width: 390, height: 700 });
      // The chair's buttons are held for a moment as that goes up.
      await expect(page.locator('[data-interaction-locked]')).toHaveCount(0);
      for (const [covered, read] of [
        // Further down the queue, and with the start of it covered too.
        ['Queued 11', 'Queued 14'],
        ['Queued 2', 'Queued 5'],
      ]) {
        // Each point of order has a line there, and who is speaking has a strip,
        // which between them cover most of 3 entries.
        await scrollTo(entryRow(second.page, covered), 'top', 70);
        const strip = (await second.page.locator('[data-now-strip]').boundingBox())!;
        const row = (await entryRow(second.page, covered).boundingBox())!;
        expect(row.y + row.height).toBeLessThanOrEqual(strip.y + strip.height);
        const place = await placeOf(entryRow(second.page, read));

        await deleteEntry(entryRow(page, covered));
        await expect(entryRow(second.page, covered)).toHaveCount(0);
        await expectStillAt(entryRow(second.page, read), place);
      }
    } finally {
      await second.context.close();
    }
  });

  test('the Agenda tab keeps the form being written in where it is as the meeting resumes', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await importAgenda(page, [
      { type: 'session', name: 'Morning', capacity: 600 },
      ...importedItems(4),
      { type: 'session', name: 'Afternoon', capacity: 600 },
      ...importedItems(4, 4),
    ]);
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    await startMeeting(page);
    for (let i = 0; i < 4; i++) await advanceAgenda(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await second.page.setViewportSize({ width: 1280, height: 560 });
      await goToAgendaTab(second.page);
      const paused = agendaRows(second.page).filter({ hasText: 'Paused since' });
      await expect(paused).toBeVisible();
      await second.page.getByRole('button', { name: 'Add item', exact: true }).click();
      const field = second.page.getByLabel('Agenda item name');
      await field.fill('What I am writing');
      // With the line in view above the form, and the start of the agenda out of view.
      await scrollTo(paused, 'top', 20);
      await expect(field).toBeInViewport();
      const place = await placeOf(field);

      await resumeMeeting(page);
      await expect(paused).toHaveCount(0);
      await expectStillAt(field, place);
      await expect(field).toBeFocused();
    } finally {
      await second.context.close();
    }
  });

  /** Start a meeting of 40 agenda items and 30 queue entries, and open it for bob, as a 2nd chair. */
  async function startWithLongLists(browser: Browser, page: Page) {
    const meetingId = await createMeeting(page);
    await importAgenda(page, importedItems(40));
    await goToAgendaTab(page);
    await addChair(page, 'bob');
    await startMeeting(page);
    await fillQueue(
      page,
      Array.from({ length: 30 }, (_, i) => `Queued ${i + 1}`),
    );
    return openSecondContext(browser, meetingId, { asUser: 'bob' });
  }

  for (const tab of ['Agenda', 'Queue'] as const) {
    const goToTab = tab === 'Agenda' ? goToAgendaTab : goToQueueTab;
    /** The rows of the tab's list. */
    const rowsOf = (page: Page) =>
      tab === 'Agenda' ? agendaRows(page) : page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
    /** The row of the `n`th item or entry. */
    const rowOf = (page: Page, n: number) =>
      rowsOf(page).filter({ has: page.getByText(`${tab === 'Agenda' ? 'Item' : 'Queued'} ${n}`, { exact: true }) });

    test(`a row being dragged on the ${tab} tab stays under the pointer as another chair adds one`, async ({
      browser,
      page,
    }) => {
      const second = await startWithLongLists(browser, page);
      try {
        await goToTab(page);
        await goToTab(second.page);
        const rows = rowsOf(page);
        const row = rowOf(page, 12);
        await scrollTo(row, 'top', 250);
        const handle = (await row.locator('[aria-roledescription="sortable"]').boundingBox())!;
        const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2];
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - 20, { steps: 4 });
        const place = await placeOf(row);
        // All at once, as WebKit on Linux eases a turn of the wheel over several
        // frames, and stops part-way while something is being dragged.
        const scrollOn = async () => {
          await row.evaluate((el) => el.closest('[data-tab-scroller]')!.scrollBy(0, 150));
          await drawn(page);
        };
        await scrollOn();
        await expectStillAt(row, place);

        const count = await rows.count();
        if (tab === 'Agenda') await addAgendaItem(second.page, 'Another');
        else await addQueueEntry(second.page, 'New Topic', 'Another');
        await expect(rows).toHaveCount(count + 1);
        await expectStillAt(row, place);
        // And as it is scrolled further.
        await scrollOn();
        await expectStillAt(row, place);
        await page.mouse.up();
      } finally {
        await second.context.close();
      }
    });

    test(`a row picked up from the keyboard on the ${tab} tab stays where it is as what is above it gets taller`, async ({
      browser,
      page,
    }) => {
      const second = await startWithLongLists(browser, page);
      try {
        await goToTab(page);
        await goToTab(second.page);
        const row = rowOf(page, 12);
        // One that is in view below it throughout, and isn't moved aside for it.
        const below = rowOf(page, 15);
        // Near enough to the middle of the tab that moving it down 2 places
        // scrolls the tab.
        await scrollTo(row, 'top', 250);
        const scrolledTo = () => row.evaluate((el) => el.closest('[data-tab-scroller]')!.scrollTop);
        // The row slides to each new place, and once past the middle of the tab,
        // the tab scrolls instead, smoothly. So this waits until the row has
        // been still for a few frames, with nothing sliding.
        const settled = () =>
          row.evaluate(async (el) => {
            for (let last = NaN, still = 0; still < 5;) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
              const { top } = el.getBoundingClientRect();
              still = top === last && el.getAnimations().length === 0 ? still + 1 : 0;
              last = top;
            }
          });
        const announcement = page.locator('[id^="DndLiveRegion"]');
        const moveDown = async () => {
          const before = await announcement.textContent();
          await page.keyboard.press('ArrowDown');
          await expect(announcement).not.toHaveText(before ?? '');
          await settled();
        };
        // The items that end get their conclusions, and the entries longer topics.
        let changes = 0;
        const growAbove = async () => {
          changes++;
          if (tab === 'Agenda') {
            await advanceAgenda(second.page, `Conclusion ${changes}.`);
            await expect(page.getByText(`Conclusion ${changes}.`)).toBeAttached();
          } else {
            await entryAction(entryRow(second.page, `Queued ${changes + 1}`), 'Edit');
            await second.page.getByLabel('Topic description').fill(`${changes}. ${LONG}`);
            await second.page.getByRole('button', { name: 'Save', exact: true }).click();
            await expect(entryRow(page, `${changes}. ${LONG}`)).toBeAttached();
          }
        };
        const keptAsAboveGrows = async (grow = growAbove) => {
          const [rowPlace, belowPlace] = [await placeOf(row), await placeOf(below)];
          await grow();
          await settled();
          await expectStillAt(row, rowPlace);
          await expectStillAt(below, belowPlace);
        };
        await row.locator('[aria-roledescription="sortable"]').focus();
        await pickUpByKeyboard(page);
        await keptAsAboveGrows();
        // And once the tab has scrolled as well.
        const scrolled = await scrolledTo();
        await moveDown();
        await moveDown();
        expect(await scrolledTo()).toBeGreaterThan(scrolled);
        await keptAsAboveGrows();
        // And as a point of order goes up over the top of the tab, which moves
        // the whole list rather than a row of it.
        await keptAsAboveGrows(() => raisePointOfOrder(second.page, 'No sound'));
        // It is drawn where it would land, so putting it down doesn't move it.
        await moveDown();
        const moved = await placeOf(row);
        // Once the chairs' buttons are no longer held for the point of order.
        await expect(page.locator('main[data-interaction-locked]')).toHaveCount(0);
        await page.keyboard.press('Space');
        await expect(row.locator('[aria-roledescription="sortable"]')).not.toHaveAttribute('aria-pressed', 'true');
        await expectStillAt(row, moved);
      } finally {
        await second.context.close();
      }
    });
  }

  test('the Queue tab stays at the start of the queue as another entry comes first in it, by somebody with a shorter name', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    // Whoever is next is named above the queue, on 2 lines on a phone if their name is long enough.
    await fillQueue(page, [
      'First (somebody-whose-name-goes-on-for-2-lines)',
      ...Array.from({ length: 20 }, (_, i) => `Queued ${i + 1} (bob)`),
    ]);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await second.page.setViewportSize({ width: 390, height: 664 });
      await goToQueueTab(second.page);
      const list = second.page.getByRole('list', { name: 'Queued speakers' });
      // With only the queue in view, below the strip that says who is speaking.
      const strip = second.page.locator('[data-now-strip]');
      await scrollTo(list, 'top', 60);
      await expect(strip).toBeVisible();
      const place = await placeOf(list);
      const upNext = second.page.getByText('Up next').locator('..');
      const { height } = (await upNext.boundingBox())!;

      await entryAction(entryRow(page, 'Queued 4'), 'Clarifying Question');
      await expect(list.locator('[data-queue-group]').first()).toHaveText('Clarifying Questions · 1');
      expect((await upNext.boundingBox())!.height).toBeLessThan(height);
      await expectStillAt(list, place);
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays where it is as an entry goes to the top of the queue, which is in view too', async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    await raisePointOfOrder(page, 'No sound');
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const listOf = (on: Page) => on.getByRole('list', { name: 'Queued speakers' });
      const list = listOf(second.page);
      await expect(list).toContainText('Queued 24');
      // The point of order, whose card is out of view, has a line pinned over
      // the top of the tab, and the list starts just below that. Browsers don't
      // hold on to what is under the line, which leaves them only the rows.
      await scrollTo(list, 'top', 54);
      const line = (await second.page.locator('[data-points-of-order-overlay]').boundingBox())!;
      expect((await list.boundingBox())!.y).toBeGreaterThanOrEqual(line.y + line.height);
      const place = await placeOf(list);
      await entryAction(
        listOf(page)
          .getByRole('listitem')
          .filter({ has: page.getByText('Queued 5', { exact: true }) }),
        'Clarifying Question',
      );
      await expect(list.locator('[data-queue-group]').first()).toHaveText('Clarifying Questions · 1');
      await expectStillAt(list, place);
    } finally {
      await second.context.close();
    }
  });

  test('the Queue tab stays at its top as a speaker with a long topic is called', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const long = 'A topic that takes up more than a line of the now card. '.repeat(6).trim();
    const topics = [long, ...Array.from({ length: 24 }, (_, i) => `Queued ${i + 1}`)];
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.map((topic) => `New Topic: ${topic}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      const list = second.page.getByRole('list', { name: 'Queued speakers' });
      await expect(list.getByRole('listitem')).toHaveCount(25);
      const place = await placeOf(list);
      await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
      await expect(list.getByRole('listitem')).toHaveCount(24);
      // The now card has grown, which moves the list down.
      expect(await placeOf(list)).toBeGreaterThan(place);
      expect(await list.evaluate((el) => el.closest('[data-tab-scroller]')!.scrollTop)).toBe(0);
    } finally {
      await second.context.close();
    }
  });

  test('a new entry at the start of the queue shows itself to whoever is there', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const topics = Array.from({ length: 24 }, (_, i) => `New Topic: Queued ${i + 1}`);
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page.getByLabel(/Queue entries/).fill(topics.join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await addQueueEntry(page, 'Clarifying Question', 'Which draft?');
      await expect(second.page.getByText('Which draft?').first()).toBeInViewport();
    } finally {
      await second.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Becoming a chair, or ceasing to be one, while in the meeting
// ---------------------------------------------------------------------------

test.describe('Changing who chairs a meeting under way', () => {
  test("a participant gains the chairs' controls when made a chair, and loses them when removed", async ({
    browser,
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      const chairControl = bob.page.getByRole('button', { name: 'Conclude meeting' });
      await expect(bob.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
      await expect(chairControl).toHaveCount(0);
      await addQueueEntry(bob.page, 'New Topic', 'A point');

      await goToAgendaTab(page);
      await addChair(page, 'bob');

      // Bob's page follows without a reload, and the server agrees that Bob
      // may now use the controls.
      await expect(chairControl).toBeVisible();
      await bob.page.getByRole('button', { name: 'Next speaker' }).click();
      await expect(queueSection(bob.page, 'Speaking')).toContainText(/bob/i);

      const dialog = await openManageChairs(page);
      await dialog.getByRole('button', { name: 'Remove chair bob' }).click();
      await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(chairControl).toHaveCount(0);
      // Bob is still in the meeting, as a participant.
      await expect(bob.page.getByRole('button', { name: 'New Topic', exact: true })).toBeVisible();
    } finally {
      await bob.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Simultaneous-action races
//
// Real browser-level tests of the server's precondition guard (e.g. two
// chairs clicking "Next speaker" at the same instant) are not reliable
// at the e2e layer. By the time the second context's click handler
// runs, the broadcast from the first click can arrive and update the
// local state, so the second emit goes out with the *new* precondition
// rather than the same stale one — the precondition guard never trips
// because the conflict the test is trying to construct doesn't make it
// onto the wire. The genuinely concurrent path (two emits with the
// same stale precondition) is covered by the Phase D in-process tests
// using `emitInParallel`, which fires both before either side can
// receive a feedback broadcast.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Presence / identity propagation.
// ---------------------------------------------------------------------------

test.describe('presence and identity', () => {
  test("the nav's connection count ticks up when a second context joins and back down on close", async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);

    // The nav's connection status shows its connection count in
    // parentheses, and spells it out in its tooltip. Both update whenever
    // the server emits an `activeConnections` event.
    const status = page
      .getByRole('navigation', { name: 'Main navigation' })
      .getByTitle(/ \d+ active participant connections?$/);

    // First context, alone — exactly 1 active connection.
    await expect(status.getByText('(1)', { exact: true })).toBeVisible();
    await expect(status).toHaveAttribute('title', / 1 active participant connection$/);

    const second = await openSecondContext(browser, meetingId);
    try {
      await expect(status.getByText('(2)', { exact: true })).toBeVisible();
      await expect(status).toHaveAttribute('title', / 2 active participant connections$/);
    } finally {
      await second.context.close();
    }

    // After the second context closes, the count returns to 1.
    await expect(status.getByText('(1)', { exact: true })).toBeVisible();
    await expect(status).toHaveAttribute('title', / 1 active participant connection$/);
  });

  test('a queue entry added under a different mock identity surfaces with that identity', async ({ browser, page }) => {
    await createStartedMeeting(page);

    const meetingId = meetingIdOf(page);

    // A second context authenticated as a different mock user.
    const second = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      await goToQueueTab(second.page);
      // A topic that doesn't name its author, who must be named by the entry.
      await addQueueEntry(second.page, 'New Topic', 'A point to make');

      const entry = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').filter({
        hasText: 'A point to make',
      });
      await expect(entry.getByTitle('@alice · github')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Network disruption.
// ---------------------------------------------------------------------------

test.describe('network disruption', () => {
  test('the nav says "Disconnected" while offline, and "Live" once back online', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);

    const second = await openSecondContext(browser, meetingId);
    try {
      // Pre-condition: the status says the meeting is live.
      const status = second.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');
      await expect(status).toHaveText('Live');

      // Take just the second context offline. The browser's `offline`
      // event flips `connected` to false, swapping the word.
      await second.context.setOffline(true);
      await expect(status).toHaveText('Disconnected');

      // Back online, the status recovers whether the WebSocket survived
      // the outage (as it can under Playwright's simulated offline, so
      // Socket.IO never fires `connect` again) or dropped and reconnected.
      await second.context.setOffline(false);
      await expect(status).toHaveText('Live');
    } finally {
      // Bring the context back online before close so its async
      // disconnect handlers don't trip on hard teardown.
      await second.context.setOffline(false);
      await second.context.close();
    }
  });

  test('someone whose network blocks WebSockets can still take part', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingId, {
      asUser: 'bob',
      init: async (context) => {
        // The server turns away a WebSocket that names no transport it knows,
        // so the browser itself reports that each one failed, as it does when
        // a proxy turns them away.
        await context.addInitScript(() => {
          window.WebSocket = class extends WebSocket {
            constructor(url: string | URL, protocols?: string | string[]) {
              super(new URL('/socket.io/?transport=blocked', url), protocols);
            }
          };
        });
      },
    });
    try {
      const status = second.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');
      await expect(status).toHaveText(/^Live/);

      // What others do reaches them, and what they do reaches others.
      await goToQueueTab(second.page);
      await addQueueEntry(page, 'New Topic', 'From the chair');
      await expect(second.page.getByRole('list', { name: 'Queued speakers' })).toContainText('From the chair');
      await addQueueEntry(second.page, 'New Topic', 'From behind a proxy');
      await expect(page.getByRole('list', { name: 'Queued speakers' })).toContainText('From behind a proxy');
    } finally {
      await second.context.close();
    }
  });

  test('a page that lost its connection catches up once it is back', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    let socket!: Awaited<ReturnType<typeof interceptSocket>>;
    const second = await openSecondContext(browser, meetingId, {
      init: async (context) => {
        socket = await interceptSocket(context);
      },
    });
    try {
      const status = second.page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');
      await expect(status).toHaveText(/^Live/);
      await goToQueueTab(second.page);

      await socket.cut();
      await expect(status).toHaveText('Disconnected');
      await addQueueEntry(page, 'New Topic', 'Raised while you were away');
      await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
      await expect(queueSection(page, 'Speaking')).toContainText('Raised while you were away');
      await expect(second.page.getByText('Raised while you were away')).toHaveCount(0);

      await socket.reconnect();
      await expect(status).toHaveText(/^Live/);
      await expect(queueSection(second.page, 'Speaking')).toContainText('Raised while you were away');
    } finally {
      await second.context.close();
    }
  });

  test('a topic being typed survives a change of network', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    let socket!: Awaited<ReturnType<typeof interceptSocket>>;
    const second = await openSecondContext(browser, meetingId, {
      init: async (context) => {
        socket = await interceptSocket(context);
      },
    });
    try {
      const connections = (count: number) => page.getByTitle(`${count} active participant connections`);
      const queue = page.getByRole('list', { name: 'Queued speakers' });
      await goToQueueTab(second.page);
      await second.page.getByRole('button', { name: 'New Topic' }).click();
      const field = second.page.getByLabel('Topic description');
      await field.fill('Half a thought');
      await expect(connections(2)).toBeVisible();

      // The server still counts the old connection beside the new one, until
      // it notices that it has gone.
      const timeOut = await socket.strand();
      await expect(connections(3)).toBeVisible();
      await timeOut();
      await expect(connections(2)).toBeVisible();

      await expect(queue.getByRole('status', { name: 'Composing topic' })).toBeVisible();
      await expect(field).toHaveValue('Half a thought');
      await field.press('Enter');
      await expect(queue.getByText('Half a thought')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a new entry waits for an author who loses their connection, and others can tell', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    await goToQueueTab(page);
    let socket!: Awaited<ReturnType<typeof interceptSocket>>;
    const { page: author, context } = await openSecondContext(browser, meetingId, {
      asUser: 'alice',
      init: async (context) => {
        socket = await interceptSocket(context);
      },
    });
    try {
      await goToQueueTab(author);
      await author.getByRole('button', { name: 'New Topic' }).click();
      const field = author.getByLabel('Topic description');
      await expect(field).toBeFocused();
      await author.keyboard.type('Could we settle');
      const entry = page
        .getByRole('list', { name: 'Queued speakers' })
        .getByRole('listitem')
        .filter({ hasText: /alice/i });
      const dots = entry.getByRole('status', { name: 'Composing topic' });
      await expect(dots).toBeVisible();
      await expect(entry).not.toContainText('Disconnected');

      await socket.cut();
      await expect(entry).toContainText('Disconnected');
      await expect(dots).toBeVisible();

      // Enter says why it can't save, and typing goes on.
      const save = author.getByRole('button', { name: 'Save', exact: true });
      await expect(save).toHaveAttribute('aria-disabled', 'true');
      await author.keyboard.press('Enter');
      await expect(author.locator('.tcq-reason-hint')).toContainText('You can save this once the connection is back');
      await author.keyboard.type(' that');

      await socket.reconnect();
      await expect(entry).not.toContainText('Disconnected');
      // The Enter pressed meanwhile hasn't saved anything.
      await expect(dots).toBeVisible();
      await author.keyboard.type(' first');
      await expect(field).toHaveValue('Could we settle that first');
      await expect(save).toHaveAttribute('aria-disabled', 'false');
      await author.keyboard.press('Enter');
      await expect(entry).toContainText('Could we settle that first');
      await expect(field).toHaveCount(0);

      // Cancelling without a connection takes effect once there is one again.
      await author.getByRole('button', { name: 'Clarifying Question' }).click();
      await expect(field).toBeFocused();
      const question = page
        .getByRole('list', { name: 'Queued speakers' })
        .getByRole('status', { name: 'Composing topic' });
      await expect(question).toBeVisible();
      await socket.cut();
      await expect(save).toHaveAttribute('aria-disabled', 'true');
      await author.keyboard.press('Escape');
      await expect(field).toHaveCount(0);
      await expect(question).toBeVisible();
      await socket.reconnect();
      await expect(question).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Two chairs editing the prologue at once (PRD → Agenda Prologue and Epilogue
// → Concurrent Edits). Unit tests cover the editor's side of it; here, the
// change that conflicts really comes from another chair.
// ---------------------------------------------------------------------------

test.describe('editing the prologue at once', () => {
  test('a concurrent update raises a warning, and Save asks before overwriting it', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await goToAgendaTab(page);

    // First populate the section so the test can edit (not add-new).
    await page.getByRole('button', { name: 'Add an agenda prologue' }).click();
    await page.getByRole('textbox', { name: 'Agenda prologue' }).fill('Original');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Original')).toBeVisible();

    // Open a second chair context. The default mock user "admin" is the
    // sole chair on this meeting, so we add a new chair "bob" first.
    await addChair(page, 'bob');

    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      // Chair A (admin) opens the prologue editor.
      await chooseMenuAction(page, 'Prologue actions', 'Edit');
      const editor = page.getByRole('textbox', { name: 'Agenda prologue' });
      await expect(editor).toBeVisible();
      await editor.fill('My edits in progress');

      // Chair B (bob) saves a different prologue in the second context.
      await goToAgendaTab(second.page);
      await chooseMenuAction(second.page, 'Prologue actions', 'Edit');
      await second.page.getByRole('textbox', { name: 'Agenda prologue' }).fill("Bob's overwrite");
      await second.page.getByRole('button', { name: 'Save', exact: true }).click();

      // Chair A's editor is still open; the conflict warning appears. The
      // warning is the toast carrying the conflict text, which the overwrite
      // confirmation's body repeats, and which can't collide with any other
      // role="status" region on the page.
      const warning = page.getByRole('status').filter({ hasText: /Another chair has changed the prologue/i });
      await expect(warning).toBeVisible();

      // Saving while the warning is showing opens the overwrite confirmation.
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const overwrite = page.getByRole('dialog', { name: /Overwrite prologue/i });
      await expect(overwrite).toBeVisible();

      // Cancelling keeps the warning around and the editor open.
      await overwrite.getByRole('button', { name: 'Cancel' }).click();
      await expect(overwrite).not.toBeVisible();
      await expect(warning).toBeVisible();

      // Confirming saves the draft for everyone, and the warning has had its say.
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await overwrite.getByRole('button', { name: 'Save anyway' }).click();
      await expect(editor).not.toBeVisible();
      await expect(warning).not.toBeVisible();
      for (const chair of [page, second.page]) {
        await expect(chair.getByText('My edits in progress')).toBeVisible();
        await expect(chair.getByText("Bob's overwrite")).toHaveCount(0);
      }
    } finally {
      await second.context.close();
    }
  });
});
