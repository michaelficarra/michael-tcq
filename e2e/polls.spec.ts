import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  activePoll,
  addAgendaItem,
  advanceAgenda,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  goToHelpTab,
  openSecondContext,
  addQueueEntry,
  chairDock,
  chooseChairAction,
  chooseFromQueueMenu,
  closedPoll,
  meetingIdOf,
  createStartedMeeting,
  drawn,
  expectDismissed,
  importAgenda,
  importedItems,
  startDefaultPoll,
  interceptSocket,
  swipe,
  joinCrowd,
} from './helpers.js';

import { installClipboardMock, getClipboard, stopClock } from './mocks.js';

/** The running poll's bar, above the entry buttons on every tab. */
function pollBar(page: Page): Locator {
  return page.getByRole('region', { name: 'Poll', exact: true });
}

/** The Vote on the bar, which brings a hidden poll back. */
function barVote(page: Page): Locator {
  return pollBar(page).getByRole('button', { name: 'Vote' });
}

/** The bar in one row of the running poll. */
function barOf(row: Locator): Locator {
  return row.locator('[data-poll-bar]');
}

/** Where the top of `locator` is on the screen, in pixels from the top of the window. */
async function topOf(locator: Locator): Promise<number> {
  return (await locator.boundingBox())!.y;
}

/** Where the bottom of `locator` is on the screen, in pixels from the top of the window. */
async function bottomOf(locator: Locator): Promise<number> {
  const box = (await locator.boundingBox())!;
  return box.y + box.height;
}

/** Wait for `upper` to sit directly on top of `lower`, as the rows of the page's footer do once they are laid out. */
async function expectStacked(upper: Locator, lower: Locator): Promise<void> {
  await expect.poll(async () => (await topOf(lower)) - (await bottomOf(upper))).toBeCloseTo(0, 0);
}

