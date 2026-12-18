import { blockOtherSites, test, expect, type Page } from './fixtures.js';
import {
  addSession,
  chooseMenuAction,
  importAgenda,
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  addAgendaItem,
  agendaRows,
  startMeeting,
  addQueueEntry,
  advanceAgenda,
  resumeMeeting,
  queueSection,
  switchUser,
  readDownloadedFile,
  createStartedMeeting,
  drawn,
  openMeeting,
  openSecondContext,
  swipe,
} from './helpers.js';

test.describe('Log Tab', () => {
  test('shows empty state before meeting starts', async ({ page }) => {
    await createMeeting(page);
    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();
    await expect(logPanel.getByText('The Log is empty')).toBeVisible();
  });

  test('a section headed by the agenda item appears when it begins, running until now', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'My Agenda Item', 'admin');
    await startMeeting(page);

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const section = logPanel.getByRole('region', { name: /My Agenda Item/ });
    await expect(section.getByRole('heading', { level: 3 })).toHaveText(/1\s*·\s*My Agenda Item/);
    await expect(section.getByRole('heading', { level: 3 }).getByText('Now', { exact: true })).toBeVisible();
    await expect(section).toContainText(/\d{1,2}:\d{2}.*–now/);
    // The presenter's opening turn is the item's introduction.
    await expect(section.getByText('Introduction')).toBeVisible();
  });

  test('agenda items are listed newest first', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Alpha Item', 'admin');
    await addAgendaItem(page, 'Beta Item', 'admin');
    await startMeeting(page);

    // Advance to the second agenda item.
    await advanceAgenda(page);

    await goToLogTab(page);

    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();

    const headings = logPanel.getByRole('heading', { level: 3 });
    await expect(headings).toHaveText([/Beta Item/, /Alpha Item/]);
  });

  test('items show the clock time they started, with the full timestamp on hover', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Timed Item', 'admin');
    await startMeeting(page);

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const startTime = logPanel
      .getByRole('region', { name: /Timed Item/ })
      .locator('time')
      .first();
    await expect(startTime).toHaveText(/^\d{1,2}:\d{2}(\s?[AP]M)?$/i);
    // The title attribute (shown on hover) gives the full date, with its year.
    await expect(startTime).toHaveAttribute('title', /\d{4}/);
  });

  test("each item's topics appear in that item's section", async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Group One', 'admin');
    await addAgendaItem(page, 'Group Two', 'admin');
    await startMeeting(page);

    await addQueueEntry(page, 'New Topic', 'Topic for one');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Topic for one');

    // Advance to the second item.
    await advanceAgenda(page);

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const one = logPanel.getByRole('region', { name: /Group One/ });
    const two = logPanel.getByRole('region', { name: /Group Two/ });
    await expect(one.getByText('Topic for one')).toBeVisible();
    await expect(two.getByText('Topic for one')).toHaveCount(0);
    // The finished item gives its start and end times.
    await expect(one.locator('time')).toHaveCount(2);
  });

  test('"topic discussed" entries appear when advancing past a speaker with a new topic', async ({ page }) => {
    await createStartedMeeting(page);

    // Add a new topic entry and advance past it
    await addQueueEntry(page, 'New Topic', 'My important topic');
    // Wait for the entry to appear in the queue
    await expect(page.getByText('My important topic')).toBeVisible();

    // Advance to make this speaker the current speaker
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('My important topic');

    // Advance past this speaker to finalise the topic
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();

    await goToLogTab(page);

    // The topic should appear in the log
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();
    await expect(logPanel.getByText('My important topic')).toBeVisible();
  });

  test('Export button is hidden when log is empty', async ({ page }) => {
    await createMeeting(page);
    await goToLogTab(page);
    // Once the log has loaded, and is empty.
    await expect(page.getByText(/^The Log is empty/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export' })).not.toBeVisible();
  });

  test('Export button triggers a download with meeting content', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Export Test Item', 'admin');
    await startMeeting(page);

    // Add a topic and advance past it to get a topic-discussed entry
    await addQueueEntry(page, 'New Topic', 'Exported topic');
    await expect(page.getByText('Exported topic')).toBeVisible();
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Exported topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();

    await goToLogTab(page);
    await expect(page.getByRole('button', { name: 'Export' })).toBeVisible();

    // Listen for the download
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toMatch(/-\d+\.md$/);

    // Read the downloaded file and verify content
    const content = await (
      await download.createReadStream()
    )
      .toArray()
      .then((chunks) => Buffer.concat(chunks).toString('utf-8'));
    expect(content).toContain('Meeting Log');
    expect(content).toContain('Export Test Item');
    expect(content).toContain('Exported topic');
    expect(content).toContain('Participants');
    expect(content).toContain('@admin');
  });

  test("a finished item's section shows who spoke and a collapsible remaining-queue disclosure", async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'First', 'admin');
    await addAgendaItem(page, 'Second', 'admin');
    await startMeeting(page);

    // Participants by switching users and adding queue entries.
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'A point to discuss');
    // Advance Bob to the floor so his speaking-time accumulates.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('A point to discuss');

    // Leave a remaining entry in the queue so the disclosure renders.
    await switchUser(page, 'carol');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Carol unsaid');

    // Advance the agenda — the previous item should be Finished with the
    // remaining-queue disclosure populated.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await advanceAgenda(page);

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const first = logPanel.getByRole('region', { name: /First/ });
    await expect(
      first.getByRole('listitem').filter({ hasText: 'A point to discuss' }).getByTitle('@bob · github'),
    ).toBeVisible();

    // The remaining-queue <details> disclosure is present and expandable.
    const remainingSummary = first.getByText('Remaining queue');
    await expect(remainingSummary).toBeVisible();
    await remainingSummary.click();
    await expect(first.getByText(/Carol unsaid/)).toBeVisible();
  });

  test('a topic with a single speaker has no nested responses', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Solo', 'admin');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Solo topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Solo topic');
    // Advance past the speaker to finalise the topic.
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const topic = logPanel.getByRole('listitem').filter({ hasText: 'Solo topic' });
    await expect(topic).toBeVisible();
    await expect(topic.getByRole('list')).toHaveCount(0);
  });

  test('replies are nested under the topic they respond to', async ({ page }) => {
    await createStartedMeeting(page);

    // First speaker introduces the topic.
    await addQueueEntry(page, 'New Topic', 'Discussion topic');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Discussion topic');

    // Reply queued under the topic — same chair adds it for simplicity.
    await addQueueEntry(page, 'Reply', 'A reply');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('A reply');

    // Clear current speaker so the topic finalises in the log.
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(page.getByText('Nobody is speaking.')).toBeVisible();

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const topic = logPanel.getByRole('listitem').filter({ hasText: 'Discussion topic' });
    await expect(topic.getByRole('list').getByText('A reply')).toBeVisible();
    await expect(topic.getByRole('list')).toContainText('Reply:');
  });

  test('Export markdown includes a participants table sorted by speaking time descending', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    // With no presenter, nobody speaks as the item starts.
    await addAgendaItem(page, 'Export item', []);
    await startMeeting(page);

    // Admin, who joined first, speaks briefly, and then Bob for longer, so
    // that the order of the table is neither that of joining, nor of speaking,
    // nor of names. Bob joins the queue only once Admin has finished, as
    // Next speaker waits when someone new comes to the front of the queue,
    // which would lengthen Admin's turn.
    const speaking = queueSection(page, 'Speaking');
    await addQueueEntry(page, 'New Topic', 'Admin speaks');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).toContainText('Admin speaks');
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).not.toContainText('Admin speaks');

    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Bob speaks');
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).toContainText('Bob speaks');
    await expect(speaking).toContainText(/0:0[2-9]/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Next speaker' }).click();
    await expect(speaking).not.toContainText('Bob speaks');

    await goToLogTab(page);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    const content = await readDownloadedFile(await downloadPromise);

    // Markdown structure: agenda heading, topic list, participants table.
    expect(content).toContain('# Meeting Log');
    expect(content).toContain('## Export item');
    expect(content).toContain('**New Topic:** Admin speaks');
    expect(content).toContain('## Participants');
    const table = (content.split('## Participants')[1] ?? '').split('\n').filter((line) => line.startsWith('|'));
    expect(table.slice(0, 2)).toEqual(['| Speaker | Time |', '| --- | --- |']);
    expect(table.slice(2).map((row) => row.split('|')[1].trim())).toEqual(['@bob', '@admin']);
    // All timestamps are UTC.
    expect(content).toMatch(/UTC/);
  });

  test('log updates in real time as events occur', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Real-Time Item', 'admin');
    await addAgendaItem(page, 'Second RT Item', 'admin');

    // Start the meeting and switch to the log tab immediately
    await startMeeting(page);
    await goToLogTab(page);

    // Scope to the Log tabpanel; the Agenda and Queue panels are always
    // rendered (with `hidden`) and also contain the agenda item names.
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();

    // Should already see the meeting started and first agenda item
    await expect(logPanel.getByText('Meeting started')).toBeVisible();
    await expect(logPanel.getByRole('heading', { name: 'Real-Time Item' })).toBeVisible();

    // Now advance to next item while staying on the log tab
    // Need to go to queue tab to click the button, then back to log
    await goToQueueTab(page);
    await advanceAgenda(page);
    // Wait for the state broadcast to be applied — current agenda item updates to the new one
    await expect(queueSection(page, 'Agenda item')).toContainText('Second RT Item');

    await goToLogTab(page);
    await expect(logPanel).toBeVisible();
    await expect(logPanel.getByRole('heading', { name: 'Second RT Item' })).toBeVisible();
  });
});

