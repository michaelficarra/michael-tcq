import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  addQueueEntry,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseAgendaFile,
  chooseChairAction,
  chooseMenuAction,
  createMeeting,
  freshUsername,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  importAgenda,
  openStartDialog,
  raisePointOfOrder,
  startMeeting,
  switchUser,
  waitForHomePage,
} from './helpers.js';
import { installFullscreenMock } from './mocks.js';

/**
 * Names, topics, and everything else that people write can be in a right-to-left
 * script, while TCQ's own words around them are in English. Browsers lay out a
 * line of both by rules of their own, which move digits and punctuation to the
 * wrong side of such text, unless it is isolated. Only a browser has a layout to
 * check, so these tests measure where the text is drawn.
 */

/** Where `text`, which must be within a single text node of `locator`, is drawn. */
function placeOf(locator: Locator, text: string): Promise<{ left: number; right: number }> {
  return locator.evaluate((element, text) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.nodeValue!.indexOf(text);
      if (start === -1) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const { left, right } = range.getBoundingClientRect();
      return { left, right };
    }
    throw new Error(`“${text}” isn’t there`);
  }, text);
}

/** Check that each of `texts` is drawn to the right of the one before it. */
async function expectLeftToRight(locator: Locator, texts: string[]) {
  const places = [];
  for (const text of texts) places.push(await placeOf(locator, text));
  for (let i = 1; i < places.length; i++) {
    expect(places[i].left, `“${texts[i]}” after “${texts[i - 1]}”`).toBeGreaterThanOrEqual(places[i - 1].right - 1);
  }
}

/**
 * Check that the text of `shown` is too long for its place, and that `start`,
 * which it starts with, can still be seen.
 */
async function expectCutAtEnd(shown: Locator, start: string) {
  await expect(shown).toBeVisible();
  const place = await shown.evaluate(async (element) => {
    // A dialog moves a little as it opens, between one measurement and the next.
    const opening = element.closest('dialog')?.getAnimations() ?? [];
    await Promise.allSettled(opening.map((one) => one.finished));
    for (let box: Element | null = element; box; box = box.parentElement) {
      if (getComputedStyle(box).textOverflow !== 'ellipsis' || box.scrollWidth <= box.clientWidth) continue;
      const { left, right } = box.getBoundingClientRect();
      return { left, right };
    }
    return null;
  });
  expect(place, 'where it is cut short').not.toBeNull();
  // Letters can reach a little way out of their line.
  const { left, right } = await placeOf(shown, start);
  expect(left).toBeGreaterThanOrEqual(place!.left - 2);
  expect(right).toBeLessThanOrEqual(place!.right + 2);
}

/**
 * The right-to-left text on the page that isn't isolated. That of an option,
 * which holds only text, is isolated by characters rather than by an element.
 */
function notIsolated(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue!.replace(/\u2068[^\u2068\u2069]*\u2069/g, '');
      const parent = node.parentElement!;
      // What is only for screen readers has no layout. A field has its own (see below).
      const isolated = parent.closest('bdi, [dir="auto"], .bidi-plaintext, .sr-only, textarea');
      if (isolated || !/[\u0590-\u08FF]/.test(text)) continue;
      found.push(`${parent.tagName}: ${node.nodeValue}`);
    }
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      if (/[\u0590-\u08FF]/.test(field.value) && field.dir !== 'auto') found.push(`${field.tagName}: ${field.value}`);
    }
    return found;
  });
}

/** Check that `shown` is on the page, and that no right-to-left text on it is left unisolated. */
async function expectIsolated(shown: Locator) {
  await expect(shown.first()).toBeVisible();
  expect(await notIsolated(shown.page())).toEqual([]);
}

const SESSION = 'جلسة المقترحات';
const LATER_SESSION = 'جلسة الختام';
const ITEM = 'إضافة Array.fromAsync إلى اللغة (المرحلة 2)';
const LATER_ITEM = 'مراجعة 3 مقترحات';
const PRESENTERS = ['ليلى حسن', 'محمد علي'];

const AGENDA = [
  { type: 'session', name: SESSION, capacity: 60 },
  { type: 'topic', name: ITEM, presenters: PRESENTERS, duration: 20 },
  { type: 'topic', name: LATER_ITEM, presenters: PRESENTERS, duration: 30 },
  { type: 'session', name: LATER_SESSION, capacity: 30 },
  { type: 'topic', name: 'ختام 1', duration: 5 },
  { type: 'topic', name: 'ختام 2', duration: 5 },
];

/** Create a meeting, as somebody who has created none yet, with an agenda in Arabic. */
async function createArabicMeeting(page: Page, title = 'الاجتماع رقم 112') {
  await waitForHomePage(page);
  await switchUser(page, freshUsername());
  await createMeeting(page, { title });
  await importAgenda(page, AGENDA);
  await expect(agendaRows(page).first()).toBeVisible();
}

