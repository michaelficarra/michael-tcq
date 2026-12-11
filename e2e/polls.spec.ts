import { test, expect, type Locator } from '@playwright/test';
import {
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  addAgendaItem,
  startMeeting,
  openSecondContext,
  addQueueEntry,
  chairDock,
  chooseChairAction,
  queueSection,
} from './helpers.js';

import { installClipboardMock, getClipboard } from './mocks.js';

/** Set up a started meeting with one agenda item. */
async function setupStartedMeeting(page: import('@playwright/test').Page) {
  await createMeeting(page);
  await goToAgendaTab(page);
  await addAgendaItem(page, 'Item 1');
  await startMeeting(page);
}

/** Meeting id of the page's current meeting. */
function meetingIdOf(page: import('@playwright/test').Page): string {
  return decodeURIComponent(new URL(page.url()).pathname.split('/meeting/')[1]);
}

/** Start a poll with the setup form's defaults, and wait for it to open. */
async function startDefaultPoll(page: import('@playwright/test').Page) {
  await chooseChairAction(page, 'Create Poll');
  await page.getByRole('dialog', { name: 'Create poll' }).getByRole('button', { name: 'Start Poll' }).click();
  await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
}

/** The running poll's bar, above the entry buttons on every tab. */
function pollBar(page: import('@playwright/test').Page): Locator {
  return page.getByRole('region', { name: 'Poll', exact: true });
}

/** The Vote on the bar, which brings a hidden poll back. */
function barVote(page: import('@playwright/test').Page): Locator {
  return pollBar(page).getByRole('button', { name: 'Vote' });
}