test.describe('Editing conclusions in the Log', () => {
  const JUNE = 'The draft freezes at the June meeting.';
  const JULY = 'The draft freezes at the July meeting.';

  /** The section of the Log for the item with this name. */
  const section = (page: Page, item: string) =>
    page.getByRole('tabpanel', { name: 'Log' }).getByRole('region', { name: new RegExp(item) });

  test('a chair corrects one while a participant watches, and every place that shows it agrees', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await addAgendaItem(page, 'Editors report', 'admin');
    await addAgendaItem(page, 'Next topic', 'admin');
    await startMeeting(page);
    await advanceAgenda(page, JUNE);

    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      // Bob sees the conclusion, but neither chairs the meeting nor presented the item, so can't change it.
      await goToLogTab(bob.page);
      const watched = section(bob.page, 'Editors report');
      await expect(watched).toContainText(JUNE);
      await expect(watched.getByRole('button', { name: 'Edit conclusion' })).toHaveCount(0);

      await goToLogTab(page);
      const edited = section(page, 'Editors report');
      await edited.getByRole('button', { name: 'Edit conclusion' }).click();
      const field = edited.getByRole('textbox', { name: 'Conclusion' });
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(JUNE);
      await field.fill(JULY);
      await field.press('ControlOrMeta+Enter');
      await expect(field).toHaveCount(0);
      await expect(edited.getByRole('button', { name: 'Edit conclusion' })).toBeFocused();

      // Bob sees the correction, who made it, and, if he asks, the original.
      await expect(watched).toContainText(JULY);
      await expect(watched).toContainText('Corrected by Admin');
      await expect(watched).not.toContainText(JUNE);
      await watched.getByRole('button', { name: 'Show original' }).click();
      await expect(watched.getByRole('list', { name: 'Earlier versions' })).toContainText(JUNE);

      const downloadPromise = bob.page.waitForEvent('download');
      await bob.page.getByRole('button', { name: 'Export' }).click();
      const content = await readDownloadedFile(await downloadPromise);
      expect(content).toContain(`**Conclusion:** ${JULY}`);
      expect(content).toMatch(/Corrected by @admin \(.* UTC\)\. Earlier versions:/);
      expect(content).toContain(`- ${JUNE} — @admin (`);

      await goToAgendaTab(bob.page);
      const agenda = bob.page.getByRole('tabpanel', { name: 'Agenda' });
      await expect(agenda).toContainText(JULY);
      await expect(agenda).not.toContainText(JUNE);

      // Both the correction and the original are there for whoever comes later.
      await bob.page.reload();
      await goToLogTab(bob.page);
      await expect(watched).toContainText(JULY);
      await watched.getByRole('button', { name: 'Show original' }).click();
      await expect(watched).toContainText(JUNE);
    } finally {
      await bob.context.close();
    }
  });

  test('a presenter corrects the conclusion of their own item, and a chair sees who did', async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await addAgendaItem(page, 'Editors report', ['admin', 'bob']);
    await addAgendaItem(page, 'Next topic', 'admin');
    await addAgendaItem(page, 'Last topic', 'admin');
    await startMeeting(page);
    await advanceAgenda(page, JUNE);
    await advanceAgenda(page, 'Stage 3');

    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await goToLogTab(bob.page);
      const own = section(bob.page, 'Editors report');
      // Somebody else presented this one, so its conclusion isn't Bob's to change.
      const other = section(bob.page, 'Next topic');
      await expect(other).toContainText('Stage 3');
      await expect(other.getByRole('button', { name: 'Edit conclusion' })).toHaveCount(0);

      await own.getByRole('button', { name: 'Edit conclusion' }).click();
      const field = own.getByRole('textbox', { name: 'Conclusion' });
      await expect(field).toHaveValue(JUNE);
      await field.fill(JULY);
      await own.getByRole('button', { name: 'Save' }).click();
      await expect(field).toHaveCount(0);
      await expect(own).toContainText(JULY);

      await goToLogTab(page);
      const seen = section(page, 'Editors report');
      await expect(seen).toContainText(JULY);
      await expect(seen).toContainText('Corrected by bob');
      await goToAgendaTab(page);
      await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toContainText(JULY);
    } finally {
      await bob.context.close();
    }
  });

  test('a chair adds one that was missed, and can remove it again', async ({ page }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'Opening', 'admin');
    await addAgendaItem(page, 'Next topic', 'admin');
    await startMeeting(page);
    await advanceAgenda(page);

    await goToLogTab(page);
    // An item still under way gets its conclusion as it ends.
    await expect(section(page, 'Next topic').getByRole('button', { name: /conclusion/ })).toHaveCount(0);

    const opening = section(page, 'Opening');
    await opening.getByRole('button', { name: 'Add conclusion' }).click();
    await opening.getByRole('textbox', { name: 'Conclusion' }).fill('No changes to the agenda.');
    await opening.getByRole('button', { name: 'Save' }).click();
    await expect(opening).toContainText('No changes to the agenda.');
    await expect(opening).toContainText('Added by Admin');
    await goToAgendaTab(page);
    const agenda = page.getByRole('tabpanel', { name: 'Agenda' });
    await expect(agenda).toContainText('No changes to the agenda.');

    await goToLogTab(page);
    await opening.getByRole('button', { name: 'Edit conclusion' }).click();
    await opening.getByRole('textbox', { name: 'Conclusion' }).fill('');
    await opening.getByRole('button', { name: 'Save' }).click();
    await expect(opening).toContainText('Conclusion removed by Admin');
    await expect(opening.getByRole('button', { name: 'Add conclusion' })).toBeVisible();
    await goToAgendaTab(page);
    await expect(agenda).not.toContainText('No changes to the agenda.');
  });
});