test.describe('Right-to-left text', () => {
  test('leaves the English around it in order', async ({ page }) => {
    await installFullscreenMock(page);
    await createArabicMeeting(page);
    await startMeeting(page);
    await goToAgendaTab(page);
    await page.locator('body').press('f');

    const next = page.getByText(/^Next:/);
    await expect(next).toHaveText(`Next: ${LATER_SESSION}, 2 items`);
    await expectLeftToRight(next, ['Next:', LATER_SESSION, ',', '2', 'items']);

    // 2 names in a row stay in the order of the list, too.
    const row = page.getByRole('listitem').filter({ hasText: LATER_ITEM });
    await expectLeftToRight(row, PRESENTERS);
  });

  test('reads in its own direction', async ({ page }) => {
    await createArabicMeeting(page);
    const name = agendaRows(page).getByText(ITEM);
    const [start, middle, end] = [
      await placeOf(name, 'إضافة'),
      await placeOf(name, 'Array.fromAsync'),
      await placeOf(name, 'المرحلة'),
    ];
    expect(middle.right).toBeLessThanOrEqual(start.left + 1);
    expect(end.right).toBeLessThanOrEqual(middle.left + 1);
  });

  test('has the arrow of a link after its last word, whichever way the rest of the line runs', async ({ page }) => {
    await createArabicMeeting(page);
    const [arabic, english] = ['الشرائح', 'slides'];
    await importAgenda(page, [
      { type: 'topic', name: `Proposal ([${arabic}](https://example.com/1), [${english}](https://example.com/2))` },
      { type: 'topic', name: `اقتراح ([${arabic}](https://example.com/1)، [${english}](https://example.com/2))` },
    ]);
    for (const row of [
      agendaRows(page).filter({ hasText: 'Proposal' }),
      agendaRows(page).filter({ hasText: 'اقتراح' }),
    ]) {
      for (const [text, end] of [
        [arabic, 'left'],
        [english, 'right'],
      ] as const) {
        const link = row.getByRole('link', { name: text });
        const box = await link.evaluate((element) => {
          const { left, right } = element.getBoundingClientRect();
          return { left, right };
        });
        const words = await placeOf(link, text);
        const room = { left: words.left - box.left, right: box.right - words.right };
        expect(room[end], `at the end of “${text}”`).toBeGreaterThan(8);
        expect(room[end === 'left' ? 'right' : 'left'], `at the start of “${text}”`).toBeLessThan(2);
      }
    }
  });

  test('has the bullets of its lists beside it, and beside any English in them', async ({ page }) => {
    await createArabicMeeting(page);
    await page.getByRole('button', { name: 'Add an agenda prologue' }).click();
    await page.getByRole('textbox', { name: 'Agenda prologue' }).fill('- أول\n- Second\n\nBetween\n\n- Third\n- رابع');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // A list has its bullets on the side that its first item starts from.
    for (const [side, texts] of [
      ['right', ['أول', 'Second']],
      ['left', ['Third', 'رابع']],
    ] as const) {
      for (const text of texts) {
        const item = page.getByRole('listitem').filter({ hasText: text });
        const row = (await item.boundingBox())!;
        const bulletSide = side === 'left' ? row.x : row.x + row.width;
        expect((await placeOf(item, text))[side], `“${text}” beside its bullet`).toBeCloseTo(bulletSide, 0);
      }
    }
  });

  test('is cut short at its end, not at its start', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = 'بداية هذا العنوان الطويل جدا الذي لا يتسع له شريط الهاتف أبدا';
    await createArabicMeeting(page, title);
    await expectCutAtEnd(page.getByRole('navigation', { name: 'Main navigation' }).getByText(title), 'بداية');
  });

  test('is cut short at its end beside English, and after an avatar', async ({ page }) => {
    const name = `الدكتورة سلمى عبد الرحمن المنصوري من قسم الحاسوب في جامعة المثال للعلوم ${freshUsername()}`;
    const start = 'الدكتورة';
    const session = `جلسة ${name}`;
    const lastItem = `ختام ${name} ${name}`;
    await installFullscreenMock(page);
    await page.setViewportSize({ width: 768, height: 800 });
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    await createMeeting(page);
    await importAgenda(page, [
      { type: 'topic', name: 'Iterator helpers', presenters: [name], duration: 20 },
      { type: 'session', name: session, capacity: 30 },
      { type: 'topic', name: lastItem, duration: 5 },
    ]);

    await test.step('in the title of a dialog', async () => {
      await chooseMenuAction(page, `Actions for ${lastItem}`, 'Move to…');
      const moving = page.getByRole('dialog', { name: /^Move / });
      await expect(moving.getByRole('heading')).toHaveText(`Move “${lastItem}”`);
      await expectCutAtEnd(moving.getByRole('heading').getByText(lastItem), 'ختام');
      await moving.getByRole('button', { name: 'Cancel' }).click();
    });

    await startMeeting(page);
    await goToAgendaTab(page);
    await test.step('above a tab', async () => {
      await expectCutAtEnd(page.getByRole('region', { name: 'Speaking' }).getByText(name, { exact: true }), start);
      await raisePointOfOrder(page, 'No sound');
      await switchUser(page, name);
      await raisePointOfOrder(page, 'No captions');
      const lines = page.getByRole('region', { name: /^Points of Order/ });
      await expectCutAtEnd(lines.getByText(name, { exact: true }), start);
    });

    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Has anybody measured it?');
    await test.step('while presenting', async () => {
      await page.locator('body').press('f');
      const card = page.getByRole('region', { name: /^Points of Order/ });
      await expectCutAtEnd(card.getByText(name, { exact: true }), start);
      await expectCutAtEnd(page.getByRole('list', { name: 'Queued speakers' }).getByText(name, { exact: true }), start);
      await page.locator('body').press('f');

      await page.setViewportSize({ width: 390, height: 800 });
      await goToAgendaTab(page);
      await page.locator('body').press('f');
      const next = page.getByText(/^Next:/);
      await expect(next).toHaveText(`Next: ${session}, 1 item`);
      await expectCutAtEnd(next.getByText(session), 'جلسة');
    });
  });

  test('is isolated wherever it is shown', async ({ page }) => {
    await installFullscreenMock(page);
    await createArabicMeeting(page);
    const cancel = async (dialog: Locator) => {
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).not.toBeVisible();
    };

    await test.step('on the Agenda tab, and in its dialogs', async () => {
      await page.getByRole('button', { name: 'Add an agenda prologue' }).click();
      await page.getByRole('textbox', { name: 'Agenda prologue' }).fill('# أهلا\n\nمرحبا بكم في 2026!\n\n- أول\n- ثان');
      expect(await notIsolated(page)).toEqual([]);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expectIsolated(page.getByRole('heading', { name: 'أهلا' }));

      await chooseMenuAction(page, `Actions for ${LATER_ITEM}`, 'Move to…');
      const moving = page.getByRole('dialog', { name: /^Move / });
      await expectIsolated(moving.getByRole('combobox'));
      await cancel(moving);
      await chooseMenuAction(page, `Actions for ${LATER_ITEM}`, 'Edit');
      await expectIsolated(page.getByLabel('Agenda item name'));
      await page.getByRole('button', { name: 'Cancel' }).click();

      const importing = await chooseAgendaFile(page, [
        ...AGENDA,
        { type: 'topic', name: 'جديد', presenters: PRESENTERS },
      ]);
      await expectIsolated(importing.getByText('جديد'));
      await cancel(importing);
    });

    await test.step('as the meeting starts', async () => {
      await expectIsolated(chairDock(page).getByText(ITEM));
      const starting = await openStartDialog(page);
      await expectIsolated(starting.getByText(ITEM));
      await cancel(starting);
      await startMeeting(page);
    });

    await test.step('on the Queue tab, and in its dialogs', async () => {
      await goToQueueTab(page);
      await switchUser(page, 'سلمى');
      await addQueueEntry(page, 'New Topic', 'موضوع 1');
      await addQueueEntry(page, 'New Topic', 'موضوع 2 (EOM)');
      await raisePointOfOrder(page, 'لا يوجد صوت!');
      await expectIsolated(page.getByRole('list', { name: 'Queued speakers' }).getByText('موضوع 1'));

      await expectIsolated(page.getByRole('region', { name: 'Agenda item' }).getByText(ITEM));
    });

    await test.step('above and below every other tab', async () => {
      await goToAgendaTab(page);
      await expectIsolated(page.getByRole('region', { name: /^Point of Order/ }).getByText('لا يوجد صوت!'));
    });
  });
});