/** Drag with the mouse from the centre of `locator`, `dy` pixels down (or up, if negative). */
async function swipe(page: import('@playwright/test').Page, locator: Locator, dy: number) {
  const box = (await locator.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
}

test.describe('Poll Configuration', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
  });

  test('"Create Poll" button appears for chairs when there is a current agenda item and no active poll', async ({
    page,
  }) => {
    await expect(page.getByRole('button', { name: 'Create Poll' })).toBeVisible();
  });

  test('clicking "Create Poll" opens a setup form modal', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog).toBeVisible();

    // Optional topic input
    await expect(dialog.getByLabel('Poll topic')).toBeVisible();

    // "Allow selecting multiple options" checkbox, checked by default
    const multiSelectCheckbox = dialog.getByLabel('Allow selecting multiple options');
    await expect(multiSelectCheckbox).toBeVisible();
    await expect(multiSelectCheckbox).toBeChecked();

    // Start Poll (footer, rightmost) and the ✕ close in the header
    await expect(dialog.getByRole('button', { name: 'Start Poll' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  });

  test('the setup form opens on its title, so a stray Enter doesn’t close it', async ({ page }) => {
    // The page's first Create Poll also loads the form, after the dialog has
    // opened.
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog.getByRole('heading', { name: 'Create Poll' })).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();

    // The first Tab reaches the ✕.
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  });

  test('the setup form shows the default options with emoji and label', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });

    // Each default option should have its label visible
    const expectedLabels = [
      'Strongly support',
      'Support',
      'Indifferent',
      'Oppose',
      'Strongly oppose',
      'Undecided',
      'Confused',
    ];

    const labelInputs = dialog.getByLabel('Option label');
    await expect(labelInputs).toHaveCount(expectedLabels.length);

    for (let i = 0; i < expectedLabels.length; i++) {
      await expect(labelInputs.nth(i)).toHaveValue(expectedLabels[i]);
    }

    // Each option also has a "Choose emoji" button
    const emojiButtons = dialog.getByLabel('Choose emoji');
    await expect(emojiButtons).toHaveCount(expectedLabels.length);
  });

  test('chairs can remove options but minimum 2 are required', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    const removeButtons = dialog.getByLabel('Remove option');

    // Remove options one at a time until we reach 2. Each remove button is
    // enabled while more than 2 options remain.
    await expect(removeButtons.first()).toBeEnabled();
    const initialCount = await removeButtons.count();
    for (let remaining = initialCount - 1; remaining >= 2; remaining--) {
      await removeButtons.first().click();
      await expect(dialog.getByLabel('Option label')).toHaveCount(remaining);
    }

    // At 2 options, remove buttons should be disabled
    for (const btn of await removeButtons.all()) {
      await expect(btn).toBeDisabled();
    }
  });

  test('the ✕ close button dismisses the setup form without starting a poll', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Close' }).click();

    await expect(dialog).not.toBeVisible();
    // No active poll modal should appear
    await expect(page.getByRole('dialog', { name: 'Active poll' })).not.toBeVisible();
  });

  test('"Start Poll" begins the poll', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();

    const setupDialog = page.getByRole('dialog', { name: 'Create poll' });
    await setupDialog.getByRole('button', { name: 'Start Poll' }).click();

    // The setup dialog should close
    await expect(setupDialog).not.toBeVisible();

    // The active poll dialog should appear
    await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
  });

  test('Esc and a click outside hide the active poll, as they close other dialogs', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setupDialog = page.getByRole('dialog', { name: 'Create poll' });
    await setupDialog.getByRole('button', { name: 'Start Poll' }).click();

    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await expect(activePoll).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(activePoll).not.toBeVisible();
    await barVote(page).click();
    await expect(activePoll).toBeVisible();
    await page.mouse.click(8, 300);
    await expect(activePoll).not.toBeVisible();
  });

  test('a poll that starts while a chair sets up another keeps its votes, and the chair keeps the form', async ({
    browser,
    page,
  }) => {
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      await goToQueueTab(second.page);
      await chooseChairAction(page, 'Create Poll');
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      const topic = setup.getByRole('textbox', { name: 'Poll topic' });
      await topic.fill('The second poll');

      // Another chair starts one, and somebody votes in it.
      await startDefaultPoll(second.page);
      const active = page.getByRole('dialog', { name: 'Active poll' });
      await active.getByRole('button', { name: /Strongly support/ }).click();
      await expect(second.page.getByRole('dialog', { name: 'Active poll' }).getByText('1 voted')).toBeVisible();

      await active.getByRole('button', { name: 'Hide' }).click();
      await expect(setup.getByRole('button', { name: 'Start Poll' })).toBeDisabled();
      await expect(setup.getByText('Stop the running poll first')).toBeVisible();

      await second.page.getByRole('dialog', { name: 'Active poll' }).getByRole('button', { name: 'Stop Poll' }).click();
      await expect(topic).toHaveValue('The second poll');
      await setup.getByRole('button', { name: 'Start Poll' }).click();
      await expect(active.getByRole('heading', { name: 'The second poll' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Reactions', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);

    // Start a poll with defaults
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setupDialog = page.getByRole('dialog', { name: 'Create poll' });
    await setupDialog.getByRole('button', { name: 'Start Poll' }).click();
    await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
  });

  test('active poll modal shows reaction buttons with emoji, label, and count', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    const reactionsGroup = dialog.getByRole('group', {
      name: 'Poll reactions',
    });

    // Every default option should be present as a button
    const expectedLabels = [
      'Strongly support',
      'Support',
      'Indifferent',
      'Oppose',
      'Strongly oppose',
      'Undecided',
      'Confused',
    ];

    for (const label of expectedLabels) {
      // Each button has aria-label "Label: count"
      const button = reactionsGroup.getByRole('button', {
        name: new RegExp(`^${label}: \\d+$`),
      });
      await expect(button).toBeVisible();
    }
  });

  test('clicking a reaction button toggles the selection and updates the count', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });

    // Click "Strongly support" — count should go from 0 to 1
    const button = dialog.getByRole('button', { name: /^Strongly support:/ });
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(button).toHaveAccessibleName('Strongly support: 0');

    await button.click();

    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(button).toHaveAccessibleName('Strongly support: 1');

    // Click again — count should go back to 0
    await button.click();

    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(button).toHaveAccessibleName('Strongly support: 0');
  });

  test('user can select multiple reactions when multi-select is enabled', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });

    const supportBtn = dialog.getByRole('button', { name: /^Support:/ });
    const undecidedBtn = dialog.getByRole('button', { name: /^Undecided:/ });

    await supportBtn.click();
    await undecidedBtn.click();

    // Both should be selected
    await expect(supportBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(undecidedBtn).toHaveAttribute('aria-pressed', 'true');
  });

  test('the poll opens on its title, so a stray key neither votes nor hides it', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    await expect(dialog.getByRole('heading', { name: 'Poll' })).toBeFocused();

    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');

    // The server handles a client's events in order, so any vote the keys
    // cast would be counted by the time this one is.
    const support = dialog.getByRole('button', { name: /^Support:/ });
    await support.click();
    await expect(support).toHaveAccessibleName('Support: 1');
    await expect(dialog.getByRole('button', { pressed: true })).toHaveCount(1);
  });

  test('choosing the option with the longest label, which turns it bold, leaves every bar where it was', async ({
    page,
  }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    const longest = dialog.getByRole('button', { name: /^Strongly support:/ });
    // A row's second cell is its bar's track. Measured once the dialog has
    // finished scaling in, which moves it.
    const trackStart = async () => (await longest.locator(':scope > span').nth(1).boundingBox())!.x;
    await dialog.evaluate((d) => Promise.all(d.getAnimations().map((animation) => animation.finished)));
    const before = await trackStart();

    await longest.click();
    await expect(longest.getByText('Strongly support', { exact: true })).toHaveCSS('font-weight', '600');
    expect(await trackStart()).toBeCloseTo(before, 0);
  });

  test('a focused option is ringed without a fill, and a chosen one is filled and bold', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    const support = dialog.getByRole('button', { name: /^Support:/ });
    const oppose = dialog.getByRole('button', { name: /^Oppose:/ });
    const background = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const unchosen = await background(oppose);

    // Reach Support from the keyboard, which is what shows a focus ring.
    await dialog.getByRole('button', { name: /^Strongly support:/ }).focus();
    await page.keyboard.press('Tab');
    await expect(support).toBeFocused();
    await expect(support).toHaveCSS('outline-style', 'solid');
    await expect(support).toHaveCSS('outline-width', '2px');
    await expect(support).toHaveCSS('outline-offset', '2px');
    expect(await background(support)).toBe(unchosen);
    await expect(support.getByText('Support', { exact: true })).toHaveCSS('font-weight', '400');

    await page.keyboard.press('Space');
    await expect(support).toHaveAttribute('aria-pressed', 'true');
    // Polled, since the fill fades in.
    await expect.poll(() => background(support)).not.toBe(unchosen);
    await expect(support.getByText('Support', { exact: true })).toHaveCSS('font-weight', '600');
    await expect(oppose.getByText('Oppose', { exact: true })).toHaveCSS('font-weight', '400');
  });

  test('each bar sits beside its label, in line with the others, scaled to the most popular option', async ({
    browser,
    page,
  }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    const support = dialog.getByRole('button', { name: /^Support:/ });
    const undecided = dialog.getByRole('button', { name: /^Undecided:/ });
    await support.click();
    await undecided.click();

    // Bob supports too, so Support leads Undecided 2 to 1.
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await second.page
        .getByRole('dialog', { name: 'Active poll' })
        .getByRole('button', { name: /^Support:/ })
        .click();
      await expect(support).toHaveAccessibleName('Support: 2');
    } finally {
      await second.context.close();
    }
    await expect(dialog.getByText('2 voted')).toBeVisible();

    // A row's cells are its label, the bar's track, and its count; the
    // track holds the fill, whose width is set inline.
    const cells = (row: Locator) => row.locator(':scope > span');
    const fill = (row: Locator) => cells(row).nth(1).locator('span');
    await expect(fill(support)).toHaveAttribute('style', /width: 100%/);
    await expect(fill(undecided)).toHaveAttribute('style', /width: 50%/);
    await expect(fill(dialog.getByRole('button', { name: /^Oppose:/ }))).toHaveAttribute('style', /width: 0%/);

    // The rows share one grid, so every track starts at the same point,
    // after the longest label, and none is squeezed to nothing.
    const rows = await dialog.getByRole('group', { name: 'Poll reactions' }).getByRole('button').all();
    expect(rows).toHaveLength(7);
    const boxes = await Promise.all(
      rows.map(async (row) => ({
        label: (await cells(row).nth(0).boundingBox())!,
        track: (await cells(row).nth(1).boundingBox())!,
      })),
    );
    for (const { label, track } of boxes) {
      expect(track.x).toBeCloseTo(boxes[0].track.x, 0);
      expect(track.width).toBeGreaterThan(100);
      expect(label.x + label.width).toBeLessThanOrEqual(track.x);
    }
  });
});

