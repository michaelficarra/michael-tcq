import { test, expect } from './fixtures.js';
import { addChair, createMeeting, switchUser, goToAgendaTab, waitForHomePage } from './helpers.js';

/**
 * Multi-tab session sync (PRD § Authentication):
 *
 *  "Logging in, logging out, or switching mock users in one browser tab is
 *   reflected in all other open tabs of the same browser without losing
 *   in-progress edits."
 *
 * The relevant signal here is *same-browser*, *same-cookie* tabs — two pages
 * inside one `BrowserContext`. (Cross-context is a different thing entirely:
 * different cookie jars, different sessions.)
 */

test.describe('Multi-tab auth sync (same browser context)', () => {
  test('logging out in tab A shows the login page in tab B', async ({ context }) => {
    const tabA = await context.newPage();
    const tabB = await context.newPage();
    await waitForHomePage(tabA);
    await waitForHomePage(tabB);

    await tabA.getByRole('button', { name: 'Open menu' }).click();
    await tabA.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(tabA.getByText('Welcome to TCQ')).toBeVisible();

    // Nobody touches tab B, which hears of it from tab A.
    await expect(tabB.getByText('Welcome to TCQ')).toBeVisible();
  });

  // PRD § Authentication promises that "switching mock users in one browser
  // tab is reflected in all other open tabs... without losing in-progress
  // edits (form drafts, scroll position, open meeting view)".
  test('switching user in tab A does not blow away an in-progress draft in tab B', async ({ context }) => {
    const tabA = await context.newPage();
    const tabB = await context.newPage();

    await tabA.goto('/');
    await createMeeting(tabB);

    // In tab B, open the form for a new agenda item and partly fill it.
    // Add 'bob' as a co-chair so the form is still available to bob after
    // switching users.
    await goToAgendaTab(tabB);
    await addChair(tabB, 'bob');
    await tabB.getByRole('button', { name: 'Add item', exact: true }).click();
    await tabB.getByLabel('Agenda item name').fill('In-progress draft');

    await tabA.goto('/');
    await switchUser(tabA, 'bob');
    await expect(tabA.getByRole('navigation')).toContainText('bob');

    // Once tab B has picked up the switch, its draft is still populated.
    await expect(tabB.getByRole('navigation')).toContainText('bob');
    await expect(tabB.getByLabel('Agenda item name')).toHaveValue('In-progress draft');
  });
});