test.describe('Finding an item in the Log', () => {
  /** Start a meeting with these items, and advance to the last of them. */
  async function discuss(page: Page, items: string[]) {
    for (const item of items) await addAgendaItem(page, item, 'admin');
    await startMeeting(page);
    for (let i = 1; i < items.length; i++) await advanceAgenda(page);
  }

  const contents = (page: Page) => page.getByRole('navigation', { name: 'Contents' });

  test("the minutes and their contents list are grouped by the agenda's sessions", async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await addSession(page, 'Morning', 60);
    await addAgendaItem(page, 'Alpha Item', 'admin');
    await addSession(page, 'Afternoon', 60);
    await discuss(page, ['Bravo Item']);
    await advanceAgenda(page);
    await resumeMeeting(page);
    await goToLogTab(page);

    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel.getByRole('heading')).toHaveText([/^Afternoon$/, /Bravo Item/, /^Morning$/, /Alpha Item/]);
    await expect(contents(page).getByRole('list', { name: 'Afternoon' }).getByRole('link')).toHaveText([
      /2\s*Bravo Item/,
    ]);
    await expect(contents(page).getByRole('list', { name: 'Morning' }).getByRole('link')).toHaveText([
      /1\s*Alpha Item/,
    ]);
  });

  test('the contents list links to each item, marking the one in view', async ({ page }) => {
    // Short enough that the log scrolls, and that its last few items can't reach the top.
    await page.setViewportSize({ width: 1280, height: 480 });
    await createMeeting(page);
    await goToAgendaTab(page);
    await discuss(page, ['Alpha Item', 'Bravo Item', 'Charlie Item', 'Delta Item', 'Echo Item']);
    await goToLogTab(page);

    const link = (name: string) => contents(page).getByRole('link', { name });
    const marked = contents(page).locator('[aria-current="location"]');
    await expect(marked).toHaveText(/Echo Item/);

    for (const name of ['Alpha Item', 'Bravo Item', 'Delta Item', 'Echo Item']) {
      await link(name).click();
      await expect(page.getByRole('heading', { name })).toBeInViewport();
      await expect(marked).toHaveText(new RegExp(name));
    }
    await expect(page).toHaveURL(/#log\/[^/]+$/);
    await expect(page.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
  });

  test('a contents list too long for the window scrolls to keep the marked item in view', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 360 });
    await createMeeting(page);
    await goToAgendaTab(page);
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliett'];
    await discuss(page, items);
    await goToLogTab(page);

    const list = contents(page);
    const marked = list.locator('[aria-current="location"]');
    const scrolled = () => list.evaluate((el) => el.scrollTop);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // The minutes put the latest item first, so at their end is the first
    // item, whose link ends the list.
    await page.getByRole('main').evaluate((minutes) => minutes.scrollTo(0, minutes.scrollHeight));
    await expect(marked).toHaveText(/Alpha/);
    await expect(marked).toBeInViewport({ ratio: 1 });
    expect(await scrolled()).toBeGreaterThan(0);

    // Back at the latest, the list follows it to its start.
    await page.getByRole('heading', { name: 'Juliett' }).evaluate((heading) => heading.scrollIntoView());
    await expect(marked).toHaveText(/Juliett/);
    await expect(marked).toBeInViewport({ ratio: 1 });
    await expect.poll(scrolled).toBe(0);
  });

  /** The button that opens the contents list where there is no room for it beside the minutes. */
  const contentsButton = (page: Page) => page.getByRole('button', { name: 'Contents', exact: true });
  const contentsDialog = (page: Page) => page.getByRole('dialog', { name: 'Contents', exact: true });

  test('the contents list is behind a button where there is no room for it beside the minutes', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await discuss(page, ['Alpha Item']);
    await goToLogTab(page);

    await page.setViewportSize({ width: 1024, height: 720 });
    await expect(contents(page)).toBeVisible();
    await expect(contentsButton(page)).toHaveCount(0);

    await page.setViewportSize({ width: 1023, height: 720 });
    const heading = page.getByRole('heading', { name: 'Alpha Item' });
    await expect(heading).toBeVisible();
    await expect(contents(page)).toHaveCount(0);

    // The minutes stay as they are behind it.
    const before = await heading.boundingBox();
    await contentsButton(page).click();
    await expect(contentsDialog(page).getByRole('link', { name: 'Alpha Item' })).toBeVisible();
    expect(await heading.boundingBox()).toEqual(before);

    // Widening the window puts the list back beside them, and leaves nothing over the page.
    await page.setViewportSize({ width: 1024, height: 720 });
    await expect(contentsDialog(page)).toHaveCount(0);
    await contents(page).getByRole('link', { name: 'Alpha Item' }).click();
    await expect(page).toHaveURL(/#log\/[^/]+$/);
  });

  test('on a phone, the contents list is in a sheet, whose links lead to each item', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
    await discuss(page, items);
    await goToLogTab(page);
    // Short enough that the list scrolls in the sheet.
    await page.setViewportSize({ width: 390, height: 480 });

    const sheet = contentsDialog(page);
    const link = (name: string) => sheet.getByRole('link', { name });
    /** Wait for the sheet to have slid into place, along the bottom edge of the screen. */
    const expectRisen = () =>
      expect
        .poll(async () => {
          const { x, y, width, height } = (await sheet.boundingBox())!;
          return [x, width, Math.round(y + height)];
        })
        .toEqual([0, 390, 480]);

    // From the keyboard, as a click doesn't give a button the focus in every browser.
    await contentsButton(page).press('Enter');
    await expectRisen();
    await expect(sheet.getByRole('link')).toHaveText(items.toReversed().map((item) => new RegExp(item)));
    await expect(sheet.locator('[aria-current="location"]')).toHaveText(/Hotel/);
    // Tall enough for a thumb.
    expect(Math.round((await link('Hotel').boundingBox())!.height)).toBeGreaterThanOrEqual(44);

    await swipe(page, sheet.getByRole('heading', { name: 'Contents' }), 100);
    await expect(sheet).toBeHidden();
    await expect(contentsButton(page)).toBeFocused();

    // Below the fold of the list as well as of the minutes.
    await contentsButton(page).click();
    await expectRisen();
    await expect(link('Bravo')).not.toBeInViewport();
    const section = page.getByRole('region', { name: /Bravo/ });
    await link('Bravo').click();
    await expect(sheet).toBeHidden();
    await expect(section.getByRole('heading')).toBeInViewport();
    await expect(section).toBeFocused();
    await expect(page).toHaveURL(/#log\/[^/]+$/);
  });

  test('a finished item on the Agenda links to its section of the Log', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 480 });
    const meetingId = await createMeeting(page);
    await goToAgendaTab(page);
    await discuss(page, ['Alpha Item', 'Bravo Item', 'Charlie Item', 'Delta Item']);
    await goToAgendaTab(page);

    // Not the current item.
    const links = page.getByRole('tabpanel', { name: 'Agenda' }).getByRole('link', { name: /^Log of/ });
    await expect(links).toHaveCount(3);

    const section = page.getByRole('region', { name: /Bravo Item/ });
    await page.getByRole('link', { name: 'Log of Bravo Item' }).click();
    await expect(page.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
    await expect(section.getByRole('heading')).toBeInViewport();
    await expect(section).toBeFocused();
    await expect(page).toHaveURL(/#log\/[^/]+$/);
    const { hash } = new URL(page.url());

    await page.goBack();
    await expect(page.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    // The link opens the Log there from outside the meeting too, once the log has loaded.
    await page.goto('/');
    await page.goto(`/meeting/${encodeURIComponent(meetingId)}${hash}`);
    await expect(section.getByRole('heading')).toBeInViewport();
    await expect(section).toBeFocused();
  });
});