test.describe('Termination', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);

    // Start a poll
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setupDialog = page.getByRole('dialog', { name: 'Create poll' });
    await setupDialog.getByRole('button', { name: 'Start Poll' }).click();
    await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
  });

  test('"Stop Poll" button is visible for chairs during an active poll', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    await expect(dialog.getByRole('button', { name: 'Stop Poll' })).toBeVisible();
  });

  test('"Copy Results" button is visible for chairs during an active poll', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    await expect(dialog.getByRole('button', { name: 'Copy Results' })).toBeVisible();
  });

  test('clicking "Stop Poll" closes the active poll modal', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Active poll' });
    await dialog.getByRole('button', { name: 'Stop Poll' }).click();

    await expect(dialog).not.toBeVisible();

    // "Create Poll" button should reappear since there is no active poll
    await expect(page.getByRole('button', { name: 'Create Poll' })).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// The running poll's layout
// ---------------------------------------------------------------------------

/** How many options {@link startLongPoll} gives its poll: more than fit on any screen tested here. */
const LONG_POLL_OPTIONS = 20;

/** Start a poll with {@link LONG_POLL_OPTIONS} options, the last labelled "Last", and wait for it to open. */
async function startLongPoll(page: import('@playwright/test').Page, topic: string) {
  await chooseChairAction(page, 'Create Poll');
  const setup = page.getByRole('dialog', { name: 'Create poll' });
  await setup.getByLabel('Poll topic').fill(topic);
  const labels = setup.getByLabel('Option label');
  await expect(labels.first()).toBeVisible();
  for (let i = await labels.count(); i < LONG_POLL_OPTIONS; i++) {
    await setup.getByRole('button', { name: /Add Option/i }).click();
    await labels.nth(i).fill(i === LONG_POLL_OPTIONS - 1 ? 'Last' : `Extra ${i}`);
  }
  await setup.getByRole('button', { name: 'Start Poll' }).click();
  await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
}

/**
 * Which scrollbar the running poll shows at rest: `native`, one that takes up
 * space beside the content, and so always shows; `drawn`, the app's own, in
 * place of a native one that shows only during scrolling; or `none`. Which of
 * the first 2 it is depends on the browser and the platform.
 */
async function pollScrollbar(page: import('@playwright/test').Page): Promise<'native' | 'drawn' | 'none'> {
  return page.getByRole('group', { name: 'Poll reactions' }).evaluate((options) => {
    let scroller = options.parentElement!;
    while (getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement!;
    if (scroller.offsetWidth - scroller.clientWidth > 2) return 'native';
    const thumb = scroller.nextElementSibling?.firstElementChild?.getBoundingClientRect();
    return thumb && thumb.width > 0 && thumb.height > 0 ? 'drawn' : 'none';
  });
}

test.describe('The running poll’s layout', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
  });

  test('the chair’s buttons are below the options, away from Hide, and a poll that fits shows no scrollbar', async ({
    page,
  }) => {
    await startDefaultPoll(page);
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    const options = activePoll.getByRole('group', { name: 'Poll reactions' });
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    const bottom = async (locator: Locator) => {
      const box = (await locator.boundingBox())!;
      return box.y + box.height;
    };

    expect(await bottom(activePoll.getByRole('button', { name: 'Hide' }))).toBeLessThan(await top(options));
    for (const name of ['Copy Results', 'Stop Poll']) {
      expect(await top(activePoll.getByRole('button', { name }))).toBeGreaterThan(await bottom(options));
    }
    expect(await pollScrollbar(page)).toBe('none');
  });

  for (const [screen, viewport] of [
    ['a wide screen', { width: 1280, height: 720 }],
    ['a phone', { width: 390, height: 844 }],
  ] as const) {
    test.describe(`on ${screen}`, () => {
      test.use({ viewport });

      test('options that don’t fit scroll under a visible scrollbar, while the rest of the poll stays put', async ({
        page,
      }) => {
        await startLongPoll(page, 'Which weeks?');
        const activePoll = page.getByRole('dialog', { name: 'Active poll' });
        const lastOption = activePoll.getByRole('button', { name: /^Last:/ });
        const fixed = [
          activePoll.getByRole('heading', { name: 'Which weeks?' }),
          activePoll.getByRole('button', { name: 'Hide' }),
          activePoll.getByText('0 voted'),
          activePoll.getByRole('button', { name: 'Copy Results' }),
          activePoll.getByRole('button', { name: 'Stop Poll' }),
        ];

        await expect(lastOption).not.toBeInViewport();
        await expect.poll(() => pollScrollbar(page)).not.toBe('none');

        await activePoll.getByRole('button', { name: /^Support:/ }).hover();
        await page.mouse.wheel(0, 5000);
        await expect(lastOption).toBeInViewport({ ratio: 1 });
        for (const part of fixed) await expect(part).toBeInViewport({ ratio: 1 });

        // The last option is clear of the footer, so it can be chosen.
        await lastOption.click();
        await expect(lastOption).toHaveAttribute('aria-pressed', 'true');
      });

      test('the longest question leaves room for the options, and can be read to its end', async ({ page }) => {
        const question = `${'word '.repeat(149)}end?`;
        await startLongPoll(page, question);
        const activePoll = page.getByRole('dialog', { name: 'Active poll' });
        await expect(activePoll.getByRole('button', { name: /^Strongly support:/ })).toBeInViewport({ ratio: 1 });
        for (const name of ['Hide', 'Stop Poll']) {
          await expect(activePoll.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
        }

        // Scrolling over the question moves it alone.
        const heading = activePoll.getByRole('heading', { name: question });
        const headingBottom = async () => {
          const box = (await heading.boundingBox())!;
          return box.y + box.height;
        };
        const optionsTop = (await activePoll.getByRole('group', { name: 'Poll reactions' }).boundingBox())!.y;
        const hide = (await activePoll.getByRole('button', { name: 'Hide' }).boundingBox())!;
        await page.mouse.move(hide.x - 100, hide.y + hide.height / 2);
        await page.mouse.wheel(0, 5000);
        await expect.poll(headingBottom).toBeLessThanOrEqual(optionsTop);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Hiding the poll, and the poll on phones
// ---------------------------------------------------------------------------

test.describe('Hiding the poll', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
    await startDefaultPoll(page);
  });

  test('Hide puts the poll away into its bar above the entry buttons, whose Vote brings it back', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await activePoll.getByRole('button', { name: /^Support:/ }).click();
    await expect(activePoll.getByText('1 voted')).toBeVisible();
    await activePoll.getByRole('button', { name: 'Hide' }).click();
    await expect(activePoll).not.toBeVisible();

    await expect(barVote(page)).toHaveAccessibleDescription(/^Poll \d+:\d\d · 1 voted$/);
    const bar = (await pollBar(page).boundingBox())!;
    const entryButtons = (await page.getByRole('group', { name: 'Queue entry types' }).boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(entryButtons.y);
    await barVote(page).click();
    await expect(activePoll).toBeVisible();
    await expect(activePoll.getByRole('button', { name: /^Support:/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the bar is below every tab, and names the question the poll asks', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await activePoll.getByRole('button', { name: 'Stop Poll' }).click();
    await chooseChairAction(page, 'Create Poll');
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByLabel('Poll topic').fill('Advance to **Stage 4**?');
    await setup.getByRole('button', { name: 'Start Poll' }).click();
    await activePoll.getByRole('button', { name: 'Hide' }).click();
    await expect(pollBar(page).getByText('Advance to Stage 4?')).toBeVisible();

    await goToLogTab(page);
    // Anywhere on the bar will do.
    await pollBar(page).getByText('Advance to Stage 4?').click({ force: true });
    await expect(activePoll).toBeVisible();
    await expect(page).toHaveURL(/#log$/);
  });

  test('a poll brought back from the keyboard hands focus back to Vote when hidden again', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await activePoll.getByRole('button', { name: 'Hide' }).click();

    // From the keyboard, since WebKit on macOS doesn't focus a clicked
    // button, leaving nothing for the dialog to give focus back to.
    await barVote(page).focus();
    await page.keyboard.press('Enter');
    await expect(activePoll).toBeVisible();
    // The poll opens on its title, and Hide is the next stop.
    await page.keyboard.press('Tab');
    await expect(activePoll.getByRole('button', { name: 'Hide' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(activePoll).not.toBeVisible();
    await expect(barVote(page)).toBeFocused();
  });

  test('while the poll is hidden, the chair can carry on with the queue', async ({ page }) => {
    await page.getByRole('dialog', { name: 'Active poll' }).getByRole('button', { name: 'Hide' }).click();
    await addQueueEntry(page, 'New Topic', 'Memory overhead');
    await chairDock(page).getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByRole('region', { name: 'Speaking' })).toContainText('Memory overhead');
    await expect(barVote(page)).toBeVisible();
  });

  test('a poll opens for everyone over whichever tab they have open', async ({ browser, page }) => {
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      const secondPoll = second.page.getByRole('dialog', { name: 'Active poll' });
      await expect(secondPoll).toBeVisible();
      await page.getByRole('dialog', { name: 'Active poll' }).getByRole('button', { name: 'Stop Poll' }).click();
      await expect(secondPoll).not.toBeVisible();
      await goToLogTab(second.page);

      // The chair starts the next poll from the dock on the Agenda tab.
      await goToAgendaTab(page);
      await startDefaultPoll(page);
      await expect(page).toHaveURL(/#agenda$/);
      await expect(secondPoll).toBeVisible();
      await expect(second.page).toHaveURL(/#log$/);
    } finally {
      await second.context.close();
    }
  });

  test('hiding is personal, and the next poll opens even for someone who hid the last', async ({ browser, page }) => {
    // The poll is already open as the second context joins.
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      const secondPoll = second.page.getByRole('dialog', { name: 'Active poll' });
      await expect(secondPoll).toBeVisible();

      await page.getByRole('dialog', { name: 'Active poll' }).getByRole('button', { name: 'Hide' }).click();
      await expect(barVote(page)).toBeVisible();
      await expect(secondPoll).toBeVisible();

      // Another chair stops the poll and starts the next.
      await secondPoll.getByRole('button', { name: 'Stop Poll' }).click();
      await expect(barVote(page)).not.toBeVisible();
      await startDefaultPoll(second.page);
      await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Polls on phones', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
    await startDefaultPoll(page);
  });

  test('the poll rises as a sheet from the bottom edge, leaving the speaker in view above it', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    // Polled, since the sheet slides up into place as it opens.
    await expect
      .poll(async () => {
        const box = (await activePoll.boundingBox())!;
        return [box.x, box.width, box.y + box.height];
      })
      .toEqual([0, 390, 844]);

    const sheetTop = (await activePoll.boundingBox())!.y;
    const speaking = (await page.getByRole('region', { name: 'Speaking' }).boundingBox())!;
    expect(speaking.y + speaking.height).toBeLessThanOrEqual(sheetTop);
  });

  test('Hide lowers the sheet to a bar above the entry buttons, and Vote on the bar raises it', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await activePoll.getByRole('button', { name: 'Hide' }).click();
    await expect(activePoll).not.toBeVisible();

    await expect(barVote(page)).toHaveAccessibleDescription(/^Poll \d+:\d\d · 0 voted$/);
    // Stacked at the foot of the page: the bar, the entry buttons, then the
    // chair dock.
    const bar = (await pollBar(page).boundingBox())!;
    const entries = (await page.getByRole('group', { name: 'Queue entry types' }).boundingBox())!;
    const dock = (await chairDock(page).boundingBox())!;
    expect(bar.y + bar.height).toBeCloseTo(entries.y, 0);
    expect(entries.y + entries.height).toBeCloseTo(dock.y, 0);

    await pollBar(page).getByRole('button', { name: 'Vote' }).click();
    await expect(activePoll).toBeVisible();
  });

  test('the bar stays at the foot of every tab, and brings the poll back over the tab that is open', async ({
    page,
  }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    await activePoll.getByRole('button', { name: 'Hide' }).click();
    await expect(activePoll).not.toBeVisible();

    await goToAgendaTab(page);
    const bar = (await pollBar(page).boundingBox())!;
    const entries = (await page.getByRole('group', { name: 'Queue entry types' }).boundingBox())!;
    expect(bar.y + bar.height).toBeCloseTo(entries.y, 0);
    await pollBar(page).getByRole('button', { name: 'Vote' }).click();
    await expect(activePoll).toBeVisible();
    await expect(page).toHaveURL(/#agenda$/);
  });

  test('a swipe down on the top of the sheet lowers it, and a swipe up on the bar raises it', async ({ page }) => {
    const activePoll = page.getByRole('dialog', { name: 'Active poll' });
    const heading = activePoll.getByRole('heading', { name: 'Poll' });
    const sheetBottom = async () => {
      const box = (await activePoll.boundingBox())!;
      return box.y + box.height;
    };
    await expect.poll(sheetBottom).toBe(844);

    // A short swipe springs back.
    await swipe(page, heading, 30);
    await expect(activePoll).toBeVisible();
    await expect.poll(sheetBottom).toBe(844);

    await swipe(page, heading, 150);
    await expect(activePoll).not.toBeVisible();

    await swipe(page, pollBar(page), -150);
    await expect(activePoll).toBeVisible();
    // Opened afresh, the sheet sits on the bottom edge again rather than
    // where the last swipe let go of it.
    await expect.poll(sheetBottom).toBe(844);
  });
});

// ---------------------------------------------------------------------------
// Poll configuration — option editing and single-select mode
// ---------------------------------------------------------------------------

test.describe('Poll setup option editing', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
  });

  test('chairs can add a new option and edit its label', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create poll' });

    const labels = dialog.getByLabel('Option label');
    await expect(labels.first()).toBeVisible();
    const initialCount = await labels.count();

    // Add an option — a new input appears at the end with an empty label.
    await dialog.getByRole('button', { name: /Add Option/i }).click();
    await expect(labels).toHaveCount(initialCount + 1);

    // Fill the new option's label.
    const newOption = labels.nth(initialCount);
    await expect(newOption).toHaveValue('');
    await newOption.fill('Custom label');
    await expect(newOption).toHaveValue('Custom label');

    // Edit an existing label.
    const first = dialog.getByLabel('Option label').first();
    await first.fill('Edited label');
    await expect(first).toHaveValue('Edited label');
  });

  test('a newly added option gets an emoji that no other option uses', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });

    const labels = setup.getByLabel('Option label');
    await expect(labels.first()).toBeVisible();
    const initialCount = await labels.count();

    const addOption = setup.getByRole('button', { name: /Add Option/i });
    await addOption.click();
    await addOption.click();
    await expect(labels).toHaveCount(initialCount + 2);
    await labels.nth(initialCount).fill('First custom');
    await labels.nth(initialCount + 1).fill('Second custom');

    const emoji = await setup.getByRole('button', { name: 'Choose emoji' }).allTextContents();
    expect(new Set(emoji).size).toBe(emoji.length);

    // Starting the poll drops any option without an emoji, so both custom
    // options appearing with the emoji shown in the form proves each was
    // given one.
    await setup.getByRole('button', { name: 'Start Poll' }).click();
    const active = page.getByRole('dialog', { name: 'Active poll' });
    await expect(active.getByRole('button', { name: /^First custom:/ })).toContainText(emoji[initialCount]);
    await expect(active.getByRole('button', { name: /^Second custom:/ })).toContainText(emoji[initialCount + 1]);
  });

  test('single-select mode replaces previous selection on a new click', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });

    // Uncheck "Allow selecting multiple options" → single-select mode.
    const multi = setup.getByLabel('Allow selecting multiple options');
    await expect(multi).toBeChecked();
    await multi.uncheck();

    await setup.getByRole('button', { name: 'Start Poll' }).click();
    const active = page.getByRole('dialog', { name: 'Active poll' });
    await expect(active).toBeVisible();

    const support = active.getByRole('button', { name: /^Support:/ });
    const oppose = active.getByRole('button', { name: /^Oppose:/ });

    await support.click();
    await expect(support).toHaveAttribute('aria-pressed', 'true');

    // Selecting Oppose should auto-deselect Support in single-select mode.
    await oppose.click();
    await expect(oppose).toHaveAttribute('aria-pressed', 'true');
    await expect(support).toHaveAttribute('aria-pressed', 'false');
  });
});