// Kept apart from the rest, as a chair has to do it all.
test('Right-to-left text is isolated in polls, the advance dialog, and the Log', async ({ page }) => {
  await createArabicMeeting(page);
  await startMeeting(page);
  await goToQueueTab(page);
  await addQueueEntry(page, 'New Topic', 'موضوع 1');
  await addQueueEntry(page, 'New Topic', 'موضوع 2');

  await chooseChairAction(page, 'Create poll');
  const setup = page.getByRole('dialog', { name: 'Create poll' });
  await setup.getByLabel('Poll topic').fill('هل نتقدم إلى المرحلة 3؟');
  await setup.getByLabel('Option label').first().fill('موافق');
  expect(await notIsolated(page)).toEqual([]);
  await setup.getByRole('button', { name: 'Create poll' }).click();
  await expectIsolated(activePoll(page).getByText('موافق'));

  await chooseChairAction(page, 'Next agenda item');
  const advancing = page.getByRole('dialog', { name: /confirm agenda advancement/i });
  await advancing.getByLabel('Conclusion').fill('وصل إلى المرحلة 3.');
  await expectIsolated(advancing.getByText(LATER_ITEM));
  await advancing.getByRole('button', { name: 'Cancel' }).click();
  await advanceAgenda(page, 'وصل إلى المرحلة 3.');

  await goToLogTab(page);
  const log = page.getByRole('tabpanel', { name: 'Log' });
  await log.getByText('Remaining queue').click();
  await expectIsolated(log.getByText('موضوع 2').last());

  await waitForHomePage(page);
  await expectIsolated(page.getByRole('link', { name: 'الاجتماع رقم 112' }));
});
