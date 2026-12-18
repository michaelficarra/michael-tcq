import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  waitForHomePage,
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  goToHelpTab,
  addAgendaItem,
  addQueueEntry,
  addSession,
  agendaRows,
  chooseAgendaFile,
  importAgenda,
  startMeeting,
  advanceAgenda,
  resumeMeeting,
  openSecondContext,
  openNewMeeting,
  openStartDialog,
  switchUser,
  expectNavTabsLevelWith,
  readDownloadedFile,
  expectTabUnderlined,
  meetingIdOf,
  createStartedMeeting,
  queueSection,
  chairDock,
  startDefaultPoll,
  activePoll,
} from './helpers.js';

test.describe('Creating a Meeting', () => {
  test('clicking "Create meeting" creates a meeting with a word-based ID and redirects to it', async ({ page }) => {
    await waitForHomePage(page);
    const popover = await openNewMeeting(page);
    await popover.getByRole('button', { name: 'Create meeting' }).click();

    await page.waitForURL(/\/meeting\//);

    // Meeting ID should be word-based (e.g. "calm-foxes-hide" or "brave-otters-swim-quickly")
    const id = meetingIdOf(page);
    expect(id).toMatch(/^[a-z]+(-[a-z]+){2,3}$/);

    // Its creator starts on the Agenda tab, with nothing in it yet.
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('region', { name: 'Start the agenda' })).toBeVisible();
  });
});

