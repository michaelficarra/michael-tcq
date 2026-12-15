import { test, expect } from './fixtures.js';
import { createMeeting, drawn, goToAgendaTab, openSecondContext, raisePointOfOrder } from './helpers.js';

/**
 * The autocomplete dropdown is wired to the same /api/users/autocomplete
 * endpoint in mock-auth (local dev) mode and real-OAuth mode; this spec
 * exercises the mock-auth path, which is what the e2e harness uses.
 *
 * In mock auth the directory returns matches from the static TC39 seed
 * list (packages/shared/src/devUsers.ts) without any GitHub network call.
 */

test.describe('Username autocomplete', () => {
  test('agenda-form presenters dropdown shows seed-list matches', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    await page.getByRole('button', { name: 'Add item', exact: true }).click();

    const presenters = page.getByLabel('Presenters');
    // Type a substring that should match at least one TC39 seed user.
    // "michael" is a stable choice (multiple michaels in the org).
    await presenters.fill('mich');

    // The combobox debounces 250ms before fetching. waitFor handles both
    // the network round-trip and the React render.
    const listbox = page.getByRole('listbox');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option').first()).toBeVisible();

    // Every option's visible text should mention the query somewhere
    // (login or display name) — the directory ranks by case-insensitive
    // match score.
    const options = await listbox.getByRole('option').all();
    expect(options.length).toBeGreaterThan(0);
    for (const opt of options) {
      const text = (await opt.textContent())?.toLowerCase() ?? '';
      expect(text).toContain('mich');
    }
  });

  test('selecting a suggestion adds it as a chip and clears the input', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);

    await page.getByRole('button', { name: 'Add item', exact: true }).click();

    const presenters = page.getByLabel('Presenters');
    await presenters.fill('mich');

    const firstOption = page.getByRole('listbox').getByRole('option').first();
    await expect(firstOption).toBeVisible();
    // The option lays out login / display name / org as separate inline
    // elements with CSS gap — that gap doesn't show up in textContent, so
    // splitting on whitespace just returns the whole concatenation. Read
    // the login from its dedicated <span> instead, which is the first
    // <span> child of the option (the avatar is an <img>).
    const optionLogin = ((await firstOption.locator('span').first().textContent()) ?? '').trim();
    // Click the first suggestion via mousedown (the combobox commits on
    // mousedown so blur doesn't unmount it first).
    await firstOption.click();

    // The input clears, the suggestion appears as a chip in the row.
    await expect(presenters).toHaveValue('');
    await expect(page.getByText(optionLogin, { exact: true })).toBeVisible();
  });

  test('a long login, name, and organisation stay within the list on a phone, with the badge in view', async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const id = await createMeeting(page);
    // Someone who is in the meeting is marked as such.
    const { context } = await openSecondContext(browser, id, { asUser: 'DanielRosenwasser' });
    await goToAgendaTab(page);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    await page.getByLabel('Presenters').pressSequentially('daniel');
    const option = page.getByRole('option').filter({ hasText: 'in meeting' });
    await expect(option).toBeVisible();
    const { shows, needs } = await page
      .getByRole('listbox')
      .evaluate((list) => ({ shows: list.clientWidth, needs: list.scrollWidth }));
    expect(needs).toBeLessThanOrEqual(shows);
    await expect(option.getByText('DanielRosenwasser', { exact: true })).toBeVisible();
    await context.close();
  });

  test('the suggestions stay below their field as a point of order pushes it down', async ({ page, browser }) => {
    const id = await createMeeting(page);
    const { page: other, context } = await openSecondContext(browser, id, { asUser: 'bob' });
    await goToAgendaTab(page);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const presenters = page.getByLabel('Presenters');
    await presenters.pressSequentially('mich');
    await expect(page.getByRole('option').first()).toBeVisible();
    const place = async () => {
      await drawn(page);
      const field = (await presenters.boundingBox())!;
      const list = (await page.getByRole('listbox').boundingBox())!;
      return { field: field.y, gap: list.y - field.y - field.height };
    };
    const before = await place();
    expect(before.gap).toBeGreaterThanOrEqual(0);

    await raisePointOfOrder(other, 'No sound');
    await expect(page.getByRole('region', { name: /^Point of Order/ })).toContainText('No sound');
    const after = await place();
    expect(after.field).toBeGreaterThan(before.field);
    expect(after.gap).toBeCloseTo(before.gap, 0);
    await context.close();
  });

  test('Enter records the name as typed, though the suggestions open under the pointer', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    const presenters = page.getByLabel('Presenters');
    const options = page.getByRole('listbox').getByRole('option');

    // Leave the pointer where the 2nd suggestion will be.
    await presenters.fill('mich');
    const { x, y, width, height } = (await options.nth(1).boundingBox())!;
    await presenters.fill('');
    await expect(options).toHaveCount(0);
    await page.mouse.move(x + width / 2, y + height / 2);

    await presenters.pressSequentially('mich');
    await expect(options.nth(1)).toBeVisible();
    await drawn(page);
    await expect(page.getByRole('option', { selected: true })).toHaveCount(0);
    await presenters.press('Enter');
    await expect(page.getByRole('button', { name: 'Remove mich', exact: true })).toBeVisible();

    // Once it moves, the pointer highlights what it is over, for Enter to take.
    await presenters.pressSequentially('mich');
    await expect(options.nth(1)).toBeVisible();
    await page.mouse.move(x + width / 2 + 5, y + height / 2);
    const highlighted = page.getByRole('option', { selected: true });
    await expect(highlighted).toHaveCount(1);
    const login = (await highlighted.locator('span').first().textContent())!;
    await presenters.press('Enter');
    await expect(page.getByRole('button', { name: `Remove ${login}`, exact: true })).toBeVisible();
  });
});