test.describe('Printing the Log', () => {
  const logPanel = (page: Page) => page.getByRole('tabpanel', { name: 'Log' });
  const section = (page: Page, item: string) => logPanel(page).getByRole('region', { name: new RegExp(item) });

  /** Conclude a meeting whose Log is taller than the window, and open it. */
  async function concludeMeeting(page: Page) {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
    await page.setViewportSize({ width: 1280, height: 480 });
    await createMeeting(page, { title: 'TC39 111th plenary' });
    for (const item of items) await addAgendaItem(page, item, 'admin');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Left in the queue');
    for (const item of items) await advanceAgenda(page, `${item} is agreed`);
    await goToLogTab(page);
    await expect(section(page, 'Echo')).toBeAttached();
  }

  test("prints all of it, under the meeting's name, without the bars and buttons", async ({ page }) => {
    await concludeMeeting(page);
    const title = logPanel(page).getByRole('heading', { level: 1, name: 'TC39 111th plenary' });
    const notice = logPanel(page).getByText('This meeting has concluded.');
    await expect(notice).toBeVisible();
    await expect(title).toBeHidden();
    const controls = [
      page.getByRole('navigation', { name: 'Main navigation' }),
      page.getByRole('navigation', { name: 'Contents' }),
      page.getByRole('region', { name: 'Queue entry types' }),
      logPanel(page).getByRole('button', { name: 'Export' }),
      logPanel(page).getByRole('button', { name: 'Edit conclusion' }).first(),
    ];
    for (const control of controls) await expect(control).toBeVisible();

    await page.emulateMedia({ media: 'print' });
    await expect(title).toBeVisible();
    await expect(logPanel(page)).toContainText(/\d{4} · Times are in /);
    // The line below the title gives the dates instead.
    await expect(notice).toBeHidden();
    for (const control of controls) await expect(control).toBeHidden();

    // Only what is in the document's own height prints, so nothing may scroll within it.
    const { documentHeight, logBottom, windowHeight } = await page.evaluate(() => ({
      documentHeight: document.documentElement.scrollHeight,
      logBottom: document.getElementById('panel-log')!.getBoundingClientRect().bottom,
      windowHeight: window.innerHeight,
    }));
    expect(logBottom).toBeGreaterThan(windowHeight);
    expect(documentHeight).toBeGreaterThanOrEqual(Math.floor(logBottom));
    const clipped = await section(page, 'Echo').evaluate((el) => {
      const clipping: string[] = [];
      for (let box = el.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).overflowY !== 'visible') clipping.push(box.id || box.tagName);
      }
      return clipping;
    });
    expect(clipped).toEqual([]);
  });

  test('prints what would take a press to see, and the conclusion of an item whose editor is open', async ({
    page,
  }) => {
    await concludeMeeting(page);
    const alpha = section(page, 'Alpha');
    const remaining = alpha.locator('pre', { hasText: 'Left in the queue' });
    const field = alpha.getByRole('textbox', { name: 'Conclusion' });
    await alpha.getByRole('button', { name: 'Edit conclusion' }).click();
    await field.fill('Not saved yet');
    await expect(remaining).toBeHidden();

    await page.emulateMedia({ media: 'print' });
    await expect(remaining).toBeVisible();
    await expect(alpha.getByRole('button', { name: 'Copy queue' })).toBeHidden();
    await expect(field).toBeHidden();
    await expect(alpha.getByText('Alpha is agreed')).toBeVisible();

    // Back on the screen, the editor is as it was.
    await page.emulateMedia({ media: 'screen' });
    await expect(field).toHaveValue('Not saved yet');
    await expect(alpha.getByText('Alpha is agreed')).toBeHidden();
    await expect(remaining).toBeHidden();
  });

  // How the browser cuts a page up, and so any blank pages, is left out of emulated print.
  test('prints the same pages whether or not the window has room for a contents list', async ({
    browserName,
    page,
  }) => {
    test.skip(browserName !== 'chromium', 'Playwright prints only with Chromium');
    const contents = page.getByRole('navigation', { name: 'Contents' });
    /** How many pages the open tab prints from a window this wide. */
    const pagesFrom = async (width: number) => {
      await page.setViewportSize({ width, height: 480 });
      await expect(contents).toBeVisible({ visible: width >= 1024 });
      const pdf = await page.pdf({ format: 'A4' });
      return pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
    };

    await concludeMeeting(page);
    const logPages = await pagesFrom(800);
    expect(logPages).toBeLessThanOrEqual(2);
    expect(await pagesFrom(1280)).toBe(logPages);

    // The Agenda's items are long enough to wrap in the width of its contents list.
    await createMeeting(page);
    const session = (name: string) => [
      { type: 'session', name, capacity: 120 },
      ...Array.from({ length: 6 }, (_, i) => ({
        type: 'topic',
        name: `${name}, proposal ${i + 1}: an update on the questions that were raised at the last meeting`,
        duration: 20,
      })),
    ];
    await importAgenda(page, [...session('Morning'), ...session('Afternoon')]);
    const agendaPages = await pagesFrom(800);
    expect(await pagesFrom(1280)).toBe(agendaPages);
  });

  test('prints in the light palette, whatever the theme', async ({ page }) => {
    await concludeMeeting(page);
    const colours = () =>
      section(page, 'Alpha').evaluate((el) => {
        const pageStyle = getComputedStyle(document.getElementById('root')!);
        return [getComputedStyle(el.querySelector('h3')!).color, pageStyle.backgroundColor];
      });
    const setDark = (dark: boolean) =>
      page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), dark);

    await setDark(false);
    const light = await colours();
    await setDark(true);
    expect(await colours()).not.toEqual(light);
    await page.emulateMedia({ media: 'print' });
    const dark = await colours();
    await setDark(false);
    expect(dark).toEqual(await colours());
  });
});

