import { test, expect, type BrowserContext, type Page } from './fixtures.js';
import {
  contrast,
  expectAllReadable,
  expectOpaque,
  expectReadable,
  expectVisible,
  focusFromKeyboard,
} from './contrast.js';
import {
  activePoll,
  addAgendaItem,
  addQueueEntry,
  addSession,
  advanceAgenda,
  advancePastItems,
  agendaRows,
  chairDock,
  chooseMenuAction,
  createMeeting,
  dragAndDrop,
  entryAction,
  goToAgendaTab,
  goToHelpTab,
  goToLogTab,
  goToQueueTab,
  importSessions,
  leftEdge,
  openSecondContext,
  pointsOfOrder,
  queueSection,
  raisePointOfOrder,
  reasonField,
  startDefaultPoll,
  startMeeting,
  waitForHomePage,
  createStartedMeeting,
} from './helpers.js';
import { installClipboardMock, installFullscreenMock } from './mocks.js';

/**
 * What draws the edge of a queue entry that is the viewer's own, and the line
 * below every entry, wherever in the entry's markup those are: the
 * `left-edge-*` styles in index.css, and `rowLine` in rowStyles.ts.
 */
const OWN_EDGE = '[class*="left-edge-"]';
const ROW_LINE = '[class*="border-b"]';

/** Have every page that the context opens use a theme. */
const useTheme = (context: BrowserContext, theme: string) =>
  context.addInitScript((theme) => localStorage.setItem('tcq-theme-preference', theme), theme);

/** Expect the page to be in a theme, so that what was measured is what was asked for. */
async function expectTheme(page: Page, theme: string) {
  const html = page.locator('html');
  await expect(html).toHaveCSS('color-scheme', theme.endsWith('dark') ? 'dark' : 'light');
  if (theme.startsWith('high-contrast')) await expect(html).toHaveClass(/(^|\s)high-contrast(\s|$)/);
  else await expect(html).not.toHaveClass(/(^|\s)high-contrast(\s|$)/);
}

/**
 * Open the agenda of a meeting whose current session runs past its capacity,
 * with Alpha past, Bravo current, Charlie to come, and Delta over, as Alpha's
 * time is what it took, which is next to none.
 */