test.describe('Joining a Meeting', () => {
  test('a user can join a meeting by entering its ID on the home page', async ({ page }) => {
    // First create a meeting to get a valid ID
    const meetingId = await createMeeting(page);

    // Go back to the home page and join via the form
    await waitForHomePage(page);
    await page.getByLabel('Meeting link or ID').fill(meetingId);
    await page.getByRole('button', { name: 'Join' }).click();

    await page.waitForURL(/\/meeting\//);
    expect(page.url()).toContain(encodeURIComponent(meetingId));
  });

  test('navigating directly to /meeting/:id works', async ({ page }) => {
    const meetingId = await createMeeting(page);

    // Navigate directly
    await page.goto(`/meeting/${encodeURIComponent(meetingId)}`);
    await expect(page.getByText('No agenda yet')).toBeVisible();
  });

  test('a link with its ID in capitals leads to the meeting, at its usual address', async ({ page }) => {
    const meetingId = await createMeeting(page);
    await waitForHomePage(page);
    await page.goto(`/meeting/${encodeURIComponent(meetingId.toUpperCase())}#agenda`);

    await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
    await expect(page).toHaveURL(`/meeting/${encodeURIComponent(meetingId)}#agenda`);

    // The address in capitals isn't left behind for Back to return to.
    await page.goBack();
    await expect(page).toHaveURL('/');
  });

  test('a mistyped link offers its ID to correct, and correcting it joins the meeting', async ({ page }) => {
    const meetingId = await createMeeting(page);
    const mistypedId = meetingId.slice(0, -1);
    await page.goto(`/meeting/${encodeURIComponent(mistypedId)}`);

    const heading = page.getByRole('heading', { level: 1, name: `There’s no meeting called “${mistypedId}”` });
    await expect(heading).toBeVisible();
    // None of a meeting's chrome, as there is no meeting.
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('navigation').getByText('Live')).toHaveCount(0);

    const field = page.getByRole('textbox', { name: 'Meeting link or ID' });
    await expect(field).toHaveValue(mistypedId);
    await field.fill(meetingId);
    await page.getByRole('button', { name: 'Join' }).click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(meetingId)}`);
    await expect(page.getByText('No agenda yet')).toBeVisible();

    // Both addresses match one route, so neither page may linger on the other's.
    await page.goBack();
    await expect(heading).toBeVisible();
    await expect(page.getByText('No agenda yet')).toHaveCount(0);
  });

  test('a link without a meeting’s ID leads to the home page, rather than an empty page', async ({ page }) => {
    await page.goto('/meeting');
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toBeVisible();
  });

  test('an address below a meeting’s is not found, rather than an empty page', async ({ page }) => {
    const response = await page.goto('/meeting/bright-pine-lake/log');
    expect(response?.status()).toBe(404);
    await expect(page.getByText('Not found')).toBeVisible();
  });

  test("a mistyped link lists the user's own meetings to rejoin", async ({ page }) => {
    // Left untitled, the meeting's link is named by its unique ID.
    const meetingId = await createMeeting(page, { title: '' });
    await page.goto('/meeting/nonexistent-fake-meeting');

    const comingUp = page.getByRole('region', { name: 'Coming up' });
    await comingUp.getByRole('link', { name: meetingId }).click();
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
    expect(page.url()).toContain(`/meeting/${encodeURIComponent(meetingId)}`);
  });

  test('a mistyped link leaves the menu in reach on a phone, however long the user name', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    await waitForHomePage(page);
    // As long as a GitHub login can be, with nowhere to break onto a 2nd line.
    const userName = 'a'.repeat(39);
    await switchUser(page, userName);
    await page.goto('/meeting/nonexistent-fake-meeting');
    await expect(page.getByRole('heading', { level: 1, name: 'There’s no meeting called' })).toBeVisible();

    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expect.poll(() => nav.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await nav.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
    // The name is hidden, but screen readers still get it.
    await expect(nav.getByRole('button', { name: userName })).toHaveCount(1);
  });
});

test.describe('Meeting Flow', () => {
  test('before the meeting starts, the queue view says so, and chairs see a "Start meeting" button', async ({
    page,
  }) => {
    await createMeeting(page);

    // Add an agenda item so the Start meeting button appears
    await goToAgendaTab(page);
    await addAgendaItem(page, 'First Topic', 'admin');
    await goToQueueTab(page);

    await expect(page.getByRole('heading', { name: 'This meeting hasn’t started' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start meeting' })).toBeVisible();
  });

  test('before the meeting starts, participants read who starts it, and what comes first', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addSession(page, 'Morning', 60);
    await addAgendaItem(page, 'Opening remarks', 'admin', 5);
    await addAgendaItem(page, 'Iterator helpers');
    await goToQueueTab(page);
    const card = page.getByRole('region', { name: 'This meeting hasn’t started' });
    await expect(card).toContainText('Start it when you’re ready.');

    await switchUser(page, 'a-participant');
    await goToQueueTab(page);
    await expect(card).toContainText('A chair will start it.');
    await expect(card).toContainText('Opening remarks');
    await expect(card).toContainText('Admin');
    await expect(card.getByLabel('Estimate: 5m')).toBeVisible();
    await expect(card).not.toContainText('Iterator helpers');
    // Nothing invites them into a queue that they can't join.
    await expect(page.getByText('Nobody is speaking.')).toHaveCount(0);
    await expect(page.getByText('The queue is empty.')).toHaveCount(0);
  });

  test('before the agenda has an item, the queue view tells the chair what has to happen first', async ({ page }) => {
    await createMeeting(page);
    await goToQueueTab(page);

    await expect(page.getByText('No agenda yet')).toBeVisible();
    await expect(page.getByText('Add agenda items, then start the meeting.')).toBeVisible();
    await expect(page.getByText('Nobody is speaking.')).not.toBeVisible();
    await expect(page.getByRole('button', { name: 'Start meeting' })).toHaveCount(0);

    // The link takes the chair to the Agenda tab, from which they import one.
    await page.getByRole('link', { name: 'Go to the Agenda' }).click();
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    expect(new URL(page.url()).hash).toBe('#agenda');
    const dialog = await chooseAgendaFile(page, [{ type: 'topic', name: 'Imported topic', duration: 10 }]);
    await dialog.getByRole('button', { name: 'Add 1 item' }).click();
    await expect(agendaRows(page)).toHaveCount(1);

    // Back on the Queue tab, the meeting is ready to start.
    await page.goBack();
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'This meeting hasn’t started' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start meeting' })).toBeVisible();
  });

  test('before the agenda has an item, participants read that the chairs are preparing it', async ({ page }) => {
    await createMeeting(page);
    await switchUser(page, 'a-participant');
    await goToQueueTab(page);

    await expect(page.getByText('No agenda yet')).toBeVisible();
    await expect(page.getByText('The chairs are preparing the agenda.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to the Agenda' })).toHaveCount(0);

    await goToAgendaTab(page);
    await expect(page.getByText('The agenda is empty.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Start the agenda' })).toHaveCount(0);
  });

  test('"Start meeting" asks first, naming the item it starts on, and cancelling leaves the meeting unstarted', async ({
    page,
  }) => {
    await createMeeting(page);
    await addSession(page, 'Morning', 60);
    await addAgendaItem(page, 'Opening remarks', 'admin', 5);

    // The button is below every tab, the Agenda included, where chairs spend the time before the meeting.
    let dialog = await openStartDialog(page);
    await expect(dialog.getByRole('group', { name: 'Starting' })).toHaveText(/^Opening remarks\s*Admin$/);
    await expect(dialog).toContainText('This starts the meeting for everyone, and the Log records the time.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();

    dialog = await openStartDialog(page);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    await goToQueueTab(page);
    await expect(page.getByRole('heading', { name: 'This meeting hasn’t started' })).toBeVisible();
  });

  test('"Start meeting", once confirmed, advances to the first agenda item', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Opening Remarks', 'admin');
    await startMeeting(page);

    // The current agenda item should appear in the Queue panel's Agenda
    // item section. Scope the assertion because the Agenda panel (always
    // rendered) also contains the item name.
    const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
    await expect(queuePanel.getByRole('region', { name: 'Agenda item' })).toContainText('Opening Remarks');
  });

  test('"Next agenda item" advances to the next item', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item One', 'admin');
    await addAgendaItem(page, 'Item Two', 'admin');
    await startMeeting(page);

    await advanceAgenda(page);

    const queuePanel = page.getByRole('tabpanel', { name: 'Queue' });
    await expect(queuePanel.getByRole('region', { name: 'Agenda item' })).toContainText('Item Two');
  });

  test('items added to a concluded meeting wait for a chair to resume it', async ({ browser, page }) => {
    const meetingId = await createStartedMeeting(page);
    const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    const bob = second.page;
    try {
      await advanceAgenda(page, 'agreed to revisit next quarter');
      await expect(bob.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();

      // Nothing starts for anyone, however many items the chair adds.
      await goToAgendaTab(page);
      await addAgendaItem(page, 'Follow-up', 'bob');
      await addAgendaItem(page, 'Next steps');
      const agenda = page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agenda.getByText(/^Paused since /)).toBeVisible();
      await expect(agenda.getByText('Now', { exact: true })).toHaveCount(0);
      await expect(chairDock(page).getByRole('button')).toHaveText(['Resume meeting']);
      await expect(chairDock(page)).toContainText('Follow-up');
      const paused = bob.getByRole('region', { name: 'This meeting is paused' });
      await expect(paused).toContainText('A chair will resume the meeting.');
      await expect(paused).toContainText('Follow-up');

      await resumeMeeting(page);
      const current = bob.getByRole('tabpanel', { name: 'Queue' }).getByRole('region', { name: 'Agenda item' });
      await expect(current).toContainText('Follow-up');
      await expect(chairDock(page).getByRole('button', { name: 'Next agenda item' })).toBeVisible();
    } finally {
      await second.context.close();
    }
  });

  test('once the meeting has concluded, the queue view offers its log, and only chairs read how to continue', async ({
    page,
  }) => {
    const id = await createStartedMeeting(page);
    await advanceAgenda(page, 'agreed to revisit next quarter');

    const card = page.getByRole('region', { name: 'This meeting has concluded' });
    await card.getByRole('link', { name: 'Add an item' }).click();
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await switchUser(page, 'a-participant');
    await goToQueueTab(page);
    await expect(card).toBeVisible();
    await expect(card.getByText(/to continue/)).toHaveCount(0);

    const downloading = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Export' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^${id}-\\d+\\.md$`));
    expect(await readDownloadedFile(download)).toContain('**Conclusion:** agreed to revisit next quarter');

    await card.getByRole('link', { name: 'Read the Log' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Log' })).toContainText('agreed to revisit next quarter');
  });
});