test.describe('The place of whoever is part-way down the Log', () => {
  const logPanel = (page: Page) => page.getByRole('tabpanel', { name: 'Log' });
  const itemHeadings = (page: Page) => logPanel(page).getByRole('heading', { level: 3 });
  const section = (page: Page, item: string) => logPanel(page).getByRole('region', { name: new RegExp(item) });

  test('keeps it as the meeting moves on', async ({ browser, page }) => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'];
    const meetingId = await createMeeting(page);
    for (const item of items) await addAgendaItem(page, item);
    await startMeeting(page);
    for (const item of items.slice(0, -2)) await advanceAgenda(page, `${item} is agreed`);

    const { page: reader, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await reader.setViewportSize({ width: 1280, height: 400 });
      await goToLogTab(reader);
      // The end of what is being discussed, Echo, is still in view above what they are reading.
      await section(reader, 'Echo').evaluate((el) => {
        const scroller = el.closest('[data-tab-scroller]')!;
        scroller.scrollTop += el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - 30;
      });
      const delta = () => itemHeadings(reader).filter({ hasText: 'Delta' }).boundingBox();
      const before = (await delta())!.y;

      await advanceAgenda(page, 'Echo is agreed');
      await expect(itemHeadings(reader).first()).toContainText('Foxtrot');
      await expect(section(reader, 'Echo')).toContainText('Echo is agreed');
      await expect.poll(async () => Math.abs((await delta())!.y - before)).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
    }
  });

  test('keeps it as the contents list comes and goes with the width of the window, and as the meeting then moves on', async ({
    browser,
    page,
  }) => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India'];
    const meetingId = await createMeeting(page);
    for (const item of items) await addAgendaItem(page, item);
    await startMeeting(page);
    for (const item of items.slice(0, -3)) await advanceAgenda(page, `${item} is agreed`);

    const { page: reader, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await reader.setViewportSize({ width: 1280, height: 400 });
      await goToLogTab(reader);
      const list = logPanel(reader).getByRole('navigation', { name: 'Contents' });
      await expect(list).toBeVisible();
      const delta = () => itemHeadings(reader).filter({ hasText: 'Delta' }).boundingBox();
      const expectStillAt = async (place: number) => {
        await drawn(reader);
        expect(Math.abs((await delta())!.y - place)).toBeLessThanOrEqual(1);
      };

      // The sections are as tall at either width, so nothing need move. The
      // reader scrolls only before each, as scrolling afterwards can hide the fault.
      for (const [width, lists, next] of [
        [900, 0, 'Hotel'],
        [1280, 1, 'India'],
      ] as const) {
        await section(reader, 'Echo').evaluate((el) => {
          const scroller = el.closest('[data-tab-scroller]')!;
          scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 30;
        });
        await drawn(reader);
        const place = (await delta())!.y;
        await reader.setViewportSize({ width, height: 400 });
        await expect(list).toHaveCount(lists);
        await expectStillAt(place);

        await advanceAgenda(page, 'Agreed');
        await expect(itemHeadings(reader).first()).toContainText(next);
        await expectStillAt(place);
      }
    } finally {
      await context.close();
    }
  });

  test('keeps it as a session is moved', async ({ browser, page }) => {
    const [morning, afternoon] = [
      ['Alpha', 'Bravo', 'Charlie', 'Delta'],
      ['Echo', 'Foxtrot', 'Golf', 'Hotel'],
    ];
    const meetingId = await createMeeting(page);
    await goToAgendaTab(page);
    await addSession(page, 'Morning', 60);
    for (const item of morning) await addAgendaItem(page, item);
    await addSession(page, 'Afternoon', 60);
    for (const item of afternoon) await addAgendaItem(page, item);
    await startMeeting(page);
    for (const item of morning) await advanceAgenda(page, `${item} is agreed`);
    await resumeMeeting(page);
    for (const item of afternoon.slice(0, -1)) await advanceAgenda(page, `${item} is agreed`);

    const { page: reader, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await reader.setViewportSize({ width: 1280, height: 400 });
      await goToLogTab(reader);
      // They are reading the latest item of the morning, below its heading.
      await section(reader, 'Delta').evaluate((el) => el.scrollIntoView());
      const heading = logPanel(reader).getByRole('heading', { name: 'Morning', level: 2 });
      await expect(heading).toBeInViewport();
      const delta = () => itemHeadings(reader).filter({ hasText: 'Delta' }).boundingBox();
      const before = (await delta())!.y;

      // The morning now has the first 2 items of the afternoon too, which come
      // between that heading and what they are reading.
      await goToAgendaTab(page);
      await chooseMenuAction(page, 'Actions for session Afternoon', 'Move to…');
      const dialog = page.getByRole('dialog', { name: /^Move / });
      await dialog.getByLabel('Position').selectOption({ label: 'After “Foxtrot”' });
      await dialog.getByRole('button', { name: 'Move' }).click();

      await expect(logPanel(reader).getByRole('heading')).toHaveText(
        ['Afternoon', 'Hotel', 'Golf', 'Morning', 'Foxtrot', 'Echo', ...morning.toReversed()].map(
          (name) => new RegExp(name),
        ),
      );
      // That moves only by as much as the heading above it took up more room
      // than the rule there now.
      await expect.poll(async () => Math.abs((await delta())!.y - before)).toBeLessThan(40);
    } finally {
      await context.close();
    }
  });
});