async function runPastCapacity(page: Page) {
  await createMeeting(page);
  await goToAgendaTab(page);
  await addSession(page, 'Block', 60);
  for (const name of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await addAgendaItem(page, name, undefined, 25);
  await startMeeting(page);
  await advanceAgenda(page);
  await goToAgendaTab(page);
}

/*
 * The WCAG 2 contrast ratios of controls whose colours are easily got wrong:
 * muted, tinted, faded, or drawn differently while hovered, focused, or
 * dragged. Text is held to AA in the light and dark themes, and to AAA in the
 * high contrast ones. Measured from what the browser renders, rather than
 * checked as class names, so that a control can be restyled freely as long as
 * it can still be seen.
 */
for (const theme of ['light', 'dark', 'high-contrast-light', 'high-contrast-dark'] as const) {
  test.describe(`Contrast in the ${theme} theme`, () => {
    test.beforeEach(({ context }) => useTheme(context, theme));
    test.afterEach(({ page }) => expectTheme(page, theme));

    test('form fields and username chips', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await page.getByRole('button', { name: 'Add item', exact: true }).click();
      await expectVisible(page.getByLabel('Agenda item name'), 'border');

      const presenters = page.getByLabel('Presenters');
      await presenters.fill('admin');
      await presenters.press('Enter');
      const remove = page.getByRole('button', { name: 'Remove admin' });
      const chip = page.locator('span').filter({ has: remove });
      await expectReadable(chip.getByText('admin', { exact: true }));
      await expectVisible(remove, 'text');

      // The suggestion under the keyboard is tinted, and all its text, the
      // name and organisation beside the handle included, stays readable.
      await presenters.fill('mich');
      const suggestions = page.getByRole('listbox');
      await expect(suggestions.getByRole('option').first()).toBeVisible();
      await presenters.press('ArrowDown');
      const texts = suggestions.getByRole('option', { selected: true }).locator(':scope > span');
      await expect(texts).not.toHaveCount(0);
      for (const text of await texts.all()) await expectReadable(text);

      await focusFromKeyboard(remove);
      await expectVisible(remove, 'focus ring');
      // The box that holds the chips and the field.
      await expectVisible(presenters.locator('..'), 'border');
    });

    test('agenda rows, including those being edited or dragged', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha');
      await addAgendaItem(page, 'Bravo', undefined, 30);
      await startMeeting(page);
      await advanceAgenda(page);
      await goToAgendaTab(page);
      const row = (name: string) => agendaRows(page).filter({ hasText: name });

      // Bravo is the current item, on a tinted row, and the viewer presents it.
      await expectReadable(row('Bravo').getByText('Bravo', { exact: true }));
      await expectReadable(row('Bravo').getByText(/^\d+:\d\d$/));
      await expectReadable(row('Bravo').getByText('of 30m'));
      await expectReadable(row('Bravo').getByText('30m remaining'));
      await expectReadable(row('Bravo').getByText('Admin', { exact: true }));
      await expectVisible(row('Bravo').getByLabel(/^Drag to reorder/), 'text');
      await expectVisible(row('Bravo'), 'left edge');

      // Alpha is over, so it's dimmed, but not its link to the Log, nor while it's edited or dragged.
      await expectReadable(row('Alpha').getByRole('link', { name: 'Log of Alpha' }));
      await chooseMenuAction(page, 'Actions for Alpha', 'Edit');
      const name = page.getByLabel('Agenda item name', { exact: true });
      await expectReadable(name);
      await expectVisible(name, 'border');
      await expectReadable(page.getByRole('button', { name: 'Cancel', exact: true }));
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      await dragAndDrop(page, row('Alpha').getByLabel(/^Drag to reorder/), row('Bravo'), async () => {
        await expectReadable(row('Alpha').getByText('Alpha'));
      });
      await dragAndDrop(page, row('Block'), row('Bravo'), async () => {
        await expectReadable(row('Block').getByText('Block'));
        await expectReadable(row('Block').getByText(/free/));
      });
    });

    test('an agenda item that has run over its estimate', async ({ page }) => {
      await installFullscreenMock(page);
      await page.clock.install();
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Alpha', undefined, 10);
      await startMeeting(page);
      await goToAgendaTab(page);
      const row = agendaRows(page).filter({ hasText: 'Alpha' });
      const time = row.getByText(/^\d+:\d\d$/);
      // Set to a share of the bar, unlike the avatar's.
      const fill = row.locator('[style*="width"][style*="%"]');
      const colours = () =>
        Promise.all([
          time.evaluate((el) => getComputedStyle(el).color),
          fill.evaluate((el) => getComputedStyle(el).backgroundColor),
        ]);
      await expect(row.getByText('10m remaining')).toBeVisible();
      const before = await colours();
      await page.clock.fastForward(15 * 60_000);

      // In red, on the current item's tinted row.
      await expectReadable(row.getByText('5m over'));
      const [timeOver, fillOver] = await colours();
      expect(timeOver).not.toBe(before[0]);
      expect(fillOver).not.toBe(before[1]);
      await expectReadable(row.getByText(/^15:\d\d$/));

      // And on the agenda as it is presented, which replaces this one.
      await page.locator('body').press('f');
      await expect(page.getByRole('group', { name: 'Agenda' })).toBeVisible();
      await expectReadable(row.getByText('5m over'));
      await expectReadable(row.getByText(/^15:\d\d$/));
      await expectReadable(row.getByText('of 10m'));
    });

    test('queue entries and the buttons around them', async ({ page }) => {
      await createStartedMeeting(page);
      await addQueueEntry(page, 'New Topic', 'First point');
      await addQueueEntry(page, 'New Topic', 'Second point');

      const entry = page.getByRole('list', { name: 'Queued speakers' }).locator('li', { hasText: 'Second point' });
      await expectVisible(entry.getByLabel(/^Drag to reorder/), 'text');
      await expectVisible(entry.locator(OWN_EDGE), 'left edge');

      // Each button's shortcut key is drawn inside it.
      const types = page.getByRole('region', { name: 'Queue entry types' });
      for (const button of [
        chairDock(page).getByRole('button', { name: /^Next speaker/ }),
        types.getByRole('button', { name: 'New Topic', exact: true }),
        types.getByRole('button', { name: 'Point of Order', exact: true }),
      ]) {
        await expectReadable(button.locator('kbd'));
        await button.hover();
        await expectReadable(button.locator('kbd'));
      }
    });

    test('queue entries as they are presented, where an icon alone shows the type', async ({ page }) => {
      await installFullscreenMock(page);
      await createStartedMeeting(page);
      // Something to reply to.
      await addQueueEntry(page, 'New Topic', 'The topic');
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();
      const types = ['Clarifying Question', 'Reply', 'New Topic'] as const;
      for (const type of types) await addQueueEntry(page, type, `A ${type}`);

      await page.locator('body').press('f');
      for (const type of types) {
        const row = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').filter({ hasText: type });
        await expectVisible(row.locator('svg'), 'text');
        await expectReadable(row.getByText('Admin', { exact: true }));
        await expectReadable(row.getByText(`A ${type}`, { exact: true }));
        await expectVisible(row.locator(OWN_EDGE), 'left edge');
      }
    });

    test('points of order, in the card and in the lines above the other tabs', async ({ page, browser }) => {
      const meetingId = await createStartedMeeting(page);
      await raisePointOfOrder(page);
      // Filled, as the card is tinted.
      await expectReadable(reasonField(page));
      await expectVisible(reasonField(page), 'border');
      await expectReadable(page.getByRole('button', { name: 'Save', exact: true }));
      await expectReadable(page.getByRole('button', { name: 'Cancel', exact: true }));

      // Somebody else's, which they have yet to write as their connection goes.
      const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
      await raisePointOfOrder(bob.page);
      await bob.context.close();
      const theirs = pointsOfOrder(page).filter({ hasText: 'Disconnected' });
      await expectReadable(theirs.getByText('Disconnected'));
      await expectVisible(theirs.getByRole('status', { name: 'Writing the reason' }), 'text');

      // With Enter, as the buttons are held for a moment after Bob's arrives.
      await reasonField(page).fill('No sound');
      await reasonField(page).press('Enter');
      const own = pointsOfOrder(page).filter({ hasText: 'No sound' });
      const heading = page.getByRole('heading', { name: 'Points of Order · 2' });
      await expectReadable(heading);
      await expectReadable(own.getByText('No sound'));
      await expectReadable(own.getByText('Admin', { exact: true }));
      for (const row of [own, theirs]) await expectReadable(row.getByRole('button', { name: /^Done with/ }));

      // As wide as the line that has everything in it.
      await page.setViewportSize({ width: 1280, height: 720 });
      await goToAgendaTab(page);
      await expectReadable(own.getByText('Point of Order', { exact: true }));
      await expectReadable(own.getByText('No sound'));
      await expectReadable(own.getByText('Admin', { exact: true }));
      await expectReadable(own.getByText(/ago$|^just now$/i));
      await expectReadable(own.getByRole('link', { name: /^Queue/ }));
      await expectReadable(own.getByRole('button', { name: /^Done with/ }));
      await expectReadable(theirs.getByText('Disconnected'));
      await expectVisible(own, 'left edge');
    });

    test('the now card during the viewer’s own turn', async ({ page }) => {
      await createStartedMeeting(page);
      const nextSpeaker = chairDock(page).getByRole('button', { name: /^Next speaker/ });
      await addQueueEntry(page, 'New Topic', 'The topic');
      await nextSpeaker.click();
      await expect(queueSection(page, 'You’re speaking')).toContainText('The topic');
      await addQueueEntry(page, 'Reply', 'The reply');
      await nextSpeaker.click();

      const speaking = queueSection(page, 'You’re speaking');
      await expect(speaking).toContainText('The reply');
      await expectReadable(speaking.getByRole('heading'));
      await expectReadable(speaking.getByText('The reply'));
      // The teal edge and tint take in the topic being replied to, beneath.
      await expectVisible(speaking.locator('..'), 'left edge');
      const topic = queueSection(page, 'Topic');
      await expectReadable(topic.getByRole('heading'));
      await expectReadable(topic.getByText('The topic'));
    });

    test('a called EOM entry of the viewer’s own', async ({ page }) => {
      await createStartedMeeting(page);
      await addQueueEntry(page, 'New Topic', 'I support this (EOM)');
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();

      const message = queueSection(page, 'Your message');
      await expectReadable(message.getByRole('heading'));
      await expectReadable(message.getByText('EOM', { exact: true }));

      // On the teal tint of the strip above the other tabs too.
      await goToAgendaTab(page);
      await expectReadable(message.getByText('EOM', { exact: true }));
    });

    test('the strips that stand in for the now card during the viewer’s own turn', async ({ page }) => {
      await createStartedMeeting(page);
      for (let i = 1; i <= 6; i++) await addQueueEntry(page, 'New Topic', `Point ${i}`);
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();
      await expect(queueSection(page, 'You’re speaking')).toContainText('Point 1');

      await goToAgendaTab(page);
      const speakerStrip = queueSection(page, 'You’re speaking');
      await expectVisible(speakerStrip.locator('[data-own-turn]'), 'left edge');
      await expectReadable(speakerStrip.getByText('Point 1'));
      await expectReadable(speakerStrip.getByRole('link', { name: 'Queue' }));

      // A phone's, once the card has scrolled away.
      await page.setViewportSize({ width: 390, height: 600 });
      await goToQueueTab(page);
      await page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last().scrollIntoViewIfNeeded();
      const nowStrip = page.locator('[data-now-strip]');
      await expectVisible(nowStrip.locator('[data-own-turn]'), 'left edge');
      await expectReadable(nowStrip.getByText('Point 1'));
      await expectReadable(nowStrip.getByText('1', { exact: true }));
    });

    test('the line that says who is speaking, as a link to the Queue tab', async ({ page }) => {
      await createMeeting(page);
      await addAgendaItem(page, 'Iterator helpers', 'bob');
      await startMeeting(page);
      await goToAgendaTab(page);
      const strip = queueSection(page, 'Speaking');
      const link = strip.getByRole('link', { name: 'Queue' });
      await expectReadable(link);
      await strip.hover();
      await expectReadable(link);
      await expectReadable(strip.getByText('Introducing: Iterator helpers'));

      // Safari's Tab key passes over links, so focus moves here from a button,
      // which hands on its being focused from the keyboard.
      await focusFromKeyboard(page.getByRole('button', { name: 'New Topic', exact: true }));
      await link.focus();
      await expectVisible(strip, 'focus ring');
    });

    test('the toast that offers to undo Next speaker', async ({ page }) => {
      await createStartedMeeting(page);
      await addQueueEntry(page, 'New Topic', 'First point');
      await chairDock(page)
        .getByRole('button', { name: /^Next speaker/ })
        .click();

      const toast = page.getByRole('status').filter({ hasText: /^The queue advanced to/ });
      const undo = toast.getByRole('button', { name: 'Undo' });
      // Pointing at the toast also keeps it open while it's measured.
      await toast.hover();
      await expectReadable(toast.getByText(/^The queue advanced to/));
      await expectReadable(undo);
      await expectReadable(undo.locator('kbd'));
      await expectVisible(undo, 'border');
      await focusFromKeyboard(undo);
      await expectVisible(undo, 'focus ring');
      await expectVisible(toast.getByRole('button', { name: 'Dismiss notification' }), 'text');
      await expectVisible(toast.locator('.tcq-countdown'), 'background');
      await undo.hover();
      await expectReadable(undo);
      await expectReadable(undo.locator('kbd'));
    });

    test('toasts, and the tip that confirms a copy, over what they cover', async ({ page, context }) => {
      await installClipboardMock(page);
      const id = await createStartedMeeting(page);
      await goToAgendaTab(page);
      await page.getByRole('button', { name: 'Add an agenda prologue' }).click();

      // Another chair gets there first, which brings up a warning.
      const other = await context.newPage();
      await other.goto(`/meeting/${id}#agenda`);
      await other.getByRole('button', { name: 'Add an agenda prologue' }).click();
      await other.getByRole('textbox', { name: /agenda prologue/i }).fill('Welcome');
      await other.getByRole('button', { name: 'Save', exact: true }).click();
      const warning = page.getByRole('status').filter({ hasText: 'Another chair has changed the prologue' });
      await expectReadable(warning.getByText('Another chair'));
      await expectVisible(warning.getByRole('button', { name: 'Dismiss notification' }), 'text');
      await expectOpaque(warning);

      const home = await context.newPage();
      await waitForHomePage(home);
      await home.getByRole('textbox', { name: 'Meeting link or ID' }).fill('no-such-meeting');
      await home.getByRole('button', { name: 'Join', exact: true }).click();
      const error = home.getByRole('alert');
      await expectReadable(error.locator('span').first());
      await expectVisible(error.getByRole('button'), 'text');
      await expectOpaque(error);

      await chooseMenuAction(page, 'Open menu', 'Share');
      await page.getByRole('button', { name: 'Copy link' }).click();
      const copied = page.getByRole('status').filter({ hasText: 'Copied' });
      await expectReadable(copied);
      await expectOpaque(copied);
    });

    test('the pieces of a session’s capacity bar, each kind of which looks different', async ({ page }) => {
      await runPastCapacity(page);
      const piece = (name: string) => page.getByTitle(new RegExp(`^${name} · `));
      const over = piece('Delta').last();
      const past = await contrast(piece('Alpha'), 'background');
      const current = await contrast(piece('Bravo'), 'background');
      const toCome = await contrast(piece('Charlie'), 'background');
      expect(past).toBeLessThan(toCome / 1.4);
      expect(current).toBeGreaterThan(toCome * 1.4);
      // What is over is striped too, for those who can't tell its colour apart.
      await expect(over).not.toHaveCSS('background-image', 'none');
      await expect(piece('Charlie')).toHaveCSS('background-image', 'none');
    });

    test('the list of sessions beside the agenda', async ({ page }) => {
      await createMeeting(page);
      await importSessions(page, 2);
      await startMeeting(page);
      await goToAgendaTab(page);
      const contents = page.getByRole('navigation', { name: 'Contents' });
      const link = (name: string) => contents.getByRole('link', { name });
      await expectReadable(contents.getByText('Sessions', { exact: true }));

      // The session being read is marked.
      await expect(link('Session 1')).toHaveAttribute('aria-current', 'location');
      await expectVisible(link('Session 1'), 'left border');
      for (const text of ['Session 1', 'Now', '1–4']) await expectReadable(link('Session 1').getByText(text));
      for (const text of ['Session 2', '5–8']) await expectReadable(link('Session 2').getByText(text));
    });

    test('where a paused meeting stands, on the now card and across the agenda', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Morning', 60);
      await addAgendaItem(page, 'Alpha');
      await addSession(page, 'Afternoon', 60);
      await addAgendaItem(page, 'Bravo', undefined, 30);
      await startMeeting(page);
      await advanceAgenda(page);
      await goToAgendaTab(page);
      await expectReadable(page.getByText(/^Paused since/));

      await goToQueueTab(page);
      const card = page.getByRole('region', { name: 'This meeting is paused' });
      for (const text of [/^“Morning” ended at/, /^Next up/, 'Afternoon', 'Bravo']) {
        await expectReadable(card.getByText(text).first());
      }
    });

    test('the agenda beside the queue', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha', undefined, 40);
      await addAgendaItem(page, 'Bravo', undefined, 30);
      await addAgendaItem(page, 'Charlie', undefined, 50);
      await startMeeting(page);
      await advanceAgenda(page);
      const panel = page.getByRole('complementary', { name: 'Agenda' });
      const current = panel.getByRole('region', { name: 'Agenda item' });
      await expect(current).toContainText('Bravo');

      // Finished, current, and beyond the session's capacity.
      await expectReadable(panel.getByText('Alpha'));
      for (const name of ['Alpha', 'Bravo', 'Charlie']) {
        await expectVisible(panel.getByRole('listitem').filter({ hasText: name }), 'left edge');
      }
      await expectReadable(current.getByText('of 30m'));
      await expectReadable(current.getByText(/^expected to end by/));
      await expectReadable(panel.getByLabel(/^Estimate: 50m/));
      await expectReadable(panel.getByText(/over$/));
      const hide = panel.getByRole('button', { name: 'Hide the agenda' });
      await expectVisible(hide, 'border');
      await focusFromKeyboard(hide);
      await expectVisible(hide, 'focus ring');

      await hide.click();
      // The line is tinted while the pointer is over it.
      await page.getByRole('region', { name: 'Agenda item' }).hover();
      await expectReadable(page.getByRole('region', { name: 'Agenda item' }).getByText(/^expected to end by/));
    });

    test('the poll setup form', async ({ page }) => {
      await createStartedMeeting(page);
      await page.getByRole('button', { name: 'Create poll' }).click();

      await expectVisible(page.getByLabel('Poll topic'), 'border');
      const addOption = page.getByRole('button', { name: '+ Add option' });
      await expectReadable(addOption);
      await addOption.hover();
      await expectReadable(addOption);

      await page.getByRole('button', { name: 'Choose emoji' }).first().click();
      await expectReadable(page.locator('emoji-picker').getByRole('combobox'), 'placeholder');
    });

    test('the keyboard shortcuts list while shortcuts are off', async ({ page }) => {
      await waitForHomePage(page);
      await page.locator('body').press('?');
      const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
      await dialog.getByRole('switch').click();
      await expect(dialog.getByRole('switch')).not.toBeChecked();

      await expectReadable(dialog.getByRole('definition').first());
      await expectReadable(dialog.getByRole('term').first().locator('kbd'));
    });

    test('the list of what can come next', async ({ page }) => {
      await runPastCapacity(page);
      await page.getByRole('button', { name: 'Next agenda item' }).click();
      // The list lies unseen over the button drawn for it.
      const list = page.getByRole('dialog').getByRole('combobox', { name: 'Change what comes next' });
      const button = list.locator('..');
      await expectReadable(button);
      await list.hover();
      await expectReadable(button);
      await focusFromKeyboard(list);
      await expectVisible(button, 'focus ring');

      // Other browsers draw the open list themselves.
      if (!(await page.evaluate(() => CSS.supports('appearance', 'base-select')))) return;
      await list.click();
      await expectReadable(list.locator('legend'));
      const [chosen, other] = [list.locator('option').first(), list.locator('option').last()];
      await expectAllReadable(chosen);
      await expectAllReadable(other);
      await other.hover();
      await expectAllReadable(other);
      await page.keyboard.press('ArrowDown');
      await expectVisible(other, 'focus ring');
    });

    test('the Move dialog’s warning of a change of type', async ({ page }) => {
      await createStartedMeeting(page);
      // A current topic, so that Replies can be queued, and a group of each type.
      await addQueueEntry(page, 'New Topic', 'The topic');
      await page.getByRole('button', { name: 'Next speaker' }).click();
      // The offer to undo that would cover the menu button of the queue's last entry.
      await page.getByRole('button', { name: 'Dismiss notification' }).click();
      await addQueueEntry(page, 'Clarifying Question', 'Question');
      await addQueueEntry(page, 'Reply', 'Reply');
      await addQueueEntry(page, 'New Topic', 'Topic');

      const entries = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');
      const dialog = page.getByRole('dialog', { name: /^Move / });
      for (const [entry, place, becomes] of [
        ['Topic', 'At the top of Clarifying Questions', 'Clarifying Question'],
        ['Topic', 'At the top of Replies', 'Reply'],
        ['Question', 'At the top of New Topics', 'New Topic'],
      ]) {
        await entryAction(entries.filter({ hasText: `: ${entry}` }), 'Move to…');
        await dialog.getByLabel('Position').selectOption({ label: place });
        await expectReadable(dialog.getByText(`Becomes a ${becomes} in this position`));
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).not.toBeVisible();
      }
    });

    test('the home page', async ({ page, context }) => {
      // The meeting stays live while another tab has it open.
      const id = await createStartedMeeting(page);
      const home = await context.newPage();
      await waitForHomePage(home);
      await expectVisible(home.getByRole('tablist').locator('span[aria-hidden="true"]'), 'background');

      const live = home.getByRole('listitem').filter({ has: home.locator(`a[href="/meeting/${id}"]`) });
      await live.hover();
      await expectReadable(live.getByText('Now:'));
      await expectReadable(live.getByText('Rejoin'));
    });

    test('the Preferences dialog', async ({ page }) => {
      await createMeeting(page);
      await goToQueueTab(page);
      await page.locator('body').press(',');
      const preferences = page.getByRole('dialog', { name: 'Preferences' });

      await expectVisible(preferences.getByRole('combobox').first(), 'border');
      await expectVisible(preferences.getByLabel(/^Drag to reorder/).first(), 'text');
      await expectVisible(preferences.getByRole('button', { name: 'Delete saved topic' }).first(), 'text');
    });

    test('the admin page', async ({ page }) => {
      const id = await createMeeting(page);
      await waitForHomePage(page);
      await page.getByRole('tab', { name: 'Admin' }).click();

      const meeting = page.getByRole('row').filter({ has: page.getByRole('link', { name: id }) });
      await meeting.getByRole('button', { name: 'Delete' }).hover();
      await expectReadable(meeting.getByRole('button', { name: 'Delete' }));

      // Every other row of the diagnostics is striped.
      await expectReadable(page.getByRole('term').nth(0));
      await expectReadable(page.getByRole('term').nth(1));
    });
  });
}

