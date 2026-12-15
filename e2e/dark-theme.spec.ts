import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  addAgendaItem,
  advanceAgenda,
  chairDock,
  chooseMenuAction,
  createStartedMeeting,
  goToAgendaTab,
  goToQueueTab,
  startDefaultPoll,
} from './helpers.js';

/*
 * What matches in the light theme matches in the dark one, where each colour
 * is paired with a dark one. Whether those can be seen well enough is for
 * contrast.spec.ts.
 */
test.beforeEach(({ context }) => context.addInitScript(() => localStorage.setItem('tcq-theme-preference', 'dark')));
test.afterEach(({ page }) => expect(page.locator('html')).toHaveCSS('color-scheme', 'dark'));

/** How light, from 0 to 1, each field inside `root` is, and what it is in. */
function fieldFills(root: Locator) {
  return root.evaluate((root) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    /** Paint the fills of `el` and what it is in, from the outside in, and read the result. */
    const lightness = (el: Element | null) => {
      const fills: string[] = [];
      for (; el; el = el.parentElement) fills.unshift(getComputedStyle(el).backgroundColor);
      for (const fill of fills) {
        context.fillStyle = fill;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    };
    return [
      ...root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'),
    ]
      .filter((field) => !field.matches('[type=checkbox], [type=radio], [type=file]') && field.checkVisibility())
      .map((field) => {
        // The box around a field that shares it, as with presenters' names.
        const box = parseFloat(getComputedStyle(field).borderTopWidth) ? field : field.parentElement!;
        const name = field.ariaLabel ?? field.labels?.[0]?.textContent;
        return { name, field: lightness(box), around: lightness(box.parentElement) };
      });
  });
}

/** Expect every field inside `root`, of which there are `count`, to be darker than what it is in. */
async function expectWells(root: Locator, count: number) {
  await expect(root).toBeVisible();
  const fields = await fieldFills(root);
  expect(fields).toHaveLength(count);
  expect(fields.filter(({ field, around }) => field >= around)).toEqual([]);
}

/** Open a dialog from the hamburger menu. */
async function openFromMenu(page: Page, item: string, name: string) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('menuitem', { name: item }).click();
  return page.getByRole('dialog', { name });
}

const fill = (element: Locator) => element.evaluate((el) => getComputedStyle(el).backgroundColor);
const colour = (element: Locator) => element.evaluate((el) => getComputedStyle(el).color);

test('draws every field as a well, darker than what it is in', async ({ page }) => {
  await createStartedMeeting(page);

  await page.getByRole('button', { name: /rename meeting$/ }).click();
  await expectWells(page.getByRole('dialog', { name: 'Rename meeting' }), 1);
  await page.keyboard.press('Escape');

  // A link to copy, which can't be typed in.
  await expectWells(await openFromMenu(page, 'Share', 'Invite people'), 1);
  await page.keyboard.press('Escape');

  // The theme, and the saved topics that everybody starts with, each with its type.
  const preferences = await openFromMenu(page, 'Preferences', 'Preferences');
  const topics = await preferences.getByLabel('Saved topic text').count();
  await expectWells(preferences, 1 + 2 * topics);
  await page.keyboard.press('Escape');

  await goToAgendaTab(page);
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  const form = page.locator('form').filter({ has: page.getByLabel('Agenda item name') });
  await expectWells(form, 3);
  // One that can't be accepted is tinted red, and stays a well.
  const name = page.getByLabel('Agenda item name');
  await name.fill('A name');
  await name.fill('');
  await name.blur();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expectWells(form, 3);
});

test('draws the buttons in both of the bars at the bottom flat', async ({ page }) => {
  await createStartedMeeting(page);
  await goToQueueTab(page);
  const types = page.getByRole('group', { name: 'Queue entry types' });
  const bar = await fill(types);
  for (const button of [
    types.getByRole('button', { name: 'New Topic', exact: true }),
    types.getByRole('button', { name: 'Saved topics' }),
    types.getByRole('button', { name: 'Point of Order', exact: true }),
    chairDock(page).getByRole('button', { name: 'Create poll' }),
  ]) {
    expect(await fill(button)).toBe(bar);
  }
});

test('marks your own agenda items with a teal edge, once they are past too', async ({ page }) => {
  await createStartedMeeting(page);
  await goToAgendaTab(page);
  await addAgendaItem(page, 'Item 2');
  await advanceAgenda(page);
  for (const name of ['Item 1', 'Item 2']) {
    const row = page.getByRole('listitem').filter({ hasText: name }).last();
    const [edge, line] = await row.evaluate((el) => {
      const { borderLeftColor, borderBottomColor } = getComputedStyle(el);
      return [borderLeftColor, borderBottomColor];
    });
    expect(edge, name).not.toBe(line);
  }
});

test('draws what deletes and what ends something in one red, and what dialogs say in one grey', async ({ page }) => {
  await createStartedMeeting(page);
  await goToAgendaTab(page);
  await addAgendaItem(page, 'Item 2');

  await chooseMenuAction(page, 'Actions for Item 2', 'Add saved queue…');
  const savedQueue = page.getByRole('dialog', { name: 'Add saved queue' });
  const text = await colour(savedQueue.getByText(/^This becomes the queue when/));
  await savedQueue.getByRole('button', { name: 'Cancel' }).click();

  await chooseMenuAction(page, 'Actions for Item 2', 'Delete…');
  const deletion = page.getByRole('dialog', { name: 'Delete agenda item' });
  expect(await colour(deletion.getByText(/^Delete “Item 2”/))).toBe(text);
  const red = await fill(deletion.getByRole('button', { name: 'Delete' }));
  await deletion.getByRole('button', { name: 'Cancel' }).click();

  await goToQueueTab(page);
  await startDefaultPoll(page);
  expect(await fill(activePoll(page).getByRole('button', { name: 'Stop poll' }))).toBe(red);
});