/**
 * What can be pressed or typed in, but is outside every landmark, by name. A
 * screen reader can jump from landmark to landmark, so it can't jump to these.
 */
function outsideLandmarks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const landmarks = [
      'header, nav, main, aside, footer, dialog',
      'section[aria-label], section[aria-labelledby], form[aria-label], form[aria-labelledby]',
      '[role=banner], [role=navigation], [role=main], [role=complementary], [role=contentinfo], [role=search]',
      '[role=region][aria-label], [role=region][aria-labelledby]',
    ].join(', ');
    return [...document.querySelectorAll('button, a[href], input, textarea, select')]
      .filter((control) => control.checkVisibility() && !control.closest(landmarks))
      .map((control) => control.getAttribute('aria-label') ?? control.textContent!.trim());
  });
}

test.describe('Navigation', () => {
  test('everything that can be pressed is in a region that screen readers can jump to, the bars below the tabs included', async ({
    page,
  }) => {
    await createStartedMeeting(page);
    await startDefaultPoll(page);
    await activePoll(page).getByRole('button', { name: 'Hide' }).click();
    for (const name of ['Poll', 'Queue entry types', 'Chair controls']) {
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
    }
    expect(await outsideLandmarks(page)).toEqual([]);
  });

  test('every page has 1 main heading, which names it: TCQ at home, and the meeting’s title in a meeting', async ({
    page,
  }) => {
    const mainHeadings = page.getByRole('heading', { level: 1 });
    await waitForHomePage(page);
    await expect(mainHeadings).toHaveText(['TCQ']);

    // A chair's title is a button for renaming the meeting, and a participant's plain text.
    await createMeeting(page, { title: 'TC39 112th plenary' });
    await expect(mainHeadings).toHaveText(['TC39 112th plenary']);
    await switchUser(page, 'bob');
    await expect(mainHeadings).toHaveText(['TC39 112th plenary']);
  });

  test('meeting page has four tabs: Agenda, Queue, Log, Help', async ({ page }) => {
    await createMeeting(page);

    await expect(page.getByRole('tab', { name: 'Agenda' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Queue' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Log' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Help' })).toBeVisible();
  });

  test('the active tab has aria-selected="true"', async ({ page }) => {
    await createMeeting(page);

    // Agenda is the default after creation
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    // Switch to Queue
    await goToQueueTab(page);
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'false');
  });

  test('clicking each tab shows the corresponding panel', async ({ page }) => {
    await createMeeting(page);

    // Agenda panel is visible by default after creation — verify agenda-specific content
    const startOptions = page.getByRole('region', { name: 'Start the agenda' });
    await expect(startOptions).toBeVisible();

    // Switch to Queue — verify queue-specific content
    await goToQueueTab(page);
    await expect(page.getByText('No agenda yet')).toBeVisible();
    await expect(startOptions).not.toBeVisible();

    // Switch to Log
    await goToLogTab(page);
    await expect(page.getByText('No agenda yet')).not.toBeVisible();

    // Switch to Help
    await goToHelpTab(page);
    await expect(page.getByText('No agenda yet')).not.toBeVisible();

    // Switch back to Agenda
    await goToAgendaTab(page);
    await expect(startOptions).toBeVisible();
  });

  test('the active-tab underline slides to align with the selected tab', async ({ page }) => {
    await createMeeting(page);
    const tabs = page.getByRole('tablist', { name: 'Meeting views' });
    await expectTabUnderlined(tabs, 'Agenda');
    await goToHelpTab(page);
    await expectTabUnderlined(tabs, 'Help');
  });

  test("the guide and its contents are where the Log's minutes and theirs are", async ({ page }) => {
    // The Log has a section, and with it a contents list, once the meeting starts.
    await createStartedMeeting(page);

    /** Where the contents list and `section` are across the window, on the tab named `tab`. */
    const across = async (tab: string, section: string | RegExp) => {
      const panel = page.getByRole('tabpanel', { name: tab });
      const place = async (locator: Locator) => {
        const { x, width } = (await locator.boundingBox())!;
        return { x, width };
      };
      return {
        contents: await place(panel.getByRole('navigation', { name: 'Contents' })),
        section: await place(panel.getByRole('region', { name: section })),
      };
    };

    // The narrowest window with room for both lists beside, and one wider than
    // either tab, in which a tab pinned to the left edge rather than centred
    // would shift the content sideways as the reader switches.
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await goToLogTab(page);
      const log = await across('Log', /Item 1/);
      await goToHelpTab(page);
      expect(await across('Help', '1.1 How a meeting runs')).toEqual(log);
    }
  });

  test('a tab opens at its top, wherever the last one was scrolled to', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await importAgenda(
      page,
      Array.from({ length: 40 }, (_, i) => ({ type: 'topic', name: `Item number ${i + 1}` })),
    );
    const firstItem = agendaRows(page).getByText('Item number 1', { exact: true });
    await page.getByText('Item number 40').scrollIntoViewIfNeeded();
    await expect(firstItem).not.toBeInViewport();

    await goToHelpTab(page);
    const guideTitle = page.getByRole('heading', { name: 'How to use TCQ' });
    await expect(guideTitle).toBeInViewport();

    await page.getByRole('heading', { name: 'How long meetings are kept' }).scrollIntoViewIfNeeded();
    await expect(guideTitle).not.toBeInViewport();
    await goToAgendaTab(page);
    await expect(firstItem).toBeInViewport();
  });

  test('the Queue tab opens at the form of an entry added from another tab, however long the queue', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await createStartedMeeting(page);
    for (let i = 1; i <= 8; i++) await addQueueEntry(page, 'New Topic', `Topic ${i}`);
    const speaking = queueSection(page, 'Speaking');
    const form = page.getByLabel('Topic description');

    // A new topic joins the end of the queue.
    await goToAgendaTab(page);
    await page.locator('body').press('n');
    await expect(form).toBeFocused();
    await expect(form).toBeInViewport();
    await expect(speaking).toBeVisible();
    await expect(speaking).not.toBeInViewport();

    // The form is still there to finish on coming back.
    await goToHelpTab(page);
    await goToQueueTab(page);
    await expect(form).toBeInViewport();
  });

  test('every tab but Queue says who is speaking, however far it is scrolled', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    await createMeeting(page);
    await goToAgendaTab(page);
    const items = ['Alpha Item', 'Bravo Item', 'Charlie Item', 'Delta Item', 'Echo Item'];
    for (const item of items) await addAgendaItem(page, item, 'admin');
    const strip = page.locator('[data-speaker-strip]');
    await expect(strip).toHaveCount(0);

    await startMeeting(page);
    for (let i = 1; i < items.length; i++) await advanceAgenda(page);
    await addQueueEntry(page, 'New Topic', 'A point to discuss');
    await expect(strip).toHaveCount(0);

    // The last item's presenter is introducing it.
    for (const goToTab of [goToAgendaTab, goToHelpTab, goToLogTab]) {
      await goToTab(page);
      await expect(strip).toContainText('Introducing: Echo Item');
      const before = await strip.boundingBox();
      const main = page.getByRole('main');
      await main.evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight));
      expect(await main.evaluate((scroller) => scroller.scrollTop)).toBeGreaterThan(0);
      expect(await strip.boundingBox()).toEqual(before);
    }

    // Whom Next speaker calls from the Log is named there too.
    const nextSpeaker = chairDock(page).getByRole('button', { name: 'Next speaker' });
    await nextSpeaker.click();
    await expect(queueSection(page, 'Speaking')).toContainText('A point to discuss');
    await expect(page.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');

    await goToQueueTab(page);
    await expect(strip).toHaveCount(0);

    // Once their turn ends with nobody queued, there is nobody to name, and the tab has the room.
    await goToLogTab(page);
    await expect(strip).toHaveCount(1);
    const topOfTab = async () => (await page.getByRole('main').boundingBox())!.y;
    const { y, height } = (await strip.boundingBox())!;
    expect(await topOfTab()).toBeCloseTo(y + height, 0);
    await nextSpeaker.click();
    await expect(strip).toHaveCount(0);
    expect(await topOfTab()).toBeCloseTo(y, 0);
  });

  test('pressing the line that says who is speaking opens the Queue tab', async ({ page }) => {
    await createStartedMeeting(page);
    await goToLogTab(page);
    const strip = page.locator('[data-speaker-strip]');
    const openTab = (name: string) => page.getByRole('tabpanel', { name });

    // Anywhere on it, such as on the topic.
    await strip.getByText(/^Introducing: /).click();
    await expect(openTab('Queue')).toBeVisible();
    await expect(page).toHaveURL(/#queue$/);
    await expect(strip).toHaveCount(0);
    await page.goBack();
    await expect(openTab('Log')).toBeVisible();

    // From the keyboard, focus moves into the tab, as the line has gone, and Back takes it back.
    await strip.getByRole('link', { name: 'Queue' }).focus();
    await page.keyboard.press('Enter');
    await expect(openTab('Queue')).toBeFocused();
    await page.goBack();
    await expect(openTab('Log')).toBeFocused();
  });

  test('top navigation bar shows the TCQ logo linking to home, tabs, and user menu', async ({ page }) => {
    await createMeeting(page);

    const nav = page.getByRole('navigation');
    await expect(nav).toBeVisible();

    // Logo links to home
    const logoLink = nav.getByRole('link', { name: 'TCQ' });
    await expect(logoLink).toBeVisible();

    // Clicking the logo navigates to home
    await logoLink.click();
    await page.waitForURL('/');
    await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toBeVisible();
  });

  test('the tab labels sit level with the meeting title and the user name', async ({ page }) => {
    await createMeeting(page);

    // As the meeting's creator, the default mock user (Admin) is its chair,
    // so the title is the button that renames the meeting.
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expectNavTabsLevelWith(page, [
      nav.getByRole('button', { name: /rename meeting/ }),
      nav.getByRole('button', { name: 'Admin', exact: true }),
    ]);
  });

  test.describe('in a narrowing window', () => {
    /** What the nav shows: its short forms, and how much of the title it cuts off. */
    const navForms = async (page: Page, { title, userName = 'Admin' }: { title: string; userName?: string }) => {
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      const widthOf = async (part: Locator) => (await part.boundingBox())!.width;
      const user = nav.getByRole('button', { name: userName, exact: true });
      const cutOff = (box: Locator) => box.evaluate((el) => el.scrollWidth - el.clientWidth);
      return {
        // Without the name, the user's button is hardly wider than their avatar.
        avatarOnly: (await widthOf(user)) < 2 * (await widthOf(user.locator('img').first())),
        // Text left to screen readers is clipped to a pixel rather than removed.
        countOnly: (await widthOf(nav.getByRole('status'))) <= 1,
        titleCut: await cutOff(nav.getByText(title, { exact: true })),
        overflow: await cutOff(nav),
      };
    };

    test('the nav gives up the user name, then the word "Live", and keeps the title whole', async ({ page }) => {
      const title = 'TC39 112th plenary';
      await createMeeting(page, { title });
      // Wide enough a name that it has to go well before the status shortens.
      const userName = 'a-participant-with-a-long-github-login';
      await switchUser(page, userName);
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      await expect(nav.getByTitle('Connected — 1 active participant connection')).toBeVisible();

      // The widest window in which each has shortened. 640px is the narrowest
      // with the tabs in the nav.
      const widest = { avatarOnly: 0, countOnly: 0 };
      for (let width = 1100; width >= 640; width -= 20) {
        await page.setViewportSize({ width, height: 700 });
        // Retried, as the nav shortens once the browser reports the resize.
        await expect(async () => {
          const { titleCut, overflow } = await navForms(page, { title, userName });
          expect(titleCut, `title cut off at ${width}px`).toBeLessThanOrEqual(0);
          expect(overflow, `overflow at ${width}px`).toBeLessThanOrEqual(0);
        }).toPass({ timeout: 5_000 });
        const { avatarOnly, countOnly } = await navForms(page, { title, userName });
        if (avatarOnly) widest.avatarOnly ||= width;
        if (countOnly) widest.countOnly ||= width;
      }
      expect(widest.avatarOnly).toBeGreaterThan(640);
      expect(widest.avatarOnly).toBeLessThan(1100);
      expect(widest.avatarOnly).toBeGreaterThan(widest.countOnly);

      // Whatever is hidden, screen readers still get.
      await expect(nav.getByRole('status')).toHaveText('Live');
      await expect(nav.getByRole('button', { name: userName })).toBeVisible();

      // A wider window brings everything back.
      await page.setViewportSize({ width: 1100, height: 700 });
      await expect
        .poll(() => navForms(page, { title, userName }))
        .toMatchObject({ avatarOnly: false, countOnly: false });
    });

    test('a long title is shown whole where there is room for it', async ({ page }) => {
      const title = 'The 112th meeting of Ecma TC39, hosted remotely across many time zones';
      await page.setViewportSize({ width: 1280, height: 700 });
      await createMeeting(page, { title });
      await expect
        .poll(() => navForms(page, { title }))
        .toMatchObject({ titleCut: 0, avatarOnly: false, countOnly: false, overflow: 0 });
    });

    test('a longer title takes the room of the user name, and a shorter one gives it back', async ({ page }) => {
      await createMeeting(page, { title: 'TC39' });
      await page.setViewportSize({ width: 760, height: 700 });
      await expect.poll(() => navForms(page, { title: 'TC39' })).toMatchObject({ avatarOnly: false });

      for (const [title, avatarOnly] of [
        ['The 112th meeting of Ecma TC39, hosted remotely', true],
        ['TC39', false],
      ] as const) {
        await page.getByRole('button', { name: /rename meeting/ }).click();
        const dialog = page.getByRole('dialog', { name: 'Rename meeting' });
        await dialog.getByLabel('Meeting title').fill(title);
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();
        await expect.poll(() => navForms(page, { title })).toMatchObject({ avatarOnly });
      }
    });

    test('a lost connection is still put into words', async ({ context, page }) => {
      const title = 'The 112th meeting of Ecma TC39, hosted remotely across many time zones';
      await createMeeting(page, { title });
      await page.setViewportSize({ width: 640, height: 700 });
      await expect.poll(() => navForms(page, { title })).toMatchObject({ countOnly: true });

      await context.setOffline(true);
      const status = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('status');
      await expect(status).toHaveText('Disconnected');
      await expect.poll(() => navForms(page, { title })).toMatchObject({ countOnly: false });
    });

    test('the title is cut short between the logo and the tabs once nothing else can give way', async ({ page }) => {
      const title = 'The 112th meeting of Ecma TC39, hosted remotely across many time zones';
      await createMeeting(page, { title });
      await page.setViewportSize({ width: 640, height: 700 });
      await expect
        .poll(() => navForms(page, { title }))
        .toMatchObject({ avatarOnly: true, countOnly: true, overflow: 0 });

      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      const logo = (await nav.getByRole('link', { name: 'TCQ' }).boundingBox())!;
      const titleBox = (await nav.getByText(title, { exact: true }).boundingBox())!;
      const tab = (await nav.getByRole('tab', { name: 'Agenda' }).boundingBox())!;
      expect(titleBox.x).toBeGreaterThanOrEqual(logo.x + logo.width);
      expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(tab.x);
    });

    test('the title gives way to the user-switcher form too', async ({ page }) => {
      await createMeeting(page, { title: 'TC39 112th plenary' });
      const nav = page.getByRole('navigation', { name: 'Main navigation' });
      await page.setViewportSize({ width: 640, height: 700 });
      await nav.getByRole('button', { name: 'Admin', exact: true }).click();
      await expect(nav.getByRole('combobox')).toBeVisible();
      const overflow = await nav.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });

  test('the Help tab is available on the home page', async ({ page }) => {
    await waitForHomePage(page);

    const helpTab = page.getByRole('tab', { name: 'Help' });
    await expect(helpTab).toBeVisible();

    await helpTab.click();
    await expect(helpTab).toHaveAttribute('aria-selected', 'true');
  });

  test("the guide's contents link to each section, marking the one in view", async ({ page }) => {
    await createMeeting(page);
    await goToHelpTab(page);

    const link = page
      .getByRole('navigation', { name: 'Contents' })
      .getByRole('link', { name: '1.4 What’s happening now' });
    await link.click();

    await expect(page).toHaveURL(/#help\/now$/);
    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: '1.4 What’s happening now' })).toBeInViewport();
    await expect(link).toHaveAttribute('aria-current', 'location');
  });

  test('a link to a section of the guide opens the Help tab at that section', async ({ page }) => {
    const meetingId = await createMeeting(page);
    await page.goto('/');
    await page.goto(`/meeting/${encodeURIComponent(meetingId)}#help/running`);

    await expect(page.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: '2.4 Running the meeting' })).toBeInViewport();
  });

  test("a participant's guide leaves out the part for chairs", async ({ page }) => {
    await createMeeting(page);
    await switchUser(page, 'help-reader');
    await goToHelpTab(page);

    const contents = page.getByRole('navigation', { name: 'Contents' });
    await expect(contents.getByRole('link', { name: '1.1 How a meeting runs' })).toBeVisible();
    await expect(contents.getByText(/For chairs/)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /For chairs/ })).toHaveCount(0);
  });

  test("the guide's contents fit above the footer in a short window", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    // Once the meeting starts, the line saying who is speaking takes room above the guide too.
    const meetingId = await createStartedMeeting(page);
    // Scrolled into the guide, so that the contents list is stuck in place.
    await page.goto(`/meeting/${encodeURIComponent(meetingId)}#help/running`);
    const contents = page.getByRole('navigation', { name: 'Contents' });
    await expect(contents).toBeInViewport();

    // The list scrolls within the space above the footer, so its end is in reach.
    const bottomOf = (locator: typeof contents) =>
      locator.evaluate((element) => element.getBoundingClientRect().bottom);
    await expect
      .poll(async () => (await bottomOf(page.locator('main'))) - (await bottomOf(contents)))
      .toBeGreaterThanOrEqual(0);
  });

  test("the guide's contents fade at their foot only while they are too long to show whole", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await createStartedMeeting(page);
    await goToHelpTab(page);
    const contents = page.getByRole('navigation', { name: 'Contents' });
    const faded = () => contents.evaluate((element) => getComputedStyle(element).maskImage !== 'none');
    expect(await contents.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    await expect.poll(faded).toBe(true);

    // Scrolled to its end, the last link is clear of the fade.
    await contents.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    const last = contents.getByRole('link').last();
    const fadeTop = await contents.evaluate(
      (element) => element.getBoundingClientRect().bottom - parseFloat(getComputedStyle(element).paddingBottom),
    );
    expect(await last.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(fadeTop);

    await page.setViewportSize({ width: 1280, height: 1600 });
    await expect.poll(faded).toBe(false);
  });

  test('the guide pictures the Queue tab', async ({ page }) => {
    await createMeeting(page);
    await goToHelpTab(page);

    // Only the picture for the current theme is shown; the others are hidden.
    const picture = page.getByRole('img', { name: /^The Queue tab during a meeting/ });
    // The colour scheme changes each time, as Playwright's Firefox doesn't tell
    // the page of a change to the contrast alone. It changes after the contrast
    // has, as the page reads both when it hears of either.
    for (const { colorScheme, contrast, theme } of [
      { colorScheme: 'light', contrast: 'no-preference', theme: 'light' },
      { colorScheme: 'dark', contrast: 'no-preference', theme: 'dark' },
      { colorScheme: 'light', contrast: 'more', theme: 'high-contrast-light' },
      { colorScheme: 'dark', contrast: 'more', theme: 'high-contrast-dark' },
    ] as const) {
      await page.emulateMedia({ contrast });
      await page.emulateMedia({ colorScheme });
      await expect(picture).toHaveAttribute('src', new RegExp(`/queue-${theme}-[^/]*$`));
      await picture.scrollIntoViewIfNeeded();
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)))
        .toBeGreaterThan(0);
    }
  });

  test('browser back/forward traverses tab history before leaving the meeting page', async ({ page }) => {
    // Each tab click is a real history entry (pushState), so the browser
    // back button steps backwards through the tabs the user visited and
    // only leaves the meeting page once the tab stack is exhausted.
    // Creating a meeting from the home page navigates to
    // `/meeting/:id#agenda`, so the first meeting-page history entry already
    // carries the #agenda hash.
    await waitForHomePage(page);
    const popover = await openNewMeeting(page);
    await popover.getByRole('button', { name: 'Create meeting' }).click();
    await page.waitForURL(/\/meeting\//);
    const meetingId = meetingIdOf(page);
    // Meeting IDs are `[a-z]+(-[a-z]+)+` and encodeURIComponent is a
    // no-op for those unreserved chars, so the path is safe to drop into
    // a regex without escaping.
    const meetingPath = `/meeting/${encodeURIComponent(meetingId)}`;

    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await goToQueueTab(page);
    await expect(page).toHaveURL(new RegExp(`${meetingPath}#queue$`));

    await goToLogTab(page);
    await expect(page).toHaveURL(new RegExp(`${meetingPath}#log$`));

    // Back: Log → Queue.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${meetingPath}#queue$`));
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

    // Back again: Queue → Agenda (the initial #agenda entry from creation).
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${meetingPath}#agenda$`));
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    // Forward: Agenda → Queue again.
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`${meetingPath}#queue$`));
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

    // Two more back steps exit to the previous page (the home page that
    // created the meeting): one for #queue → #agenda, one for the meeting
    // page itself. Verifies the meeting-page tab history doesn't trap the
    // user — back eventually escapes to the referring page.
    await page.goBack();
    await page.goBack();
    await page.waitForURL('/');
    await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toBeVisible();
  });

  // Tabs render as <a href="#…"> so that the browser's "open in new tab"
  // gestures work on them. Ctrl/Cmd-click stands in for all of them — see
  // the home-page equivalent in auth-and-home.spec.ts.
  test('Ctrl/Cmd-clicking a meeting tab opens that view in a new browser tab without changing the current one', async ({
    page,
    context,
  }) => {
    const meetingId = await createMeeting(page);

    const newPagePromise = context.waitForEvent('page');
    await page.getByRole('tab', { name: 'Queue' }).click({ modifiers: ['ControlOrMeta'] });
    const newPage = await newPagePromise;
    await newPage.waitForLoadState();

    // New tab loads the same meeting URL with the Queue hash — and the
    // MeetingPage's hash → tab init lands on the Queue panel.
    await expect(newPage).toHaveURL(new RegExp(`/meeting/${encodeURIComponent(meetingId)}#queue$`));
    await expect(newPage.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

    // The original tab is unaffected — still on Agenda.
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    await newPage.close();
  });
});