// ---------------------------------------------------------------------------
// Emoji picker — placement, dismissal, theme, and every Emoji version
// ---------------------------------------------------------------------------

/**
 * One emoji introduced in each Emoji version, as Emojibase numbers them,
 * with the name the picker labels it by. From Emoji 11.0 on, each Emoji
 * version came with the Unicode version of the same number. Before that,
 * 0.6 and 0.7 are the emoji that Unicode 6.0 and 7.0 encoded ahead of the
 * first Emoji version, and Emoji 1.0 to 5.0 spanned Unicode 8.0 to 10.0.
 * Emoji 2.0, 4.0, 12.1, 13.1, and 15.1 encoded no new characters, only new
 * sequences or existing symbols newly given emoji status, so their entries
 * are of that kind.
 */
const EMOJI_BY_VERSION = [
  { version: 0.6, emoji: '😃', name: 'grinning face with big eyes' },
  { version: 0.7, emoji: '🕳️', name: 'hole' },
  { version: 1, emoji: '🙃', name: 'upside-down face' },
  { version: 2, emoji: '🗨️', name: 'left speech bubble' },
  { version: 3, emoji: '🤣', name: 'rolling on the floor laughing' },
  { version: 4, emoji: '⚕️', name: 'medical symbol' },
  { version: 5, emoji: '🤩', name: 'star-struck' },
  { version: 11, emoji: '🥳', name: 'partying face' },
  { version: 12, emoji: '🥱', name: 'yawning face' },
  { version: 12.1, emoji: '🧑‍🦰', name: 'person: red hair' },
  { version: 13, emoji: '🥸', name: 'disguised face' },
  { version: 13.1, emoji: '😶‍🌫️', name: 'face in clouds' },
  { version: 14, emoji: '🫠', name: 'melting face' },
  { version: 15, emoji: '🫨', name: 'shaking face' },
  { version: 15.1, emoji: '🐦‍🔥', name: 'phoenix' },
  { version: 16, emoji: '🫩', name: 'face with bags under eyes' },
  { version: 17, emoji: '🫪', name: 'distorted face' },
  { version: 18, emoji: '🫫', name: 'cracking face' },
];