/*
 * The light and dark themes fade some text on purpose, such as past agenda
 * items and buttons that can't be used. The high contrast themes must not, so
 * these measure everything on the page rather than a selection.
 */
for (const theme of ['high-contrast-light', 'high-contrast-dark'] as const) {
  test.describe(`The ${theme} theme`, () => {
    test.beforeEach(({ context }) => useTheme(context, theme));
    test.afterEach(({ page }) => expectTheme(page, theme));

    // A tint says too little here, and fading isn't allowed.
    test('outlines the current item, the options voted for, and what can’t be used', async ({ page }) => {
      await createStartedMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 2');
      const row = (name: string) => agendaRows(page).filter({ hasText: name });
      await expectVisible(row('Item 1'), 'outline');
      await expect(row('Item 2')).toHaveCSS('outline-style', 'none');

      await goToQueueTab(page);
      await expectVisible(
        page.getByRole('listitem').filter({ has: page.getByRole('region', { name: 'Agenda item' }) }),
        'outline',
      );
      // Nobody has raised a topic to reply to.
      const reply = page.getByRole('button', { name: 'Reply' });
      await expect(reply).toHaveAttribute('aria-disabled', 'true');
      await expect(reply).toHaveCSS('outline-style', 'dashed');
      await expectVisible(reply, 'outline');
      await expect(page.getByRole('button', { name: 'New Topic' })).not.toHaveCSS('outline-style', 'dashed');

      await startDefaultPoll(page);
      const options = activePoll(page).getByRole('group', { name: 'Poll reactions' }).getByRole('button');
      await options.first().click();
      // The focus ring would take the outline's place.
      await page.mouse.move(0, 0);
      await expectVisible(options.first(), 'outline');
      await expect(options.last()).toHaveCSS('outline-style', 'none');
      await activePoll(page).getByRole('button', { name: 'Close poll' }).click();
      const results = page.getByRole('list', { name: 'Poll results' }).getByRole('listitem');
      await expectVisible(results.filter({ hasText: '(your choice)' }), 'outline');
      await expect(results.last()).toHaveCSS('outline-style', 'none');
    });

    // Their stripes are too faint to tell one row from the next.
    test('draws a line below each queue entry and agenda item', async ({ page }) => {
      await installFullscreenMock(page);
      await createStartedMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 2');
      await expectVisible(agendaRows(page).filter({ hasText: 'Item 2' }), 'border');

      await goToQueueTab(page);
      const beside = page.getByRole('complementary', { name: 'Agenda' }).getByRole('listitem');
      await expectVisible(beside.filter({ hasText: 'Item 2' }), 'border');
      await addQueueEntry(page, 'New Topic', 'The topic');
      const entry = page.getByRole('list', { name: 'Queued speakers' }).locator('li', { hasText: 'The topic' });
      await expectVisible(entry.locator(ROW_LINE), 'border');

      await page.locator('body').press('f');
      await expectVisible(page.locator('[data-presented-row]').locator(ROW_LINE), 'border');
    });

    test('keeps all text readable in a meeting under way, and in its minutes once it is over', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addSession(page, 'Block', 60);
      await addAgendaItem(page, 'Alpha', undefined, 10);
      await addAgendaItem(page, 'Bravo', 'bob', 40);
      await addAgendaItem(page, 'Charlie', undefined, 30);
      await startMeeting(page);
      await goToQueueTab(page);
      const nextSpeaker = chairDock(page).getByRole('button', { name: /^Next speaker/ });
      await addQueueEntry(page, 'New Topic', 'A topic for the log');
      await nextSpeaker.click();
      await expect(queueSection(page, 'You’re speaking')).toContainText('A topic for the log');
      await addQueueEntry(page, 'Reply', 'A reply for the log');
      await nextSpeaker.click();
      await startDefaultPoll(page);
      await activePoll(page)
        .getByRole('button', { name: /Close poll/ })
        .click();
      // A finished item, a current one, and one beyond the session's capacity.
      await advanceAgenda(page, 'A conclusion');
      await goToQueueTab(page);
      await addQueueEntry(page, 'New Topic', 'I support this (EOM)');
      await addQueueEntry(page, 'New Topic', 'Another topic with `code`');
      await addQueueEntry(page, 'Clarifying Question', 'A question');
      await raisePointOfOrder(page, 'A reason');

      // The agenda beside the queue and the running poll included.
      await startDefaultPoll(page);
      await activePoll(page).getByRole('group', { name: 'Poll reactions' }).getByRole('button').first().click();
      await expectAllReadable(page.locator('#root'));
      await activePoll(page).getByRole('button', { name: 'Hide' }).click();

      for (const goToTab of [goToAgendaTab, goToLogTab, goToHelpTab]) {
        await goToTab(page);
        await expectAllReadable(page.locator('#root'));
      }

      await goToAgendaTab(page);
      await advancePastItems(page, 2);
      await goToLogTab(page);
      await expect(page.getByText('This meeting has concluded.')).toBeVisible();
      await expectAllReadable(page.locator('#root'));
    });

    test('keeps all text readable before a meeting, on the home page, and in dialogs', async ({ page }) => {
      await createMeeting(page);
      // Buttons that can't be used yet.
      await goToQueueTab(page);
      await expectAllReadable(page.locator('#root'));

      await page.locator('body').press(',');
      await expectAllReadable(page.getByRole('dialog', { name: 'Preferences' }));
      await page.keyboard.press('Escape');
      await page.locator('body').press('?');
      await expectAllReadable(page.getByRole('dialog', { name: 'Keyboard shortcuts' }));
      await page.keyboard.press('Escape');

      await waitForHomePage(page);
      await expectAllReadable(page.locator('#root'));
      await page.getByRole('tab', { name: 'Admin' }).click();
      await expect(page.getByRole('term').first()).toBeVisible();
      await expectAllReadable(page.locator('#root'));
    });
  });
}

