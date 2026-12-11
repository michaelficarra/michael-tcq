import { test, expect, type Page } from './fixtures.js';
import {
  addSession,
  createMeeting,
  goToAgendaTab,
  goToQueueTab,
  goToLogTab,
  addAgendaItem,
  startMeeting,
  addQueueEntry,
  advanceAgenda,
  queueSection,
  switchUser,
  readDownloadedFile,
  createStartedMeeting,
} from './helpers.js';

test.describe('Log Tab', () => {
  test('shows empty state before meeting starts', async ({ page }) => {
    await createMeeting(page);
    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();
    await expect(logPanel.getByText('No events yet')).toBeVisible();
  });

  test('notes when the meeting started', async ({ page }) => {
    await createStartedMeeting(page);

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel).toBeVisible();
    await expect(
      logPanel.getByText(/Meeting started at \d{1,2}:\d{2}.* on (Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day/),
    ).toBeVisible();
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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('My important topic');

    // Advance past this speaker to finalise the topic
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByText('Nobody speaking yet')).toBeVisible();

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
    await expect(page.getByText(/^No events yet/)).toBeVisible();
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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Exported topic');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByText('Nobody speaking yet')).toBeVisible();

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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Solo topic');
    // Advance past the speaker to finalise the topic.
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByText('Nobody speaking yet')).toBeVisible();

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
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Discussion topic');

    // Reply queued under the topic — same chair adds it for simplicity.
    await addQueueEntry(page, 'Reply', 'A reply');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('A reply');

    // Clear current speaker so the topic finalises in the log.
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(page.getByText('Nobody speaking yet')).toBeVisible();

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const topic = logPanel.getByRole('listitem').filter({ hasText: 'Discussion topic' });
    await expect(topic.getByRole('list').getByText('A reply')).toBeVisible();
    await expect(topic.getByRole('list')).toContainText('Reply:');
  });

  test('Point of Order entries are excluded from the log', async ({ page }) => {
    await createStartedMeeting(page);

    // First a normal topic so we have something to interrupt.
    await addQueueEntry(page, 'New Topic', 'Normal topic');
    const nextSpeaker = page.getByRole('button', { name: 'Next Speaker' });
    await expect(nextSpeaker).toBeEnabled();
    await nextSpeaker.click();
    await expect(queueSection(page, 'Speaking')).toContainText('Normal topic');

    // Now a Point of Order — it goes to the head of the queue.
    await addQueueEntry(page, 'Point of Order', 'Procedural interruption');
    await expect(nextSpeaker).toBeEnabled();
    await nextSpeaker.click();
    await expect(queueSection(page, 'Speaking')).toContainText('Procedural interruption');

    // Advance past the POO speaker — waiting for the button to settle between
    // clicks so debounce/cooldown doesn't intermittently disable it.
    await expect(nextSpeaker).toBeEnabled();
    await nextSpeaker.click();
    await expect(queueSection(page, 'Speaking')).not.toContainText('Procedural interruption');

    // Concluding the meeting logs whatever is yet to be logged about the item,
    // and then its conclusion.
    await advanceAgenda(page, 'Nothing more to say');
    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    await expect(logPanel.getByText('Nothing more to say')).toBeVisible();
    await expect(logPanel.getByText('Normal topic')).toBeVisible();
    // The Point of Order entry text must NOT appear in the log.
    await expect(logPanel.getByText('Procedural interruption')).not.toBeVisible();
  });

  test('Export markdown includes a participants table sorted by speaking time descending', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    // With no presenter, nobody speaks as the item starts.
    await addAgendaItem(page, 'Export item');
    await startMeeting(page);
    await addQueueEntry(page, 'New Topic', 'Admin speaks');
    await switchUser(page, 'bob');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Bob speaks');

    // Admin, who joined first, speaks briefly, and then Bob for longer, so
    // that the order of the table is neither that of joining nor of names.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    const speaking = queueSection(page, 'Speaking');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(speaking).toContainText('Admin speaks');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(speaking).toContainText('Bob speaks');
    await expect(speaking).toContainText(/0:0[2-9]/, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Next Speaker' }).click();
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
    await expect(queueSection(page, 'Agenda Item')).toContainText('Second RT Item');

    await goToLogTab(page);
    await expect(logPanel).toBeVisible();
    await expect(logPanel.getByRole('heading', { name: 'Second RT Item' })).toBeVisible();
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

  test('the contents list shows only where there is room beside the minutes', async ({ page }) => {
    await createMeeting(page);
    await goToAgendaTab(page);
    await discuss(page, ['Alpha Item']);
    await goToLogTab(page);

    await page.setViewportSize({ width: 1024, height: 720 });
    await expect(contents(page)).toBeVisible();
    await page.setViewportSize({ width: 1023, height: 720 });
    await expect(page.getByRole('heading', { name: 'Alpha Item' })).toBeVisible();
    await expect(contents(page)).toHaveCount(0);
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