test.describe('Poll Configuration', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('"Create poll" button appears for chairs when there is a current agenda item and no active poll', async ({
    page,
  }) => {
    await expect(page.getByRole('button', { name: 'Create poll' })).toBeVisible();
  });

  test('clicking "Create poll" opens a setup form modal', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog).toBeVisible();

    // Optional topic input
    await expect(dialog.getByLabel('Poll topic')).toBeVisible();

    // "Allow selecting multiple options" checkbox, checked by default
    const multiSelectCheckbox = dialog.getByLabel('Allow selecting multiple options');
    await expect(multiSelectCheckbox).toBeVisible();
    await expect(multiSelectCheckbox).toBeChecked();

    // Create poll, after Cancel, with no ✕ in the header besides
    await expect(dialog.getByRole('button', { name: 'Create poll' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close' })).toHaveCount(0);
  });

  test('the setup form opens on its title, so a stray Enter doesn’t start the poll', async ({ page }) => {
    // The page's first Create poll also loads the form, after the dialog has
    // opened.
    await page.getByRole('button', { name: 'Create poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog.getByRole('heading', { name: 'Create poll' })).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(activePoll(page)).not.toBeVisible();

    // The first Tab reaches the topic.
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('textbox', { name: 'Poll topic' })).toBeFocused();
  });

  test('Cancel dismisses the setup form without starting a poll', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create poll' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await expect(dialog).not.toBeVisible();
    // No poll has started.
    await expect(activePoll(page)).not.toBeVisible();
  });

  test('a poll that starts while a chair sets up another waits behind the form', async ({ browser, page }) => {
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      await goToQueueTab(second.page);
      await chooseChairAction(page, 'Create poll');
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      const topic = setup.getByRole('textbox', { name: 'Poll topic' });
      await topic.fill('The second ');

      // Another chair starts one, while this chair is still typing.
      await startDefaultPoll(second.page);
      await expect(setup.getByRole('button', { name: 'Create poll' })).toBeDisabled();
      await expect(setup.getByText('Close the running poll first.')).toBeVisible();
      await expect(topic).toBeFocused();
      await page.keyboard.type('poll');

      await activePoll(second.page).getByRole('button', { name: 'Close poll' }).click();
      await expect(topic).toHaveValue('The second poll');
      await setup.getByRole('button', { name: 'Create poll' }).click();
      await expect(activePoll(page).getByRole('heading', { name: 'The second poll' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Reactions', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);

    // Start a poll with defaults
    await startDefaultPoll(page);
  });

  test('the running poll shows reaction buttons with emoji, label, and count', async ({ page }) => {
    const poll = activePoll(page);
    const reactionsGroup = poll.getByRole('group', {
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
    const poll = activePoll(page);

    // Click "Strongly support" — count should go from 0 to 1, in its name and
    // in the number shown at the end of the button.
    const button = poll.getByRole('button', { name: /^Strongly support:/ });
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(button).toHaveAccessibleName('Strongly support: 0');
    await expect(button).toHaveText(/0$/);

    await button.click();

    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(button).toHaveAccessibleName('Strongly support: 1');
    await expect(button).toHaveText(/1$/);

    // Click again — count should go back to 0
    await button.click();

    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(button).toHaveAccessibleName('Strongly support: 0');
    await expect(button).toHaveText(/0$/);
  });

  test('user can select multiple reactions when multi-select is enabled', async ({ page }) => {
    const poll = activePoll(page);

    const supportBtn = poll.getByRole('button', { name: /^Support:/ });
    const undecidedBtn = poll.getByRole('button', { name: /^Undecided:/ });

    await supportBtn.click();
    await undecidedBtn.click();

    // Both should be selected
    await expect(supportBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(undecidedBtn).toHaveAttribute('aria-pressed', 'true');

    // The poll says so, in full, and so does the log once it has closed.
    const choices = poll.getByText('choose any that apply');
    await expect(choices).toBeVisible();
    expect(await choices.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBe(0);
    await poll.getByRole('button', { name: 'Close poll' }).click();
    await goToLogTab(page);
    await expect(
      page.getByRole('tabpanel', { name: 'Log' }).getByText('1 voted · choose any that apply'),
    ).toBeVisible();
  });

  test('choosing the option with the longest label leaves every bar where it was', async ({ page }) => {
    const poll = activePoll(page);
    const longest = poll.getByRole('button', { name: /^Strongly support:/ });
    const barStart = async () => (await barOf(longest).boundingBox())!.x;
    // Measured once the poll has finished sliding in, which moves it.
    await poll.evaluate((d) => Promise.all(d.getAnimations().map((animation) => animation.finished)));
    const before = await barStart();

    await longest.click();
    await expect(longest).toHaveAttribute('aria-pressed', 'true');
    expect(await barStart()).toBeCloseTo(before, 0);
  });

  test('a focused option is ringed, and only a chosen one is filled', async ({ page }) => {
    const poll = activePoll(page);
    const support = poll.getByRole('button', { name: /^Support:/ });
    const background = (row: Locator) => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const unchosen = await background(poll.getByRole('button', { name: /^Oppose:/ }));

    // Reach Support from the keyboard, which is what shows a focus ring.
    await poll.getByRole('button', { name: /^Strongly support:/ }).focus();
    await page.keyboard.press('Tab');
    await expect(support).toBeFocused();
    await expect(support).not.toHaveCSS('outline-style', 'none');
    expect(await background(support)).toBe(unchosen);

    // The poll takes no votes just after it opens.
    await expect(support).toBeEnabled();
    await page.keyboard.press('Space');
    await expect(support).toHaveAttribute('aria-pressed', 'true');
    // Polled, since the fill fades in.
    await expect.poll(() => background(support)).not.toBe(unchosen);
  });

  test('each bar sits beside its label, in line with the others, scaled to the most popular option', async ({
    browser,
    page,
  }) => {
    const poll = activePoll(page);
    const support = poll.getByRole('button', { name: /^Support:/ });
    const undecided = poll.getByRole('button', { name: /^Undecided:/ });
    await support.click();
    await undecided.click();

    // Bob supports too, so Support leads Undecided 2 to 1.
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await activePoll(second.page)
        .getByRole('button', { name: /^Support:/ })
        .click();
      await expect(support).toHaveAccessibleName('Support: 2');
    } finally {
      await second.context.close();
    }
    await expect(poll.getByText('2 voted')).toBeVisible();

    /** How much of a row's bar is filled, from 0 to 1. Polled, since the fill eases to its length. */
    const filled = (row: Locator) =>
      expect.poll(() =>
        barOf(row).evaluate(
          (bar) => bar.firstElementChild!.getBoundingClientRect().width / bar.getBoundingClientRect().width,
        ),
      );
    await filled(support).toBeCloseTo(1, 1);
    await filled(undecided).toBeCloseTo(0.5, 1);
    await filled(poll.getByRole('button', { name: /^Oppose:/ })).toBeCloseTo(0, 1);

    // Every bar starts at the same point, after the longest label, and none
    // is squeezed to nothing.
    const rows = poll.getByRole('group', { name: 'Poll reactions' }).getByRole('button');
    await expect(rows).toHaveCount(7);
    const bars: { x: number; width: number }[] = [];
    for (const row of await rows.all()) {
      const bar = (await barOf(row).boundingBox())!;
      const name = (await row.getAttribute('aria-label'))!.replace(/: \d+$/, '');
      const label = (await row.getByText(name, { exact: true }).boundingBox())!;
      expect(label.x + label.width).toBeLessThanOrEqual(bar.x);
      expect(bar.width).toBeGreaterThan(50);
      bars.push(bar);
    }
    for (const bar of bars) expect(bar.x).toBeCloseTo(bars[0].x, 0);
  });
});

test.describe('Termination', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);

    // Start a poll
    await startDefaultPoll(page);
  });

  test('"Close poll" closes the poll, leaving everyone its final counts for a while', async ({ browser, page }) => {
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await activePoll(second.page)
        .getByRole('button', { name: /^Support:/ })
        .click();
      const poll = activePoll(page);
      await poll.getByRole('button', { name: 'Support: 1', exact: true }).waitFor();
      // Before the countdown begins, so that it is one that the test controls.
      for (const viewer of [page, second.page]) await stopClock(viewer);
      await poll.getByRole('button', { name: 'Close poll' }).click();
      await expect(poll).not.toBeVisible();
      // Another poll can be started straight away.
      await expect(page.getByRole('button', { name: 'Create poll' })).toBeVisible();

      for (const viewer of [page, second.page]) {
        const result = closedPoll(viewer);
        await expect(result.getByText(/^open for .* · 1 voted$/)).toBeVisible();
        await expect(result.getByRole('listitem').filter({ hasText: '1 vote' })).toHaveText(/Support/);
      }
      await expect(closedPoll(page).getByRole('button', { name: 'Copy results' })).toBeVisible();
      // Each pointer is still where it last clicked, which doesn't hold it open.
      for (const viewer of [page, second.page]) {
        await viewer.clock.runFor(8_000);
        await expect(closedPoll(viewer)).not.toBeVisible();
      }
    } finally {
      await second.context.close();
    }
  });

  test('advancing the agenda closes the poll, keeping it with its own item, and leaves its counts up', async ({
    page,
  }) => {
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item 2');
    await activePoll(page)
      .getByRole('button', { name: /^Support:/ })
      .click();
    await page.getByRole('button', { name: 'Next agenda item' }).click();
    const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
    await expect(dialog.getByText('This closes the running poll. The Log keeps its results.')).toBeVisible();
    await expect(dialog.getByText('👍 1')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(activePoll(page)).toBeVisible();

    await advanceAgenda(page);
    await expect(activePoll(page)).not.toBeVisible();
    const log = closedPoll(page).getByRole('link', { name: 'Log' });
    await log.click();
    await expect(closedPoll(page)).not.toBeVisible();
    const section = (item: string) => page.getByRole('region', { name: item });
    await expect(section('Item 1').getByText('1 voted')).toBeVisible();
    await expect(section('Item 2')).toBeVisible();
    await expect(section('Item 2').getByText('1 voted')).toHaveCount(0);
  });
});

test.describe('A poll as it opens', () => {
  test('a click meant for what it covers isn’t a vote, and says why', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      // So that the click comes just after the poll opens, however slow the machine.
      await stopClock(second.page);
      await startDefaultPoll(page);

      const oppose = activePoll(second.page).getByRole('button', { name: /^Oppose:/ });
      await expect(oppose).toBeVisible();
      const { x, y, width, height } = (await oppose.boundingBox())!;
      // By position, as the poll may open just as somebody clicks there.
      await second.page.mouse.click(x + width / 2, y + height / 2);
      await expect(second.page.getByText('The poll just opened. You can vote in a moment.')).toBeVisible();
      await expect(oppose).toHaveAttribute('aria-pressed', 'false');

      await second.page.clock.runFor(2000);
      await oppose.click();
      await expect(oppose).toHaveAttribute('aria-pressed', 'true');
      // The earlier click isn't counted late, which would take this vote back.
      await expect(activePoll(page).getByRole('button', { name: 'Oppose: 1', exact: true })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

// ---------------------------------------------------------------------------
// The running poll's layout
// ---------------------------------------------------------------------------

/** How many options {@link startLongPoll} gives its poll: more than fit on any screen tested here. */
const LONG_POLL_OPTIONS = 20;

/** Start a poll with {@link LONG_POLL_OPTIONS} options, the last labelled "Last", and wait for it to open. */
async function startLongPoll(page: Page, topic: string) {
  await chooseChairAction(page, 'Create poll');
  const setup = page.getByRole('dialog', { name: 'Create poll' });
  await setup.getByLabel('Poll topic').fill(topic);
  const labels = setup.getByLabel('Option label');
  await expect(labels.first()).toBeVisible();
  for (let i = await labels.count(); i < LONG_POLL_OPTIONS; i++) {
    await setup.getByRole('button', { name: /Add option/i }).click();
    await labels.nth(i).fill(i === LONG_POLL_OPTIONS - 1 ? 'Last' : `Extra ${i}`);
  }
  await setup.getByRole('button', { name: 'Create poll' }).click();
  await expect(activePoll(page)).toBeVisible();
}

/**
 * Which scrollbar the running poll shows at rest: `native`, one that takes up
 * space beside the content, and so always shows; `drawn`, the app's own, in
 * place of a native one that shows only during scrolling; or `none`. Which of
 * the first 2 it is depends on the browser and the platform.
 */
async function pollScrollbar(page: Page): Promise<'native' | 'drawn' | 'none'> {
  return page.getByRole('group', { name: 'Poll reactions' }).evaluate((options) => {
    let scroller = options.parentElement!;
    while (getComputedStyle(scroller).overflowY !== 'auto') scroller = scroller.parentElement!;
    if (scroller.offsetWidth - scroller.clientWidth > 2) return 'native';
    const drawn = scroller.parentElement!.querySelector('[data-drawn-scrollbar]');
    return drawn?.checkVisibility() ? 'drawn' : 'none';
  });
}

test.describe('The running poll’s layout', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('the chair’s buttons are below the options, away from Hide, and a poll that fits shows no scrollbar', async ({
    page,
  }) => {
    await startDefaultPoll(page);
    const poll = activePoll(page);
    const options = poll.getByRole('group', { name: 'Poll reactions' });
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    const bottom = async (locator: Locator) => {
      const box = (await locator.boundingBox())!;
      return box.y + box.height;
    };

    expect(await bottom(poll.getByRole('button', { name: 'Hide' }))).toBeLessThan(await top(options));
    for (const name of ['Copy results', 'Close poll']) {
      expect(await top(poll.getByRole('button', { name }))).toBeGreaterThan(await bottom(options));
    }
    // The outlined button and the filled one line up. They are measured
    // together, as the poll may still be sliding into place.
    const [copy, stop] = await poll.evaluate((el) =>
      ['Copy results', 'Close poll'].map((label) => {
        const button = [...el.querySelectorAll('button')].find(({ textContent }) => textContent === label)!;
        const { top, bottom } = button.getBoundingClientRect();
        return { top, bottom };
      }),
    );
    expect(copy.top).toBeCloseTo(stop.top, 1);
    expect(copy.bottom).toBeCloseTo(stop.bottom, 1);
    expect(await pollScrollbar(page)).toBe('none');
  });

  test('a poll as tall as it can be leaves the speaker in view above every other tab', async ({ page }) => {
    await startLongPoll(page, 'Which weeks?');
    for (const goToTab of [goToAgendaTab, goToLogTab, goToHelpTab]) {
      await goToTab(page);
      const strip = page.locator('[data-speaker-strip]');
      await expect
        .poll(async () => (await topOf(activePoll(page))) - (await bottomOf(strip)))
        .toBeGreaterThanOrEqual(0);
    }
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
        const poll = activePoll(page);
        const lastOption = poll.getByRole('button', { name: /^Last:/ });
        const fixed = [
          poll.getByRole('heading', { name: 'Which weeks?' }),
          poll.getByRole('button', { name: 'Hide' }),
          poll.getByText('0 voted'),
          poll.getByRole('button', { name: 'Copy results' }),
          poll.getByRole('button', { name: 'Close poll' }),
        ];

        await expect(lastOption).not.toBeInViewport();
        await expect.poll(() => pollScrollbar(page)).not.toBe('none');

        await poll.getByRole('button', { name: /^Support:/ }).hover();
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
        const poll = activePoll(page);
        await expect(poll.getByRole('button', { name: /^Strongly support:/ })).toBeInViewport({ ratio: 1 });
        for (const name of ['Hide', 'Close poll']) {
          await expect(poll.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
        }

        // Scrolling over the question moves it alone.
        const heading = poll.getByRole('heading', { name: question });
        const headingBottom = async () => {
          const box = (await heading.boundingBox())!;
          return box.y + box.height;
        };
        const optionsTop = (await poll.getByRole('group', { name: 'Poll reactions' }).boundingBox())!.y;
        const hide = (await poll.getByRole('button', { name: 'Hide' }).boundingBox())!;
        await page.mouse.move(hide.x - 100, hide.y + hide.height / 2);
        await page.mouse.wheel(0, 5000);
        await expect.poll(headingBottom).toBeLessThanOrEqual(optionsTop);
      });
    });
  }
});

// ---------------------------------------------------------------------------
// Coming back to a meeting while a poll is running
// ---------------------------------------------------------------------------

test.describe('Reloading during a poll', () => {
  test('brings back the running poll with your vote in it, which you can still change', async ({ page }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
    const poll = activePoll(page);
    const support = poll.getByRole('button', { name: /^Support:/ });
    await support.click();
    await expect(support).toHaveAccessibleName('Support: 1');

    await page.reload();
    await expect(support).toHaveAccessibleName('Support: 1');
    await expect(support).toHaveAttribute('aria-pressed', 'true');
    await expect(poll.getByText('1 voted')).toBeVisible();

    await support.click();
    await expect(support).toHaveAccessibleName('Support: 0');
    await expect(support).toHaveAttribute('aria-pressed', 'false');

    // The meeting is where it was behind the poll.
    await poll.getByRole('button', { name: 'Close poll' }).click();
    await expect(page.getByRole('region', { name: 'Agenda item' })).toContainText('Item 1');
  });
});

// ---------------------------------------------------------------------------
// Carrying on with the meeting around an open poll
// ---------------------------------------------------------------------------

test.describe('Carrying on while a poll is open', () => {
  const queued = (page: Page) => page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
  const editor = (page: Page) => page.getByLabel('Topic description');

  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('a participant writes a queue entry, votes, and looks around the meeting', async ({ browser, page }) => {
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    const bob = second.page;
    try {
      await goToQueueTab(bob);
      await bob
        .getByRole('region', { name: 'Queue entry types' })
        .getByRole('button', { name: 'New Topic', exact: true })
        .click();
      await expect(editor(bob)).toBeFocused();
      await bob.keyboard.type('Memory ');

      // The poll starts partway through the entry.
      await startDefaultPoll(page);
      await expect(activePoll(bob)).toBeVisible();
      await bob.keyboard.type('overhead');
      const support = activePoll(bob).getByRole('button', { name: /^Support:/ });
      await support.click();
      await expect(support).toHaveAttribute('aria-pressed', 'true');
      await bob.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(queued(bob)).toContainText(['Memory overhead']);

      // Neither a click on the page nor Esc, which are the page's own to
      // use, puts the poll away, and nor does another tab.
      await bob.getByRole('heading', { name: 'Speaker queue' }).click();
      await bob.keyboard.press('Escape');
      await goToAgendaTab(bob);
      await goToLogTab(bob);
      await expect(activePoll(bob)).toBeVisible();
      await expect(activePoll(bob).getByText('1 voted')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a chair calls speakers, by button and by shortcut, with the toasts clear of the poll', async ({ page }) => {
    await addQueueEntry(page, 'New Topic', 'Memory overhead');
    await addQueueEntry(page, 'New Topic', 'Error handling');
    await startDefaultPoll(page);

    const speaking = page.getByRole('region', { name: 'Speaking' });
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await expect(nextSpeaker).toBeEnabled();
    await nextSpeaker.click();
    await expect(speaking).toContainText('Memory overhead');

    const toast = page.getByRole('status').filter({ hasText: /^The queue advanced to/ });
    await expect(toast).toBeVisible();
    // Polled, as the toast slides in.
    await expect.poll(async () => (await bottomOf(toast)) - (await topOf(activePoll(page)))).toBeLessThanOrEqual(0);

    // It's disabled for a moment after each use.
    await expect(nextSpeaker).toBeEnabled({ timeout: 5_000 });
    await page.keyboard.press('s');
    await expect(speaking).toContainText('Error handling');
    await expect(activePoll(page)).toBeVisible();
  });

  test('the end of a long queue, and the editor of an entry added to it, scroll clear of the poll', async ({
    page,
  }) => {
    await chooseFromQueueMenu(page, 'Restore queue…');
    await page
      .getByLabel(/Queue entries/)
      .fill(Array.from({ length: 15 }, (_, i) => `New Topic: Long queue ${i + 1}`).join('\n'));
    await page.getByRole('button', { name: 'Restore queue' }).click();
    await expect(queued(page)).toHaveCount(15);
    await startDefaultPoll(page);

    // As scrolling by hand to the end would.
    const pollTop = () => topOf(activePoll(page));
    await queued(page)
      .last()
      .hover({ position: { x: 100, y: 10 } });
    await page.mouse.wheel(0, 10_000);
    await expect.poll(async () => (await bottomOf(queued(page).last())) - (await pollTop())).toBeLessThanOrEqual(0);
    await queued(page)
      .last()
      .getByRole('button', { name: /actions/i })
      .click();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.keyboard.press('n');
    await expect(editor(page)).toBeFocused();
    await expect(queued(page)).toHaveCount(16);
    await expect.poll(async () => (await bottomOf(editor(page))) - (await pollTop())).toBeLessThanOrEqual(0);

    // The page stays put as the poll goes, with the space that it needed still
    // below the editor, until that has been scrolled out of sight.
    const before = await topOf(editor(page));
    await activePoll(page).getByRole('button', { name: 'Close poll' }).click();
    await closedPoll(page).getByRole('button', { name: 'Close' }).click();
    await expect(closedPoll(page)).toHaveCount(0);
    await drawn(page);
    expect(await topOf(editor(page))).toBeCloseTo(before, 0);
    await page.mouse.wheel(0, -10_000);
    await expect(queued(page).first()).toBeInViewport();
    await page.mouse.wheel(0, 10_000);
    await expect.poll(() => topOf(editor(page))).toBeGreaterThan(before + 100);
  });
});

test.describe('Scrolling with a poll open', () => {
  // So short that the card is nearly as tall as the tab.
  test.use({ viewport: { width: 1280, height: 720 } });

  test('the ends of the Log and the guide scroll clear of the poll', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Memory overhead');
    await chairDock(page).getByRole('button', { name: 'Next speaker' }).click();
    await startDefaultPoll(page);

    for (const [goToTab, name] of [
      [goToLogTab, 'Log'],
      [goToHelpTab, 'Help'],
    ] as const) {
      await goToTab(page);
      const panel = page.getByRole('tabpanel', { name });
      const scroller = page.getByRole('main');
      await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
      expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      // Of the paragraphs, as the list of contents stays put beside them. In 1
      // `evaluate` on the panel, not `evaluateAll` on them, after which the next
      // query can crash the page in Playwright's Firefox.
      const end = await panel.evaluate((el) =>
        Math.max(...Array.from(el.querySelectorAll('p'), (p) => p.getBoundingClientRect().bottom)),
      );
      expect(end).toBeLessThanOrEqual(await topOf(activePoll(page)));
    }
  });

  test('Page Down moves by nearly the whole tab, though what is scrolled to stops above the poll', async ({ page }) => {
    await createStartedMeeting(page);
    await importAgenda(page, importedItems(60));
    await startDefaultPoll(page);
    await goToAgendaTab(page);
    const scroller = page.getByRole('main');
    await scroller.evaluate((el) => (el.scrollTop = 0));

    const scrolled = () => scroller.evaluate((el) => el.scrollTop / el.clientHeight);
    await scroller.click({ position: { x: 400, y: 200 } });
    await page.keyboard.press('PageDown');
    // How much of the last page a browser keeps in view varies. WebKit on Linux
    // keeps a fifth.
    await expect.poll(scrolled).toBeGreaterThan(0.7);

    const pollTop = await topOf(activePoll(page));
    const actions = page.getByRole('button', { name: 'Actions for Item 50', exact: true });
    await actions.focus();
    await expect.poll(async () => (await bottomOf(actions)) - pollTop).toBeLessThanOrEqual(0);

    // Typing keeps the text cursor above the poll, which here, once it is on the
    // last line in view of the field, brings the whole field above it.
    await page.getByRole('button', { name: 'Add an agenda epilogue' }).click();
    const epilogue = page.getByRole('textbox', { name: /agenda epilogue/i });
    for (let line = 0; line < 8; line++) await epilogue.press('Enter');
    await expect.poll(async () => (await bottomOf(epilogue)) - pollTop).toBeLessThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------
// Hiding the poll, and the poll on phones
// ---------------------------------------------------------------------------

test.describe('Hiding the poll', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
  });

  test('Hide puts the poll away into its bar above the entry buttons, whose Vote brings it back', async ({ page }) => {
    const poll = activePoll(page);
    await poll.getByRole('button', { name: /^Support:/ }).click();
    await expect(poll.getByText('1 voted')).toBeVisible();
    await poll.getByRole('button', { name: 'Hide' }).click();
    await expect(poll).not.toBeVisible();

    await expect(pollBar(page)).toContainText(/\d+:\d\d · 1 voted/);
    const bar = (await pollBar(page).boundingBox())!;
    const entryButtons = (await page.getByRole('region', { name: 'Queue entry types' }).boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(entryButtons.y);
    await barVote(page).click();
    await expect(poll).toBeVisible();
    await expect(poll.getByRole('button', { name: /^Support:/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('the bar is below every tab, and names the question the poll asks', async ({ page }) => {
    const poll = activePoll(page);
    await poll.getByRole('button', { name: 'Close poll' }).click();
    await chooseChairAction(page, 'Create poll');
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByLabel('Poll topic').fill('Advance to **Stage 4**?');
    await setup.getByRole('button', { name: 'Create poll' }).click();
    await poll.getByRole('button', { name: 'Hide' }).click();
    await expect(pollBar(page).getByText('Advance to Stage 4?')).toBeVisible();

    await goToLogTab(page);
    // Anywhere on the bar will do. Nothing covers the question, which has a
    // tooltip for when it is cut short.
    const question = pollBar(page).getByTitle('Advance to Stage 4?');
    await question.hover();
    await question.click();
    await expect(poll).toBeVisible();
    await expect(page).toHaveURL(/#log$/);
  });

  test('a poll brought back from the keyboard hands focus back to Vote when hidden again', async ({ page }) => {
    const poll = activePoll(page);
    await poll.getByRole('button', { name: 'Hide' }).click();

    await barVote(page).press('Enter');
    await expect(poll).toBeVisible();
    // The poll opens on its title, and Hide is the next stop.
    await page.keyboard.press('Tab');
    await expect(poll.getByRole('button', { name: 'Hide' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(poll).not.toBeVisible();
    await expect(barVote(page)).toBeFocused();
  });

  test('a poll opens for everyone on whichever tab they have open', async ({ browser, page }) => {
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      const secondPoll = activePoll(second.page);
      await expect(secondPoll).toBeVisible();
      await activePoll(page).getByRole('button', { name: 'Close poll' }).click();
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
      const secondPoll = activePoll(second.page);
      await expect(secondPoll).toBeVisible();

      await activePoll(page).getByRole('button', { name: 'Hide' }).click();
      await expect(barVote(page)).toBeVisible();
      await expect(secondPoll).toBeVisible();

      // Another chair stops the poll and starts the next.
      await secondPoll.getByRole('button', { name: 'Close poll' }).click();
      await expect(barVote(page)).not.toBeVisible();
      await startDefaultPoll(second.page);
      await expect(activePoll(page)).toBeVisible();
    } finally {
      await second.context.close();
    }
  });
});

test.describe('Polls on phones', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
  });

  test('the poll rises as a sheet from the bottom edge, leaving the speaker in view above it', async ({ page }) => {
    const poll = activePoll(page);
    // Polled, since the sheet slides up into place as it opens.
    await expect
      .poll(async () => {
        const box = (await poll.boundingBox())!;
        return [box.x, box.width, box.y + box.height];
      })
      .toEqual([0, 390, 844]);

    const sheetTop = (await poll.boundingBox())!.y;
    const speaking = (await page.getByRole('region', { name: 'Speaking' }).boundingBox())!;
    expect(speaking.y + speaking.height).toBeLessThanOrEqual(sheetTop);
  });

  test('the sheet opens on its title, so a stray key neither votes nor hides it', async ({ page }) => {
    const poll = activePoll(page);
    await expect(poll.getByRole('heading', { name: 'Poll' })).toBeFocused();

    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');

    // The server handles a client's events in order, so any vote the keys
    // cast would be counted by the time this one is.
    const support = poll.getByRole('button', { name: /^Support:/ });
    await support.click();
    await expect(support).toHaveAccessibleName('Support: 1');
    await expect(poll.getByRole('button', { pressed: true })).toHaveCount(1);
  });

  test('a poll that starts as a chair fills in the form opens over it, and gives it back once hidden', async ({
    browser,
    page,
  }) => {
    await activePoll(page).getByRole('button', { name: 'Close poll' }).click();
    await expect(activePoll(page)).toBeHidden();
    const second = await openSecondContext(browser, meetingIdOf(page));
    try {
      await goToQueueTab(second.page);
      await chooseChairAction(page, 'Create poll');
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      const topic = setup.getByRole('textbox', { name: 'Poll topic' });
      await topic.fill('The second poll');

      await startDefaultPoll(second.page);
      await activePoll(page)
        .getByRole('button', { name: /^Support:/ })
        .click();
      await expect(activePoll(page).getByText('1 voted')).toBeVisible();
      await activePoll(page).getByRole('button', { name: 'Hide' }).click();
      await expect(activePoll(page)).toBeHidden();
      await expect(setup.getByRole('button', { name: 'Create poll' })).toBeDisabled();
      await expect(topic).toHaveValue('The second poll');
    } finally {
      await second.context.close();
    }
  });

  test('Esc and a tap outside hide the sheet, as they close other dialogs', async ({ page }) => {
    const poll = activePoll(page);
    await page.keyboard.press('Escape');
    await expectDismissed(page, 'Active poll');
    await barVote(page).click();
    await expect(poll).toBeVisible();
    await page.mouse.click(195, 80);
    await expect(poll).not.toBeVisible();
  });

  test('Hide lowers the sheet to a bar above the entry buttons, and Vote on the bar raises it', async ({ page }) => {
    const poll = activePoll(page);
    await poll.getByRole('button', { name: 'Hide' }).click();
    await expect(poll).not.toBeVisible();

    await expect(pollBar(page)).toContainText(/\d+:\d\d · 0 voted/);
    // Stacked at the foot of the page: the bar, the entry buttons, then the
    // chair dock.
    const entries = page.getByRole('region', { name: 'Queue entry types' });
    await expectStacked(pollBar(page), entries);
    await expectStacked(entries, chairDock(page));

    await pollBar(page).getByRole('button', { name: 'Vote' }).click();
    await expect(poll).toBeVisible();
  });

  test('the bar stays at the foot of every tab, and brings the poll back over the tab that is open', async ({
    page,
  }) => {
    const poll = activePoll(page);
    await poll.getByRole('button', { name: 'Hide' }).click();
    await expect(poll).not.toBeVisible();

    await goToAgendaTab(page);
    await expectStacked(pollBar(page), page.getByRole('region', { name: 'Queue entry types' }));
    await pollBar(page).getByRole('button', { name: 'Vote' }).click();
    await expect(poll).toBeVisible();
    await expect(page).toHaveURL(/#agenda$/);
  });

  test('a swipe down on the top of the sheet lowers it, and a swipe up on the bar raises it', async ({ page }) => {
    const poll = activePoll(page);
    const heading = poll.getByRole('heading', { name: 'Poll' });
    const sheetBottom = async () => {
      const box = (await poll.boundingBox())!;
      return box.y + box.height;
    };
    await expect.poll(sheetBottom).toBe(844);

    // A short swipe springs back.
    await swipe(page, heading, 30);
    await expect(poll).toBeVisible();
    await expect.poll(sheetBottom).toBe(844);

    await swipe(page, heading, 150);
    await expect(poll).not.toBeVisible();

    await swipe(page, pollBar(page), -150);
    await expect(poll).toBeVisible();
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
    await createStartedMeeting(page);
  });

  test('the poll offers the default options, as the chair has changed them', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    const labels = setup.getByLabel('Option label');
    await expect(labels).toHaveCount(7);

    // Remove the first 4, rename one of the rest, and add one.
    for (let remaining = 6; remaining >= 3; remaining--) {
      await setup.getByRole('button', { name: 'Remove option' }).first().click();
      await expect(labels).toHaveCount(remaining);
    }
    await expect(labels.nth(0)).toHaveValue('Strongly oppose');
    await labels.nth(0).fill('Never');
    await setup.getByRole('button', { name: '+ Add option' }).click();
    await labels.nth(3).fill('Ask me later');
    const emoji = await setup.getByRole('button', { name: 'Choose emoji' }).allTextContents();
    expect(new Set(emoji).size).toBe(4);

    await setup.getByRole('button', { name: 'Create poll' }).click();
    const options = page.getByRole('group', { name: 'Poll reactions' }).getByRole('button');
    await expect(options).toHaveCount(4);
    for (const [i, label] of ['Never', 'Undecided', 'Confused', 'Ask me later'].entries()) {
      await expect(options.nth(i)).toHaveAccessibleName(`${label}: 0`);
      await expect(options.nth(i)).toContainText(emoji[i]);
    }
  });

  test('single-select mode replaces previous selection on a new click', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });

    // Uncheck "Allow selecting multiple options" → single-select mode.
    const multi = setup.getByLabel('Allow selecting multiple options');
    await expect(multi).toBeChecked();
    await multi.uncheck();

    await setup.getByRole('button', { name: 'Create poll' }).click();
    const active = activePoll(page);
    await expect(active).toBeVisible();

    const support = active.getByRole('button', { name: /^Support:/ });
    const oppose = active.getByRole('button', { name: /^Oppose:/ });

    await support.click();
    await expect(support).toHaveAttribute('aria-pressed', 'true');

    // Selecting Oppose should auto-deselect Support in single-select mode.
    await oppose.click();
    await expect(oppose).toHaveAttribute('aria-pressed', 'true');
    await expect(support).toHaveAttribute('aria-pressed', 'false');

    // The poll says so, and so does the log once it has closed.
    await expect(active.getByText('choose 1', { exact: true })).toBeVisible();
    await active.getByRole('button', { name: 'Close poll' }).click();
    await goToLogTab(page);
    await expect(page.getByRole('tabpanel', { name: 'Log' }).getByText('1 voted · choose 1')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Emoji picker — placement, dismissal, theme, and choosing an emoji
// ---------------------------------------------------------------------------

test.describe('Emoji picker', () => {
  test.beforeEach(async ({ page }) => {
    await createStartedMeeting(page);
  });

  test('opening the picker focuses its search field', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByRole('button', { name: 'Choose emoji' }).first().click();

    await expect(setup.locator('emoji-picker').getByRole('combobox', { name: 'Search' })).toBeFocused();
  });

  test('the picker opens beside its emoji button without scrolling the form', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();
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
    await page.getByRole('button', { name: 'Create poll' }).click();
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
    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByRole('button', { name: 'Choose emoji' }).first().click();
    await expect(setup.locator('emoji-picker')).toBeVisible();

    await setup.getByRole('heading', { name: 'Create poll' }).click();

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

      await page.getByRole('button', { name: 'Create poll' }).click();
      const setup = page.getByRole('dialog', { name: 'Create poll' });
      await setup.getByRole('button', { name: 'Choose emoji' }).first().click();

      await expect(setup.locator('emoji-picker')).toHaveCSS('color-scheme', theme.toLowerCase());
    });
  }

  test('an emoji of the latest Emoji version can be found by name and chosen', async ({ page }) => {
    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    const emojiButton = setup.getByRole('button', { name: 'Choose emoji' }).first();
    await emojiButton.click();

    // The picker hides any emoji that the browser's fonts can't draw, and
    // test machines' fonts lag the newest Emoji versions. Declaring the
    // version as supported turns that detection off, so the picker behaves
    // as it would in a browser that renders the emoji.
    const picker = setup.locator('emoji-picker');
    await picker.evaluate((el) => el.setAttribute('emoji-version', '18'));

    await picker.getByRole('combobox', { name: 'Search' }).fill('cracking face');
    await picker.getByRole('option', { name: '🫫, cracking face' }).click();

    await expect(picker).toHaveCount(0);
    await expect(emojiButton).toHaveText('🫫');
  });
});

// ---------------------------------------------------------------------------
// Reactions — who chose an option, in its tooltip
// ---------------------------------------------------------------------------

test.describe('Reaction tooltips', () => {
  test('resting on an option lists who chose it, in a tooltip that the pointer can rest on to scroll', async ({
    page,
  }) => {
    const meetingId = await createStartedMeeting(page);
    await startDefaultPoll(page);
    const poll = activePoll(page);
    const options = poll.getByRole('group', { name: 'Poll reactions' }).getByRole('button');
    const tooltip = poll.getByRole('tooltip');

    const crowd = await joinCrowd(
      page,
      meetingId,
      Array.from({ length: 11 }, (_, i) => `voter${i + 1}`),
    );
    try {
      const optionId = crowd.state.poll!.options[0].id;
      for (const socket of crowd.sockets) socket.emit('poll:react', { optionId, reacted: true });
      await expect(options.first()).toHaveAccessibleName(/: 11$/);
      // Until then, the tooltip says why the option can't be chosen yet.
      await expect(poll.getByText('You can vote in a moment')).toBeHidden();

      await options.first().hover();
      const lines = tooltip.getByRole('listitem');
      await expect(lines).toHaveCount(11);
      await expect(lines.last()).not.toBeInViewport();

      // The pointer crosses to it, whatever it covers, and the wheel scrolls it.
      await tooltip.hover();
      await page.mouse.wheel(0, 500);
      await expect(lines.last()).toBeInViewport({ ratio: 1 });
      await expect(tooltip).toBeVisible();

      // Once the pointer has left both, it goes.
      await page.mouse.move(0, 0);
      await expect(tooltip).toBeHidden();

      // So does a click on it, which chooses nothing that it covers.
      await options.first().hover();
      await tooltip.click();
      await expect(tooltip).toBeHidden();
      await expect(poll.getByRole('button', { pressed: true })).toHaveCount(0);
    } finally {
      crowd.close();
    }
  });

  test('keyboard focus names them too, until Esc', async ({ page }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
    const poll = activePoll(page);
    const option = poll.getByRole('group', { name: 'Poll reactions' }).getByRole('button').first();

    await poll.getByRole('button', { name: 'Hide' }).focus();
    await page.keyboard.press('Tab');
    await expect(option).toBeFocused();
    await expect(poll.getByText('You can vote in a moment')).toBeHidden();
    await page.keyboard.press('Space');
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    // Away and back, as the press was made before there was anyone to name.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(poll.getByRole('tooltip').getByRole('listitem')).toHaveText(['Admin']);

    await page.keyboard.press('Escape');
    await expect(poll.getByRole('tooltip')).toBeHidden();
    await expect(poll).toBeVisible();
    await expect(option).toBeFocused();
  });
});

// ---------------------------------------------------------------------------
// Copy results — clipboard contents sorted by count descending
// ---------------------------------------------------------------------------

test.describe('Copy results', () => {
  test('Copy results writes a summary to the clipboard sorted by count descending', async ({ page }) => {
    await installClipboardMock(page);
    await createStartedMeeting(page);

    await startDefaultPoll(page);
    const active = activePoll(page);

    // Vote for the second option, so that sorting has to move it to the top.
    // With one viewer the counts can only be 0 or 1, which is enough.
    const support = active.getByRole('button', { name: /^Support:/ });
    await support.click();
    // Wait for the server round-trip to apply before copying — Copy results
    // builds its summary synchronously from the client's current
    // poll.reactions, so without this wait the clipboard can land an
    // all-zero snapshot.
    await expect(support).toHaveAttribute('aria-pressed', 'true');

    await active.getByRole('button', { name: 'Copy results' }).click();
    await expect.poll(() => getClipboard(page)).toHaveLength(1);
    const [summary] = await getClipboard(page);
    // The option voted for, then the rest in their usual order.
    expect(summary.split('\n')).toEqual([
      '👍 Support: 1',
      '❤️ Strongly support: 0',
      '😐 Indifferent: 0',
      '👎 Oppose: 0',
      '🚫 Strongly oppose: 0',
      '🤔 Undecided: 0',
      '😕 Confused: 0',
    ]);
  });
});

// ---------------------------------------------------------------------------
// Log — the poll's results surface after Close poll
// ---------------------------------------------------------------------------

test.describe('Poll log entry', () => {
  test('stopping a poll records its results in the meeting log', async ({ page }) => {
    await createStartedMeeting(page);

    await page.getByRole('button', { name: 'Create poll' }).click();
    const setup = page.getByRole('dialog', { name: 'Create poll' });
    await setup.getByLabel('Poll topic').fill('Approve this proposal?');
    await setup.getByRole('button', { name: 'Create poll' }).click();

    const active = activePoll(page);
    await expect(active).toBeVisible();

    // Cast one reaction so the log records a non-zero voter count.
    await active.getByRole('button', { name: /^Strongly support:/ }).click();

    await active.getByRole('button', { name: 'Close poll' }).click();
    await expect(active).not.toBeVisible();

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });

    // The log includes a poll card with the topic, voter count, and
    // each option's count.
    await expect(logPanel.getByText(/Poll: Approve this proposal\?/)).toBeVisible();
    await expect(logPanel.getByText(/1 voted/)).toBeVisible();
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
  async function waitForUnlock(page: Page, arrived: Locator) {
    await expect(arrived).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).not.toHaveAttribute('data-interaction-locked', {
      timeout: 5000,
    });
  }

  /** As a participant, open the request form, set a topic, and submit. */
  async function requestPollAs(page: Page, topic: string) {
    await page.getByRole('button', { name: 'Request poll' }).click();
    const dialog = page.getByRole('dialog', { name: 'Request poll' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Poll topic').fill(topic);
    await dialog.getByRole('button', { name: 'Request poll' }).click();
    await expect(dialog).not.toBeVisible();
  }

  test('participants see "Request poll" instead of "Create poll"; chairs see the reverse', async ({
    browser,
    page,
  }) => {
    await createStartedMeeting(page);
    await expect(page.getByRole('button', { name: 'Create poll' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Request poll' })).toHaveCount(0);

    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await expect(second.page.getByRole('button', { name: 'Request poll' })).toBeVisible();
      await expect(second.page.getByRole('button', { name: 'Create poll' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a participant requests a poll, the chair approves it, and the poll opens for both', async ({
    browser,
    page,
  }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Temp check: ship it?');

      // Requester sees their own pending request with Edit and Withdraw…
      const participantList = second.page.getByRole('region', { name: 'Poll requests' });
      await expect(participantList).toBeVisible();
      await expect(participantList.getByText('Temp check: ship it?')).toBeVisible();
      await expect(participantList.getByRole('button', { name: 'Edit', exact: true })).toHaveAccessibleDescription(
        /Temp check: ship it\?/,
      );
      await expect(participantList.getByRole('button', { name: 'Withdraw' })).toBeVisible();
      // …and no poll has started yet.
      await expect(activePoll(second.page)).not.toBeVisible();

      // Chair sees the request with the requester's name. Review opens the
      // review dialog: the full proposal in the editable setup form, with
      // Approve.
      const chairList = page.getByRole('region', { name: 'Poll requests' });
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
      // Footer order: destructive on the left, then Cancel, and the primary
      // "continue" action furthest right.
      const dismissBox = (await review.getByRole('button', { name: 'Dismiss request' }).boundingBox())!;
      const cancelBox = (await review.getByRole('button', { name: 'Cancel' }).boundingBox())!;
      const approveBox = (await review.getByRole('button', { name: 'Approve and create poll' }).boundingBox())!;
      expect(dismissBox.x + dismissBox.width).toBeLessThan(cancelBox.x);
      expect(cancelBox.x + cancelBox.width).toBeLessThan(approveBox.x);
      // The chair may edit before approving.
      await review.getByLabel('Poll topic').fill('Temp check: ship it? (chair-edited)');
      await review.getByRole('button', { name: 'Approve and create poll' }).click();
      await expect(review).not.toBeVisible();

      // The poll opens for everyone with the requested topic, and the
      // request disappears from both views.
      const chairPoll = activePoll(page);
      await expect(chairPoll).toBeVisible();
      await expect(chairPoll.getByText('Temp check: ship it? (chair-edited)')).toBeVisible();
      await expect(activePoll(second.page)).toBeVisible();
      await expect(page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
      await expect(second.page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);

      // Stopping it logs the poll with the requester attribution.
      await chairPoll.getByRole('button', { name: 'Close poll' }).click();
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
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Review me');

      const chairList = page.getByRole('region', { name: 'Poll requests' });
      await waitForUnlock(page, chairList.getByText('Review me'));
      // Shown with the pointer nowhere near, as a touch screen leaves it.
      await page.mouse.move(0, 0);
      const review = chairList.getByRole('button', { name: 'Review', exact: true });
      const dismiss = chairList.getByRole('button', { name: 'Dismiss', exact: true });
      await expect(review).toHaveCSS('opacity', '1');
      // The height of every small button at a computer.
      for (const button of [review, dismiss]) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(26);
      }

      // The topic isn't a button of its own, but a click on it opens the
      // request as Review does.
      const topic = (await chairList.getByText('Review me').boundingBox())!;
      await page.mouse.click(topic.x + topic.width / 2, topic.y + topic.height / 2);
      const dialog = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expectDismissed(page, 'Review poll request');

      // Nothing covers the requester's tooltip, as hovering it here checks.
      const requester = chairList.getByTitle('@bob · github');
      await requester.hover();
      await requester.click();
      await expect(dialog).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('the chair can dismiss a request without starting a poll', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Please dismiss me');

      const chairList = page.getByRole('region', { name: 'Poll requests' });
      await expect(chairList.getByText('Please dismiss me')).toBeVisible();
      await waitForUnlock(page, chairList.getByText('Please dismiss me'));
      await chairList.getByRole('button', { name: 'Dismiss', exact: true }).click();

      await expect(page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
      await expect(second.page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
      await expect(activePoll(page)).not.toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a participant can withdraw their own request', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Never mind');
      await expect(page.getByRole('region', { name: 'Poll requests' }).getByText('Never mind')).toBeVisible();

      await second.page
        .getByRole('region', { name: 'Poll requests' })
        .getByRole('button', { name: 'Withdraw' })
        .click();

      await expect(second.page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a revision made while the chair is reviewing is offered via "Load revision", not swapped in', async ({
    browser,
    page,
  }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'First draft');

      // Chair opens the review dialog on the first draft.
      const chairList = page.getByRole('region', { name: 'Poll requests' });
      await waitForUnlock(page, chairList.getByText('First draft'));
      await chairList.getByRole('button', { name: 'Review', exact: true }).click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(review.getByLabel('Poll topic')).toHaveValue('First draft');

      // Bob revises it from his own edit dialog.
      await second.page
        .getByRole('region', { name: 'Poll requests' })
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edit = second.page.getByRole('dialog', { name: 'Edit poll request' });
      await edit.getByLabel('Poll topic').fill('Second draft');
      await edit.getByRole('button', { name: 'Update request' }).click();
      await expect(edit).not.toBeVisible();

      // Chair still sees the first draft, with a notice offering the revision.
      await expect(review).toBeVisible();
      await expect(review.getByLabel('Poll topic')).toHaveValue('First draft');
      await expect(review.getByRole('status')).toContainText(/revised/i);

      // Loading the revision swaps the contents in.
      await review.getByRole('button', { name: 'Load revision' }).click();
      await expect(review.getByLabel('Poll topic')).toHaveValue('Second draft');
      await expect(review.getByRole('button', { name: 'Approve and create poll' })).toBeEnabled({ timeout: 5000 });
      await review.getByRole('button', { name: 'Approve and create poll' }).click();
      await expect(activePoll(page).getByText('Second draft')).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('a press just as a request moves the page says so, in a bubble that keeps to what was pressed', async ({
    browser,
    page,
  }) => {
    // So short that the queue scrolls.
    await page.setViewportSize({ width: 1280, height: 560 });
    await createStartedMeeting(page);
    for (const topic of ['Memory overhead', 'Error handling', 'Naming']) await addQueueEntry(page, 'New Topic', topic);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      // The controls are only held for a moment, so this makes it last.
      await stopClock(page);
      await requestPollAs(second.page, 'Ship it?');
      await expect(page.getByRole('region', { name: 'Poll requests' })).toBeVisible();

      const bubble = page.locator('.tcq-reason-hint');
      const reason = 'Poll requests just changed. Try again in a moment.';
      const press = async (control: Locator) => {
        const { x, y, width, height } = (await control.boundingBox())!;
        await page.mouse.click(x + width / 2, y + height / 2);
      };
      const actions = page.getByRole('button', { name: 'Actions for: Memory overhead' });
      await press(actions);
      await expect(bubble).toHaveText(reason);
      await expect(page.getByRole('menu')).toHaveCount(0);

      const gap = async () => (await topOf(actions)) - (await bottomOf(bubble));
      const before = { gap: await gap(), top: await topOf(actions) };
      await page.mouse.wheel(0, 60);
      await expect.poll(() => topOf(actions)).toBeLessThan(before.top - 30);
      await expect.poll(gap).toBeCloseTo(before.gap, 0);

      // The bars along the bottom of the page are held with the tab.
      await press(chairDock(page).getByRole('button', { name: 'Next speaker' }));
      await expect(bubble).toHaveText(reason);
      await expect(page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem')).toHaveCount(3);

      await page.clock.runFor(5000);
      await actions.click();
      await expect(page.getByRole('menu', { name: 'Actions for: Memory overhead' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test("other participants never receive someone else's request", async ({ browser, page }) => {
    await createStartedMeeting(page);
    const bob = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    /** Everything the server sends Carol's page. */
    const received: Buffer[] = [];
    const carol = await openSecondContext(browser, meetingIdOf(page), {
      asUser: 'carol',
      init: (context) =>
        interceptSocket(context, (message) => {
          received.push(Buffer.from(message));
          return message;
        }).then(() => {}),
    });
    try {
      await goToQueueTab(bob.page);
      await goToQueueTab(carol.page);
      await requestPollAs(bob.page, 'Secret-ish topic text');

      // The chair sees it…
      await expect(
        page.getByRole('region', { name: 'Poll requests' }).getByText('Secret-ish topic text'),
      ).toBeVisible();
      // …but the server never sends it to Carol, whose page would hide it
      // anyway. By the time she has Bob's next entry, the request would have
      // arrived too. MessagePack sends text as plain UTF-8.
      await addQueueEntry(bob.page, 'New Topic', 'For everyone');
      await expect(carol.page.getByRole('list', { name: 'Queued speakers' })).toContainText('For everyone');
      await expect(carol.page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
      const everything = Buffer.concat(received);
      expect(everything.includes('For everyone')).toBe(true);
      expect(everything.includes('Secret-ish topic text')).toBe(false);
    } finally {
      await bob.context.close();
      await carol.context.close();
    }
  });

  test('the chair can approve exactly what is on screen without loading a revision', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'First draft');

      const chairList = page.getByRole('region', { name: 'Poll requests' });
      await waitForUnlock(page, chairList.getByText('First draft'));
      await chairList.getByRole('button', { name: 'Review', exact: true }).click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await review.getByLabel('Poll topic').fill('Chair wording');

      await second.page
        .getByRole('region', { name: 'Poll requests' })
        .getByRole('button', { name: 'Edit', exact: true })
        .click();
      const edit = second.page.getByRole('dialog', { name: 'Edit poll request' });
      await edit.getByLabel('Poll topic').fill('Second draft');
      await edit.getByRole('button', { name: 'Update request' }).click();

      await expect(review.getByRole('status')).toContainText(/revised/i);
      await expect(review.getByLabel('Poll topic')).toHaveValue('Chair wording');
      const approve = review.getByRole('button', { name: 'Approve and create poll' });
      await expect(approve).toBeEnabled({ timeout: 5000 });
      await approve.click();

      await expect(activePoll(page).getByText('Chair wording')).toBeVisible();
      await expect(page.getByRole('region', { name: 'Poll requests' })).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test('a pending request survives a chair-run poll and can be approved afterwards', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(second.page);
      await requestPollAs(second.page, 'Queued behind a running poll');
      const chairList = page.getByRole('region', { name: 'Poll requests' });
      const reviewButton = chairList.getByRole('button', { name: 'Review', exact: true });

      // Chair starts their own poll directly. With the poll hidden, the
      // request can be reviewed, but not approved until the poll stops.
      await waitForUnlock(page, chairList.getByText('Queued behind a running poll'));
      await startDefaultPoll(page);
      const active = activePoll(page);
      await active.getByRole('button', { name: 'Hide' }).click();
      await reviewButton.click();
      const pending = page.getByRole('dialog', { name: 'Review poll request' });
      await expect(pending.getByRole('button', { name: 'Approve and create poll' })).toBeDisabled();
      await expect(pending.getByText('Close the running poll first.')).toBeVisible();
      await pending.getByRole('button', { name: 'Cancel' }).click();
      await barVote(page).click();
      await active.getByRole('button', { name: 'Close poll' }).click();
      await closedPoll(page).getByRole('button', { name: 'Close' }).click();

      // Still listed; review and approve now works.
      await expect(reviewButton).toBeVisible();
      await waitForUnlock(page, reviewButton);
      await reviewButton.click();
      const review = page.getByRole('dialog', { name: 'Review poll request' });
      await review.getByRole('button', { name: 'Approve and create poll' }).click();
      await expect(activePoll(page)).toBeVisible();
      await expect(activePoll(second.page)).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test.describe('on phones', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test('a long name, or many options, stay within the card', async ({ browser, page }) => {
      await page.setViewportSize({ width: 360, height: 780 });
      await createStartedMeeting(page);
      const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'tschneidereit' });
      try {
        await goToQueueTab(second.page);
        await second.page.getByRole('button', { name: 'Request poll' }).click();
        const dialog = second.page.getByRole('dialog', { name: 'Request poll' });
        for (let option = 0; option < 16; option++) await dialog.getByRole('button', { name: '+ Add option' }).click();
        const labels = dialog.getByPlaceholder('Label');
        for (const label of await labels.all()) await label.fill('Yes');
        await dialog.getByRole('button', { name: 'Request poll' }).click();

        const card = page.getByRole('region', { name: 'Poll requests' }).getByRole('listitem');
        await expect(card).toContainText('Schneidereit');
        const overflow = () =>
          card.evaluate((el) => {
            const edge = el.getBoundingClientRect().right;
            return Math.max(...[...el.querySelectorAll('*')].map((part) => part.getBoundingClientRect().right)) - edge;
          });
        for (const width of [360, 660, 1280]) {
          await page.setViewportSize({ width, height: 780 });
          expect(await overflow()).toBeLessThanOrEqual(0);
        }
      } finally {
        await second.context.close();
      }
    });

    test('each request is a card: its topic, then its emoji and age, then its 2 buttons side by side', async ({
      browser,
      page,
    }) => {
      await createStartedMeeting(page);
      const second = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
      try {
        await second.page.setViewportSize({ width: 390, height: 844 });
        await goToQueueTab(second.page);
        const requestPoll = second.page.getByRole('button', { name: 'Request poll' });
        await expect(requestPoll).toBeVisible();
        expect((await requestPoll.boundingBox())!.height).toBeGreaterThanOrEqual(36);
        await requestPollAs(second.page, 'Consensus on Stage 4?');

        // The chair's card, then the requester's own.
        const box = async (locator: Locator) => (await locator.boundingBox())!;
        for (const [viewer, open, remove] of [
          [page, 'Review', 'Dismiss'],
          [second.page, 'Edit', 'Withdraw'],
        ] as const) {
          const card = viewer.getByRole('region', { name: 'Poll requests' }).getByRole('listitem');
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
        const ownList = second.page.getByRole('region', { name: 'Poll requests' });
        await ownList.getByRole('button', { name: 'Withdraw' }).click();
        await expect(ownList).toHaveCount(0);
      } finally {
        await second.context.close();
      }
    });
  });
});