test.describe('Emoji picker', () => {
  test.beforeEach(async ({ page }) => {
    await setupStartedMeeting(page);
  });

  test('opening the picker focuses its search field', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByRole('button', { name: 'Choose emoji' }).first().click();

    await expect(setup.locator('emoji-picker').getByRole('combobox', { name: 'Search' })).toBeFocused();
  });

  test('the picker opens beside its emoji button without scrolling the form', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    const emojiButton = setup.getByRole('button', { name: 'Choose emoji' }).first();
    await emojiButton.click();
    const picker = setup.locator('emoji-picker');
    await expect(picker).toBeVisible();

    const buttonBox = (await emojiButton.boundingBox())!;
    const pickerBox = (await picker.boundingBox())!;
    expect(pickerBox.x).toBeCloseTo(buttonBox.x + buttonBox.width + 4, 0);
    expect(pickerBox.y).toBeCloseTo(buttonBox.y, 0);

    // A picker laid out inside the dialog's box rather than over it would
    // stretch the dialog's scrollable area.
    const overflow = await setup.evaluate((dialog) => ({
      x: dialog.scrollWidth - dialog.clientWidth,
      y: dialog.scrollHeight - dialog.clientHeight,
    }));
    expect(overflow).toEqual({ x: 0, y: 0 });
  });

  test('Escape closes the picker, leaving the form open and its emoji button focused', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    const emojiButton = setup.getByRole('button', { name: 'Choose emoji' }).first();
    await emojiButton.click();
    const search = setup.locator('emoji-picker').getByRole('combobox', { name: 'Search' });
    await expect(search).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(setup.locator('emoji-picker')).toHaveCount(0);
    await expect(setup).toBeVisible();
    await expect(emojiButton).toBeFocused();
  });

  test('clicking elsewhere in the form closes the picker', async ({ page }) => {
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByRole('button', { name: 'Choose emoji' }).first().click();
    await expect(setup.locator('emoji-picker')).toBeVisible();

    await setup.getByRole('heading', { name: 'Create Poll' }).click();

    await expect(setup.locator('emoji-picker')).toHaveCount(0);
    await expect(setup).toBeVisible();
  });

  for (const { theme, os } of [
    { theme: 'Dark', os: 'light' },
    { theme: 'Light', os: 'dark' },
  ] as const) {
    test(`the picker follows the ${theme} theme over a ${os} OS colour scheme`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: os });
      await page.getByLabel('Open menu').click();
      await page.getByRole('menuitem', { name: 'Preferences' }).click();
      const prefs = page.getByRole('dialog', { name: 'Preferences' });
      await prefs.getByLabel('Theme').selectOption({ label: theme });
      await page.keyboard.press('Escape');
      await expect(prefs).toBeHidden();

      await page.getByRole('button', { name: 'Create Poll' }).click();
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      await setup.getByRole('button', { name: 'Choose emoji' }).first().click();

      await expect(setup.locator('emoji-picker')).toHaveCSS('color-scheme', theme.toLowerCase());
    });
  }

  for (const { version, emoji, name } of EMOJI_BY_VERSION) {
    test(`an emoji introduced in Emoji ${version.toFixed(1)} can be selected`, async ({ page }) => {
      await page.getByRole('button', { name: 'Create Poll' }).click();
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      const emojiButton = setup.getByRole('button', { name: 'Choose emoji' }).first();
      await emojiButton.click();

      // The picker hides any emoji that the browser's fonts can't draw, and
      // test machines' fonts lag the newest Emoji versions. Declaring the
      // version under test as supported turns that detection off, so the
      // picker behaves as it would in a browser that renders the emoji.
      const picker = setup.locator('emoji-picker');
      await picker.evaluate((el, supported) => el.setAttribute('emoji-version', String(supported)), version);

      await picker.getByRole('combobox', { name: 'Search' }).fill(name);
      await picker.getByRole('option', { name: `${emoji}, ${name}` }).click();

      await expect(picker).toHaveCount(0);
      await expect(emojiButton).toHaveText(emoji);
    });
  }
});

