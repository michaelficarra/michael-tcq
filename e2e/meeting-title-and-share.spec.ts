import { test, expect, type Page } from '@playwright/test';
import { createMeeting, openSecondContext, waitForHomePage } from './helpers.js';
import { getClipboard, installClipboardMock } from './mocks.js';

/**
 * Meeting titles (PRD: Meetings → Meeting Title) and the Invite people
 * dialog reached from Share in the hamburger menu (PRD: Meetings → Sharing a
 * Meeting).
 */

function nav(page: Page) {
  return page.getByRole('navigation', { name: 'Main navigation' });
}

/** Open the Invite people dialog from the hamburger menu. */
async function openShare(page: Page) {
  // The menu offers Share only once the meeting has loaded, and the home
  // page's own menu can linger just after the URL changes.
  await expect(nav(page).getByRole('status')).toHaveText('Live');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('menuitem', { name: 'Share' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite people' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('Meeting title', () => {
  test('a meeting created with a title shows it in the nav', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Meeting title').fill('  TC39 plenary ');
    await page.getByRole('button', { name: 'Start a New Meeting' }).click();
    await page.waitForURL(/\/meeting\//);

    await expect(nav(page).getByRole('button', { name: 'TC39 plenary, rename meeting' })).toBeVisible();
    // The logo shows only its icon, but its link keeps its name.
    await expect(nav(page).getByRole('link', { name: 'TCQ' })).toBeVisible();
  });

  test('a chair renames the meeting and every participant sees it live', async ({ browser, page }) => {
    const meetingId = await createMeeting(page, { title: '' });
    const second = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      await expect(nav(second.page).getByRole('status')).toHaveText('Live');

      // Until a chair renames it, a meeting is titled with its ID.
      await expect(nav(second.page).getByText(meetingId)).toBeVisible();
      await nav(page)
        .getByRole('button', { name: `${meetingId}, rename meeting` })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Rename meeting' });
      await expect(dialog.getByLabel('Meeting title')).toHaveValue(meetingId);
      await dialog.getByLabel('Meeting title').fill('TC39 plenary');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(dialog).not.toBeVisible();

      await expect(nav(page).getByRole('button', { name: 'TC39 plenary, rename meeting' })).toBeVisible();
      await expect(nav(second.page).getByText('TC39 plenary')).toBeVisible();
      // Participants can't rename the meeting.
      await expect(nav(second.page).getByRole('button', { name: /rename meeting/ })).toHaveCount(0);

      // Esc abandons an edit.
      await nav(page).getByRole('button', { name: 'TC39 plenary, rename meeting' }).click();
      await dialog.getByLabel('Meeting title').fill('Abandoned');
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(nav(second.page).getByText('TC39 plenary')).toBeVisible();

      // Saving an empty title resets it to the meeting ID.
      await nav(page).getByRole('button', { name: 'TC39 plenary, rename meeting' }).click();
      await expect(dialog.getByLabel('Meeting title')).toHaveValue('TC39 plenary');
      await dialog.getByLabel('Meeting title').fill('');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await expect(nav(page).getByRole('button', { name: `${meetingId}, rename meeting` })).toBeVisible();
      await expect(nav(second.page).getByText(meetingId)).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test("a chair's title takes no more room in the nav than a participant's", async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'alice' });
    try {
      // The tabs follow the title, so they start at the same place only if
      // the chair's title button is exactly as wide as the participant's
      // plain title: for a short title, and for one long enough to truncate.
      for (const title of [
        'TC39 plenary',
        'Ecma TC39 112th meeting, hosted by an example member organisation in Tokyo, Japan, with remote participation',
      ]) {
        await nav(page)
          .getByRole('button', { name: /rename meeting/ })
          .click();
        const dialog = page.getByRole('dialog', { name: 'Rename meeting' });
        await dialog.getByLabel('Meeting title').fill(title);
        await dialog.getByRole('button', { name: 'Save' }).click();
        // The rename reaches each page separately; measure once both show it.
        await expect(nav(page).getByRole('button', { name: `${title}, rename meeting` })).toBeVisible();
        await expect(nav(second.page).getByText(title)).toBeVisible();

        const chairTab = await nav(page).getByRole('tab', { name: 'Agenda' }).boundingBox();
        const participantTab = await nav(second.page).getByRole('tab', { name: 'Agenda' }).boundingBox();
        expect(chairTab!.x).toBeCloseTo(participantTab!.x, 0);
      }
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Sharing a meeting', () => {
  test('Share is in the meeting menu but not the home page menu', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('menuitem', { name: 'Log out' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Share' })).toHaveCount(0);
  });

  test('the Invite people dialog offers the link, a QR code, and the meeting ID', async ({ page }) => {
    await installClipboardMock(page);
    const meetingId = await createMeeting(page);
    const dialog = await openShare(page);

    const link = new URL(`/meeting/${encodeURIComponent(meetingId)}`, page.url()).href;
    await expect(dialog.getByLabel('Meeting link', { exact: true })).toHaveValue(link);
    await expect(dialog.getByRole('img', { name: 'QR code for the meeting link' })).toBeVisible();
    await expect(dialog.getByText(meetingId)).toBeVisible();

    await dialog.getByRole('button', { name: 'Copy link' }).click();
    const copied = page.getByRole('status').filter({ hasText: 'Copied' });
    await expect(copied).toBeVisible();
    // Below the button, so it can't cover the dialog's close button above.
    const copiedBox = await copied.boundingBox();
    const copyBox = await dialog.getByRole('button', { name: 'Copy link' }).boundingBox();
    expect(copiedBox!.y).toBeGreaterThanOrEqual(copyBox!.y + copyBox!.height);
    expect(await getClipboard(page)).toEqual([link]);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
  });

  test('the heading names a titled meeting', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByLabel('Meeting title').fill('TC39 plenary');
    await page.getByRole('button', { name: 'Start a New Meeting' }).click();
    await page.waitForURL(/\/meeting\//);

    const dialog = await openShare(page);
    await expect(dialog.getByRole('heading')).toHaveText('Invite people to TC39 plenary');
  });
});