// As on Windows with one of its contrast themes, which replace every colour
// with a few of their own, and drop most of what is told apart by colour alone.
for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`A ${colorScheme} contrast theme of the operating system`, () => {
    test.skip(({ browserName }) => browserName === 'webkit', 'Safari follows no such theme');
    test.beforeEach(({ page }) => page.emulateMedia({ forcedColors: 'active', colorScheme }));

    test('marks the open tab, and no other', async ({ page }) => {
      await createStartedMeeting(page);
      await goToAgendaTab(page);
      const tabs = page.getByRole('tablist', { name: 'Meeting views' });
      const mark = tabs.locator(':scope > span');
      await expectVisible(mark, 'background');
      const open = (await tabs.getByRole('tab', { selected: true }).boundingBox())!;
      expect((await mark.boundingBox())!.x).toBeCloseTo(open.x, 0);
      for (const label of await tabs.getByRole('tab').locator('> span').all()) {
        expect(await contrast(label, 'border')).toBeCloseTo(1);
      }
    });

    test('marks the viewer’s own rows, and no others, and draws a line below each', async ({ page }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Under way');
      await addAgendaItem(page, 'Mine');
      await addAgendaItem(page, 'Theirs', 'otheruser');
      await startMeeting(page);
      await goToAgendaTab(page);
      const beside = page.getByRole('complementary', { name: 'Agenda' }).getByRole('listitem');
      for (const rows of [agendaRows(page), beside]) {
        if (rows === beside) await goToQueueTab(page);
        const mine = rows.filter({ hasText: 'Mine' });
        const theirs = rows.filter({ hasText: 'Theirs' });
        await expectVisible(mine, 'left edge');
        expect(await leftEdge(theirs)).toBeNull();
        await expect(theirs).toHaveCSS('border-left-width', '0px');
        for (const row of [mine, theirs]) await expectVisible(row, 'border');
      }

      await addQueueEntry(page, 'New Topic', 'The topic');
      const entry = page.getByRole('list', { name: 'Queued speakers' }).locator('li', { hasText: 'The topic' });
      await expectVisible(entry.locator(OWN_EDGE), 'left edge');
      await expectVisible(entry.locator(ROW_LINE), 'border');
    });

    test('fills the bar of a session’s capacity, with each kind of piece told apart', async ({ page }) => {
      await runPastCapacity(page);
      const piece = (name: string) => page.getByTitle(new RegExp(`^${name} · `)).last();
      const pieces = [piece('Alpha'), piece('Bravo'), piece('Charlie'), piece('Delta')];
      for (const each of pieces) await expectVisible(each, 'background');
      const looks = await Promise.all(
        pieces.map((each) =>
          each.evaluate((el) => {
            const { backgroundColor, backgroundImage, opacity } = getComputedStyle(el);
            return [backgroundColor, backgroundImage, opacity].join();
          }),
        ),
      );
      expect(new Set(looks).size).toBe(pieces.length);
      await expectVisible(page.getByTitle(/^Capacity · /), 'background');
    });

    test('fills the bars of the time an item has used, how long a toast has left, and the votes in a poll', async ({
      page,
    }) => {
      await createMeeting(page);
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Item 1', undefined, 5);
      await startMeeting(page);
      await goToQueueTab(page);
      const used = page.getByRole('region', { name: 'Agenda item' }).locator('[data-estimate-bar] > *');
      await expectVisible(used, 'background');

      await addQueueEntry(page, 'New Topic', 'The topic');
      await page.getByRole('button', { name: 'Next speaker' }).click();
      await expectVisible(page.locator('.tcq-countdown'), 'background');

      await startDefaultPoll(page);
      const option = activePoll(page).getByRole('button', { name: /^Support:/ });
      await option.click();
      await expectVisible(option.locator('[data-poll-bar] > *'), 'background');
    });
  });
}