// ---------------------------------------------------------------------------
// Reactions — hover tooltip exposes reactor names
// ---------------------------------------------------------------------------

test.describe('Reaction tooltips', () => {
  test('reaction button title carries the reactor name once selected', async ({ page }) => {
    await setupStartedMeeting(page);

    await page.getByRole('button', { name: 'Create Poll' }).click();
    await page.getByRole('dialog', { name: 'Create poll' }).getByRole('button', { name: 'Start Poll' }).click();
    const active = page.getByRole('dialog', { name: 'Active poll' });
    await expect(active).toBeVisible();

    const button = active.getByRole('button', { name: /^Strongly support:/ });
    // Before any reactions the title falls back to the label.
    await expect(button).toHaveAttribute('title', /Strongly support/i);

    await button.click();
    // After reacting, the title should now mention the reactor (the default
    // mock user is "admin" / display name "Admin"). The exact format is up
    // to the component — we only assert the reactor's identity surfaces.
    await expect(button).toHaveAttribute('title', /admin/i);
  });
});

// ---------------------------------------------------------------------------
// Copy Results — clipboard contents sorted by count descending
// ---------------------------------------------------------------------------

test.describe('Copy Results', () => {
  test('Copy Results writes a summary to the clipboard sorted by count descending', async ({ page }) => {
    await installClipboardMock(page);
    await setupStartedMeeting(page);

    await page.getByRole('button', { name: 'Create Poll' }).click();
    await page.getByRole('dialog', { name: 'Create poll' }).getByRole('button', { name: 'Start Poll' }).click();
    const active = page.getByRole('dialog', { name: 'Active poll' });
    await expect(active).toBeVisible();

    // React to two distinct options so the sort has work to do. With one
    // viewer we can only produce counts of 0 or 1, but the sort criterion
    // ("sort by count descending") still distinguishes reacted vs unreacted.
    const support = active.getByRole('button', { name: /^Support:/ });
    await support.click();
    // Wait for the server round-trip to apply before copying — Copy Results
    // builds its summary synchronously from the client's current
    // poll.reactions, so without this wait the clipboard can land an
    // all-zero snapshot. The title gaining the reactor's name is the same
    // settle signal used by the "Reaction tooltips" test above.
    await expect(support).toHaveAttribute('title', /admin/i);

    await active.getByRole('button', { name: 'Copy Results' }).click();

    // The copy is confirmed with a brief, self-dismissing "Copied" tooltip.
    await expect(page.getByText('Copied')).toBeVisible();

    const writes = await getClipboard(page);
    expect(writes.length).toBeGreaterThan(0);
    const summary = writes.at(-1)!;
    // The first non-zero line should be the reacted option.
    const firstLine = summary.split('\n').find((l) => /\b1\b/.test(l));
    expect(firstLine).toMatch(/Support/);

    // …and the confirmation clears itself without any dismissal action.
    await expect(page.getByText('Copied')).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// Log — the poll's results surface after Stop Poll
// ---------------------------------------------------------------------------

test.describe('Poll log entry', () => {
  test('stopping a poll records its results in the meeting log', async ({ page }) => {
    await setupStartedMeeting(page);

    await page.getByRole('button', { name: 'Create Poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByLabel('Poll topic').fill('Approve this proposal?');
    await setup.getByRole('button', { name: 'Start Poll' }).click();

    const active = page.getByRole('dialog', { name: 'Active poll' });
    await expect(active).toBeVisible();

    // Cast one reaction so the log records a non-zero voter count.
    await active.getByRole('button', { name: /^Strongly support:/ }).click();

    await active.getByRole('button', { name: 'Stop Poll' }).click();
    await expect(active).not.toBeVisible();

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });

    // The log includes a poll card with the topic, voter count, and
    // each option's count.
    await expect(logPanel.getByText(/Poll: Approve this proposal\?/)).toBeVisible();
    await expect(logPanel.getByText(/1 voter/)).toBeVisible();
    await expect(logPanel.getByText(/Strongly support\s*1 vote\b/)).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Poll requests — participants propose, chairs approve or dismiss
// ---------------------------------------------------------------------------

test.describe('Poll requests', () => {
  /**
   * Wait out the Queue tab's interaction lock. A request arriving (or
   * changing) locks the whole tab for a brief cooldown, and clicks during
   * it are swallowed by design. Nothing is `disabled` meanwhile, so
   * Playwright's actionability checks pass and a swallowed click fails
   * silently.
   *
   * `arrived` must be something that exists only once the change has
   * reached `page`, such as the new request's topic. Before the change
   * arrives the tab is unlocked, so checking any earlier passes at once and
   * the next click lands just as the lock engages. The lock is set in the
   * same commit that renders the change, so once `arrived` is visible the
   * lock is either on or already over.
   */
  async function waitForUnlock(page: import('@playwright/test').Page, arrived: import('@playwright/test').Locator) {
    await expect(arrived).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).not.toHaveAttribute('data-interaction-locked', {
      timeout: 5000,
    });
  }

  /** As a participant, open the request form, set a topic, and submit. */
  async function requestPollAs(page: import('@playwright/test').Page, topic: string) {
    await page.getByRole('button', { name: 'Request Poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Request poll' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Poll topic').fill(topic);
    await dialog.getByRole('button', { name: 'Request Poll' }).click();
    await expect(dialog).not.toBeVisible();
  }

  test('participants see "Request Poll" instead of "Create Poll"; chairs see the reverse', async ({
    browser,
    page,
  }) => {
    await setupStartedMeeting(page);
    await expect(page.getByRole('button', { name: 'Create Poll' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request Poll' })).toHaveCount(0);

    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await expect(second.page.getByRole('button', { name: 'Request Poll' })).toBeVisible();
      await expect(second.page.getByRole('button', { name: 'Create Poll' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a participant requests a poll, the chair approves it, and the poll opens for both', async ({
    browser,
    page,
  }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Temp check: ship it?');

      // Requester sees their own pending request with Edit and Withdraw…
      const participantList = second.page.getByRole('region', { name: 'Poll Requests' });
      await expect(participantList).toBeVisible();
      await expect(participantList.getByText('Temp check: ship it?')).toBeVisible();
      await expect(participantList.getByRole('button', { name: 'Edit', exact: true })).toHaveAccessibleDescription(
        /Temp check: ship it\?/,
      );
      await expect(participantList.getByRole('button', { name: 'Withdraw' })).toBeVisible();
      // …and no poll has started yet.
      await expect(second.page.getByRole('dialog', { name: 'Active poll' })).not.toBeVisible();

      // Chair sees the request with the requester's name. Review opens the
      // review dialog: the full proposal in the editable setup form, with
      // Approve.
      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      await expect(chairList).toBeVisible();
      await expect(chairList.getByText('Temp check: ship it?')).toBeVisible();
      await expect(chairList.getByText(/bob/i).first()).toBeVisible();
      // No blind inline approve — approval happens after reviewing.
      await expect(chairList.getByRole('button', { name: 'Approve' })).toHaveCount(0);
      await waitForUnlock(page, chairList.getByText('Temp check: ship it?'));
      await chairList.getByRole('button', { name: 'Review', exact: true }).click();

      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(review).toBeVisible();
      await expect(review.getByLabel('Poll topic')).toHaveValue('Temp check: ship it?');
      await expect(review.getByLabel('Option label')).toHaveCount(7);
      await expect(review.getByText(/bob/i).first()).toBeVisible();
      // Footer order: destructive on the left, the primary "continue" action
      // furthest right; Cancel is the ✕ in the header, not a footer button.
      const footerButtons = review.locator('form > div:last-of-type button');
      await expect(footerButtons.first()).toHaveText('Dismiss request');
      await expect(footerButtons.last()).toHaveText('Approve & Start Poll');
      await expect(review.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
      await expect(review.getByRole('button', { name: 'Close' })).toBeVisible();
      // The chair may edit before approving.
      await review.getByLabel('Poll topic').fill('Temp check: ship it? (chair-edited)');
      await review.getByRole('button', { name: 'Approve & Start Poll' }).click();
      await expect(review).not.toBeVisible();

      // The poll opens for everyone with the requested topic, and the
      // request disappears from both views.
      const chairPoll = page.getByRole('dialog', { name: 'Active poll' });
      await expect(chairPoll).toBeVisible();
      await expect(chairPoll.getByText('Temp check: ship it? (chair-edited)')).toBeVisible();
      await expect(second.page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
      await expect(second.page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);

      // Stopping it logs the poll with the requester attribution.
      await chairPoll.getByRole('button', { name: 'Stop Poll' }).click();
      await expect(chairPoll).not.toBeVisible();
      await goToLogTab(page);
      const logPanel = page.getByRole('tabpanel', { name: 'Log' });
      await expect(logPanel.getByText(/Poll: Temp check: ship it\? \(chair-edited\)/)).toBeVisible();
      await expect(logPanel.getByText('requested by')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a request shows Review beside Dismiss, and a click anywhere else on it reviews it too', async ({
    browser,
    page,
  }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Review me');

      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      await waitForUnlock(page, chairList.getByText('Review me'));
      // Shown with the pointer nowhere near, as a touch screen leaves it.
      await page.mouse.move(0, 0);
      const review = chairList.getByRole('button', { name: 'Review', exact: true });
      const dismiss = chairList.getByRole('button', { name: 'Dismiss', exact: true });
      await expect(review).toHaveCSS('opacity', '1');
      for (const button of [review, dismiss]) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(28);
      }

      // The topic isn't a button of its own, but a click on it opens the
      // request as Review does.
      const topic = (await chairList.getByText('Review me').boundingBox())!;
      await page.mouse.click(topic.x + topic.width / 2, topic.y + topic.height / 2);
      await expect(page.getByRole('dialog', { name: 'Review poll request' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('the chair can dismiss a request without starting a poll', async ({ browser, page }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Please dismiss me');

      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      await expect(chairList.getByText('Please dismiss me')).toBeVisible();
      await waitForUnlock(page, chairList.getByText('Please dismiss me'));
      await chairList.getByRole('button', { name: 'Dismiss', exact: true }).click();

      await expect(page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
      await expect(second.page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: 'Active poll' })).not.toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a participant can withdraw their own request', async ({ browser, page }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Never mind');
      await expect(page.getByRole('region', { name: 'Poll Requests' }).getByText('Never mind')).toBeVisible();

      await second.page
        .getByRole('region', { name: 'Poll Requests' })
        .getByRole('button', { name: 'Withdraw' })
        .click();

      await expect(second.page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a revision made while the chair is reviewing is offered via "Load revision", not swapped in', async ({
    browser,
    page,
  }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'First draft');

      // Chair opens the review dialog on the first draft.
      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      await waitForUnlock(page, chairList.getByText('First draft'));
      await chairList.getByRole('button', { name: 'Review', exact: true }).click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(review.getByLabel('Poll topic')).toHaveValue('First draft');

      // Bob revises it from his own edit dialog.
      await second.page
        .getByRole('region', { name: 'Poll Requests' })
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edit = second.page.getByRole('dialog', { name: 'Edit poll request' });
      await edit.getByLabel('Poll topic').fill('Second draft');
      await edit.getByRole('button', { name: 'Update Request' }).click();
      await expect(edit).not.toBeVisible();

      // Chair still sees the first draft, with a notice offering the revision.
      await expect(review).toBeVisible();
      await expect(review.getByLabel('Poll topic')).toHaveValue('First draft');
      await expect(review.getByRole('status')).toContainText(/revised/i);

      // Loading the revision swaps the contents in.
      await review.getByRole('button', { name: 'Load revision' }).click();
      await expect(review.getByLabel('Poll topic')).toHaveValue('Second draft');
      await expect(review.getByRole('button', { name: 'Approve & Start Poll' })).toBeEnabled({ timeout: 5000 });
      await review.getByRole('button', { name: 'Approve & Start Poll' }).click();
      await expect(page.getByRole('dialog', { name: 'Active poll' }).getByText('Second draft')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test("other participants never receive someone else's request", async ({ browser, page }) => {
    await setupStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    const carol = await openSecondContext(browser, meetingIdOf(page), { asUser: 'carol' });
    try {
      await goToQueueTab(bob.page);
      await goToQueueTab(carol.page);
      await requestPollAs(bob.page, 'Secret-ish topic text');

      // The chair sees it…
      await expect(
        page.getByRole('region', { name: 'Poll Requests' }).getByText('Secret-ish topic text'),
      ).toBeVisible();
      // …Carol's page never has the text anywhere in its DOM (not even
      // hidden), because the server redacts it before sending.
      await expect(carol.page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
      await expect(carol.page.locator('body')).not.toContainText('Secret-ish topic text');
    } finally {
      await bob.context.close();
      await carol.context.close();
    }
  });

  test('a new request briefly locks the whole Queue tab for the chair', async ({ browser, page }) => {
    await setupStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Topic the chair might delete');
    const panel = page.getByRole('tabpanel', { name: 'Queue' });
    const actions = page.getByRole('button', { name: 'Actions for: Topic the chair might delete' });

    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Arrives mid-click');

      await expect(page.getByRole('region', { name: 'Poll Requests' })).toBeVisible();
      await expect(panel).toHaveAttribute('data-interaction-locked', 'true');
      // Clicks during the cooldown are swallowed, the chair dock's included,
      // though the dock itself doesn't move: the entry's menu stays shut…
      await actions.click({ force: true });
      await chairDock(page).getByRole('button', { name: 'Next Speaker' }).click({ force: true });
      await expect(page.getByRole('menu')).toHaveCount(0);

      // …and interaction resumes after the brief cooldown. Had Next Speaker
      // gone through, the entry would have left the queue to be spoken by now.
      await expect(panel).not.toHaveAttribute('data-interaction-locked', { timeout: 5000 });
      await expect(queueSection(page, 'Speaking')).not.toContainText('Topic the chair might delete');
      await actions.click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await expect(actions).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('the chair can approve exactly what is on screen without loading a revision', async ({ browser, page }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'First draft');

      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      await waitForUnlock(page, chairList.getByText('First draft'));
      await chairList.getByRole('button', { name: 'Review', exact: true }).click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await review.getByLabel('Poll topic').fill('Chair wording');

      await second.page
        .getByRole('region', { name: 'Poll Requests' })
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edit = second.page.getByRole('dialog', { name: 'Edit poll request' });
      await edit.getByLabel('Poll topic').fill('Second draft');
      await edit.getByRole('button', { name: 'Update Request' }).click();

      await expect(review.getByRole('status')).toContainText(/revised/i);
      await expect(review.getByLabel('Poll topic')).toHaveValue('Chair wording');
      const approve = review.getByRole('button', { name: 'Approve & Start Poll' });
      await expect(approve).toBeEnabled({ timeout: 5000 });
      await approve.click();

      await expect(page.getByRole('dialog', { name: 'Active poll' }).getByText('Chair wording')).toBeVisible();
      await expect(page.getByRole('region', { name: 'Poll Requests' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a pending request survives a chair-run poll and can be approved afterwards', async ({ browser, page }) => {
    await setupStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Queued behind a running poll');
      const chairList = page.getByRole('region', { name: 'Poll Requests' });
      const reviewButton = chairList.getByRole('button', { name: 'Review', exact: true });

      // Chair starts their own poll directly. With the poll hidden, the
      // request can be reviewed, but not approved until the poll stops.
      await waitForUnlock(page, chairList.getByText('Queued behind a running poll'));
      await page.getByRole('button', { name: 'Create Poll' }).click();
      await page.getByRole('dialog', { name: 'Create poll' }).getByRole('button', { name: 'Start Poll' }).click();
      const active = page.getByRole('dialog', { name: 'Active poll' });
      await expect(active).toBeVisible();
      await active.getByRole('button', { name: 'Hide' }).click();
      await reviewButton.click();
      const pending = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(pending.getByRole('button', { name: 'Approve & Start Poll' })).toBeDisabled();
      await expect(pending.getByText('Stop the running poll first')).toBeVisible();
      await pending.getByRole('button', { name: 'Close' }).click();
      await barVote(page).click();
      await active.getByRole('button', { name: 'Stop Poll' }).click();
      await expect(active).not.toBeVisible();

      // Still listed; review and approve now works.
      await expect(reviewButton).toBeVisible();
      await waitForUnlock(page, reviewButton);
      await reviewButton.click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await review.getByRole('button', { name: 'Approve & Start Poll' }).click();
      await expect(page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
      await expect(second.page.getByRole('dialog', { name: 'Active poll' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test.describe('on phones', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('each request is a card: its topic, then its emoji and age, then its 2 buttons side by side', async ({
      browser,
      page,
    }) => {
      await setupStartedMeeting(page);
      const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
      try {
        await second.page.setViewportSize({ width: 390, height: 844 });
        await goToQueueTab(second.page);
        const requestPoll = second.page.getByRole('button', { name: 'Request Poll' });
        await expect(requestPoll).toBeVisible();
        expect((await requestPoll.boundingBox())!.height).toBeGreaterThanOrEqual(36);
        await requestPollAs(second.page, 'Consensus on Stage 4?');

        // The chair's card, then the requester's own.
        const box = async (locator: Locator) => (await locator.boundingBox())!;
        for (const [viewer, open, remove] of [
          [page, 'Review', 'Dismiss'],
          [second.page, 'Edit', 'Withdraw'],
        ] as const) {
          const card = viewer.getByRole('region', { name: 'Poll Requests' }).getByRole('listitem');
          const topic = card.getByText('Consensus on Stage 4?');
          await expect(topic).toBeVisible();
          const cardBox = await box(card);
          const topicBox = await box(topic);
          const emojiBox = await box(card.getByLabel(/options:/));
          const timeBox = await box(card.locator('time'));
          const openBox = await box(card.getByRole('button', { name: open, exact: true }));
          const removeBox = await box(card.getByRole('button', { name: remove, exact: true }));

          // The topic has the first line to itself, so nothing squeezes it out.
          expect(topicBox.width).toBeGreaterThan(0);
          expect(topicBox.y + topicBox.height).toBeLessThanOrEqual(Math.min(emojiBox.y, timeBox.y));
          // The emoji and the request's age follow, clear of the buttons.
          expect(Math.max(emojiBox.y + emojiBox.height, timeBox.y + timeBox.height)).toBeLessThanOrEqual(
            Math.min(openBox.y, removeBox.y),
          );
          for (const part of [topicBox, emojiBox, timeBox, openBox, removeBox]) {
            expect(part.x).toBeGreaterThanOrEqual(cardBox.x);
            expect(part.x + part.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
          }
          // The buttons share the last line, each big enough to tap.
          expect(removeBox.y).toBeCloseTo(openBox.y, 0);
          expect(openBox.height).toBeGreaterThanOrEqual(36);
          expect(removeBox.height).toBeGreaterThanOrEqual(36);
        }

        // Withdraw takes its own tap, though Review's tappable area covers
        // the rest of the card.
        const ownList = second.page.getByRole('region', { name: 'Poll Requests' });
        await ownList.getByRole('button', { name: 'Withdraw' }).click();
        await expect(ownList).toHaveCount(0);
      } finally {
        await second.context.close();
      }
    });
  });
});