test.describe('The Log once the meeting has concluded', () => {
  const logPanel = (page: Page) => page.getByRole('tabpanel', { name: 'Log' });
  const itemHeadings = (page: Page) => logPanel(page).getByRole('heading', { level: 3 });
  const section = (page: Page, item: string) => logPanel(page).getByRole('region', { name: new RegExp(item) });
  const openTab = (page: Page) => page.getByRole('tab', { selected: true });

  test("the meeting's link opens its minutes, from the first item to the last", async ({ browser, page }) => {
    const meetingId = await createMeeting(page);
    await addAgendaItem(page, 'Alpha Item', 'admin');
    await addAgendaItem(page, 'Bravo Item', 'admin');
    await startMeeting(page);
    await advanceAgenda(page, 'Agreed');

    // Bob has the meeting open as it concludes, so he stays on the tab he is on.
    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    const carol = await browser.newContext();
    try {
      await expect(openTab(bob.page)).toHaveText('Queue');
      await advanceAgenda(page);
      await expect(bob.page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
      await expect(openTab(bob.page)).toHaveText('Queue');

      // Carol opens it afterwards.
      const later = await carol.newPage();
      await openMeeting(later, meetingId);
      await expect(openTab(later)).toHaveText('Log');
      await expect(itemHeadings(later)).toHaveText([/Alpha Item/, /Bravo Item/]);
      await expect(later.getByRole('navigation', { name: 'Contents' }).getByRole('link')).toHaveText([
        /Alpha Item/,
        /Bravo Item/,
      ]);
      await expect(logPanel(later)).toContainText(
        /This meeting has concluded\. It ran (on|from) .+\. It will be deleted on \w+, \w+ \d+(, \d{4})?\./,
      );

      // Her browser's Back button returns there, and a link to another tab still opens that.
      await goToAgendaTab(later);
      await later.goBack();
      await expect(openTab(later)).toHaveText('Log');
      await later.goto('/');
      await later.goto(`/meeting/${encodeURIComponent(meetingId)}#queue`);
      await expect(openTab(later)).toHaveText('Queue');
    } finally {
      await bob.context.close();
      await carol.close();
    }
  });

  test('its times have dates for whoever it took more than 1 day, and not for the others', async ({
    browser,
    page,
  }) => {
    const meetingId = await createMeeting(page);
    await addAgendaItem(page, 'Alpha Item', 'admin');
    await addAgendaItem(page, 'Bravo Item', 'admin');
    await startMeeting(page);
    await advanceAgenda(page);
    await advanceAgenda(page);

    // When each item ran, in place of the moments that this test took.
    const ran = {
      'Alpha Item': { started: '2026-12-08T14:00:00Z', finished: '2026-12-08T14:40:00Z' },
      'Bravo Item': { started: '2026-12-08T14:40:00Z', finished: '2026-12-08T15:20:00Z' },
    };
    /** Open the Log on a narrow phone in the given time zone, and pass what it gives as each item's times. */
    async function timesIn(timezoneId: string, expectTimes: (alpha: string[], bravo: string[]) => void) {
      const context = await browser.newContext({
        timezoneId,
        locale: 'en-US',
        viewport: { width: 320, height: 700 },
      });
      try {
        await blockOtherSites(context);
        const reader = await context.newPage();
        await reader.route(`**/api/meetings/${meetingId}/log`, async (route) => {
          const response = await route.fetch();
          const log: { type: string; itemName: keyof typeof ran; timestamp: string }[] = await response.json();
          for (const entry of log) {
            if (entry.type === 'agenda-item-started') entry.timestamp = ran[entry.itemName].started;
            if (entry.type === 'agenda-item-finished') entry.timestamp = ran[entry.itemName].finished;
          }
          await route.fulfill({ response, json: log });
        });
        await openMeeting(reader, meetingId);
        await expect(itemHeadings(reader)).toHaveText([/Alpha Item/, /Bravo Item/]);
        // Measured in 1 evaluate, as Firefox can crash on a query after evaluateAll.
        const { alpha, bravo, overflow } = await logPanel(reader).evaluate((panel) => {
          const sectionOf = (item: string) =>
            [...panel.querySelectorAll('section')].find((el) => el.querySelector('h3')?.textContent?.includes(item))!;
          const times = (item: string) => [...sectionOf(item).querySelectorAll('time')].map((time) => time.textContent);
          const wrapped = sectionOf('Bravo Item');
          return {
            alpha: times('Alpha Item'),
            bravo: times('Bravo Item'),
            overflow: wrapped.scrollWidth - wrapped.clientWidth,
          };
        });
        expectTimes(alpha, bravo);
        // A line with 2 dates is too long for the screen, so it wraps.
        expect(overflow).toBe(0);
      } finally {
        await context.close();
      }
    }

    // Engines punctuate differently, and the year shows once it is no longer 2026.
    await timesIn('America/New_York', (alpha, bravo) => {
      expect(alpha).toEqual([expect.stringMatching(/^0?9:00\sAM$/), expect.stringMatching(/^0?9:40\sAM$/)]);
      expect(bravo).toEqual([expect.stringMatching(/^0?9:40\sAM$/), expect.stringMatching(/^10:20\sAM$/)]);
    });
    // In Tokyo, the second item ran past midnight.
    await timesIn('Asia/Tokyo', (alpha, bravo) => {
      expect(alpha).toEqual([
        expect.stringMatching(/^Tue\b.*\bDec 8\b.*\b11:00\sPM$/),
        expect.stringMatching(/^11:40\sPM$/),
      ]);
      expect(bravo).toEqual([
        expect.stringMatching(/^Tue\b.*\bDec 8\b.*\b11:40\sPM$/),
        expect.stringMatching(/^Wed\b.*\bDec 9\b.*\b12:20\sAM$/),
      ]);
    });
  });

  test('whoever is part-way down it keeps their place as it turns round', async ({ browser, page }) => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
    const meetingId = await createMeeting(page);
    // A test that opens 4 windows has little time to spare, and importing items
    // is much quicker than adding them in the form. Only the form gives Delta to
    // Bob's own account, though, which lets him edit its conclusion.
    const delta = items.indexOf('Delta');
    const importItems = (names: string[]) =>
      importAgenda(
        page,
        names.map((name) => ({ type: 'topic', name, presenters: ['admin', 'bob'] })),
      );
    await importItems(items.slice(0, delta));
    await expect(agendaRows(page)).toHaveCount(delta);
    await addAgendaItem(page, 'Delta', ['admin', 'bob']);
    await importItems(items.slice(delta + 1));
    await expect(agendaRows(page)).toHaveCount(items.length);
    await startMeeting(page);
    for (const item of items.slice(0, -1)) await advanceAgenda(page, `${item} is agreed`);

    const bob = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    const carol = await openSecondContext(browser, meetingId, { asUser: 'carol' });
    const dave = await openSecondContext(browser, meetingId, { asUser: 'dave' });
    /** How far down the window the item's section starts. */
    const placeOf = (viewer: Page, item: string) =>
      section(viewer, item).evaluate((el) => el.getBoundingClientRect().top);
    /**
     * Expect the item's section to have stayed at `top` as the Log turned round,
     * give or take a pixel, as Safari drops the fraction of a scroll position.
     */
    const expectInPlace = (viewer: Page, item: string, top: number) =>
      expect.poll(async () => Math.abs((await placeOf(viewer, item)) - top)).toBeLessThanOrEqual(1);
    try {
      for (const { page: viewer } of [bob, carol, dave]) {
        await viewer.setViewportSize({ width: 1280, height: 480 });
        await goToLogTab(viewer);
        await expect(itemHeadings(viewer)).toHaveText(items.toReversed().map((item) => new RegExp(item)));
      }

      // Bob is writing a conclusion, Carol is reading, and Dave is at the top.
      await section(bob.page, 'Delta').getByRole('button', { name: 'Edit conclusion' }).click();
      const field = section(bob.page, 'Delta').getByRole('textbox', { name: 'Conclusion' });
      await field.fill('Delta needs more work');
      await section(carol.page, 'Echo').evaluate((el) => el.scrollIntoView());
      const written = await placeOf(bob.page, 'Delta');
      const read = await placeOf(carol.page, 'Echo');

      await advanceAgenda(page);
      for (const { page: viewer } of [bob, carol, dave]) {
        await expect(itemHeadings(viewer)).toHaveText(items.map((item) => new RegExp(item)));
      }
      await expectInPlace(bob.page, 'Delta', written);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('Delta needs more work');
      await expectInPlace(carol.page, 'Echo', read);
      await expect(dave.page.getByText('This meeting has concluded.')).toBeInViewport();

      // Once it has an item to resume with, the meeting is no longer over, which
      // turns the Log back.
      const readNext = await placeOf(carol.page, 'Echo');
      await goToAgendaTab(page);
      await addAgendaItem(page, 'India', 'admin');
      await expect(itemHeadings(carol.page)).toHaveText(items.toReversed().map((item) => new RegExp(item)));
      await expectInPlace(carol.page, 'Echo', readNext);

      await resumeMeeting(page);
      await expect(itemHeadings(carol.page)).toHaveText(
        ['India', ...items.toReversed()].map((item) => new RegExp(item)),
      );
      await expect(dave.page.getByRole('heading', { name: 'India' })).toBeInViewport();
    } finally {
      for (const { context } of [bob, carol, dave]) await context.close();
    }
  });

  test('whoever has scrolled away from the conclusion that they are writing keeps their place as it turns round', async ({
    browser,
    page,
  }) => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
    const meetingId = await createMeeting(page);
    for (const item of items) await addAgendaItem(page, item, ['admin', 'bob']);
    await startMeeting(page);
    for (const item of items.slice(0, -1)) await advanceAgenda(page, `${item} is agreed`);

    const { page: writer, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await writer.setViewportSize({ width: 1280, height: 480 });
      await goToLogTab(writer);
      await section(writer, 'Bravo').getByRole('button', { name: 'Edit conclusion' }).click();
      const field = section(writer, 'Bravo').getByRole('textbox', { name: 'Conclusion' });
      await field.fill('Bravo needs more work');
      await section(writer, 'Foxtrot').evaluate((el) => el.scrollIntoView());
      await expect(field).not.toBeInViewport();
      const foxtrot = async () => (await section(writer, 'Foxtrot').boundingBox())!.y;
      const before = await foxtrot();

      await advanceAgenda(page);
      await expect(itemHeadings(writer)).toHaveText(items.map((item) => new RegExp(item)));
      await drawn(writer);
      expect(Math.abs((await foxtrot()) - before)).toBeLessThanOrEqual(1);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('Bravo needs more work');
    } finally {
      await context.close();
    }
  });

  test('the conclusion being written in the sheet on a phone keeps its place as it turns round', async ({
    browser,
    page,
  }) => {
    const items = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'];
    const meetingId = await createMeeting(page);
    for (const item of items) await addAgendaItem(page, item, ['admin', 'bob']);
    await startMeeting(page);
    for (const item of items.slice(0, -1)) await advanceAgenda(page, `${item} is agreed`);

    const { page: phone, context } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
    try {
      await phone.setViewportSize({ width: 390, height: 480 });
      await goToLogTab(phone);
      await expect(itemHeadings(phone)).toHaveText(items.toReversed().map((item) => new RegExp(item)));

      // What he writes about isn't the section at the top of the screen.
      await section(phone, 'Delta').evaluate((el) => el.scrollIntoView());
      await section(phone, 'Charlie').getByRole('button', { name: 'Edit conclusion' }).click();
      await expect(phone.getByRole('dialog', { name: 'Conclusion' })).toBeVisible();
      const charlie = () => section(phone, 'Charlie').evaluate((el) => el.getBoundingClientRect().top);
      const before = await charlie();

      await advanceAgenda(page);
      await expect(itemHeadings(phone)).toHaveText(items.map((item) => new RegExp(item)));
      await expect.poll(async () => Math.abs((await charlie()) - before)).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
    }
  });
});
