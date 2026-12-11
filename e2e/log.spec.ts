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
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'First Item', 'admin');
    await startMeeting(page);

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

    // Advance to the second agenda item; wait for the scoped agenda region
    // (not just any occurrence of the text) to confirm state has propagated
    await advanceAgenda(page);
    await expect(queueSection(page, 'Agenda Item')).toContainText('Beta Item');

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

    // Advance to second item; scope the wait to the queue's agenda region
    await advanceAgenda(page);
    await expect(queueSection(page, 'Agenda Item')).toContainText('Group Two');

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
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Discussion Item', 'admin');
    await startMeeting(page);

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
    await addQueueEntry(page, 'New Topic', "Bob's topic");
    // Advance Bob to the floor so his speaking-time accumulates.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText("Bob's topic");

    // Leave a remaining entry in the queue so the disclosure renders.
    await switchUser(page, 'carol');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Carol unsaid');

    // Advance the agenda — the previous item should be Finished with the
    // remaining-queue disclosure populated.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await advanceAgenda(page);
    await expect(queueSection(page, 'Agenda Item')).toContainText('Second');

    await goToLogTab(page);
    const logPanel = page.getByRole('tabpanel', { name: 'Log' });
    const first = logPanel.getByRole('region', { name: /First/ });
    await expect(first.getByRole('listitem').filter({ hasText: "Bob's topic" })).toContainText('Bob');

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
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Many speakers', 'admin');
    await startMeeting(page);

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
    await createMeeting(page);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Item with interruption', 'admin');
    await startMeeting(page);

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
    await addAgendaItem(page, 'Export item', 'admin');
    await startMeeting(page);

    // Get bob to attend (count as participant) without speaking.
    await switchUser(page, 'bob');
    await goToQueueTab(page);

    // Back to admin, who speaks the topic.
    await switchUser(page, 'admin');
    await goToQueueTab(page);
    await addQueueEntry(page, 'New Topic', 'Admin speaks');
    await page.getByRole('button', { name: 'Next Speaker' }).click();
    await expect(queueSection(page, 'Speaking')).toContainText('Admin speaks');
    // Advance past so the topic finalises with a duration.
    await page.getByRole('button', { name: 'Next Speaker' }).click();

    await goToLogTab(page);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    const content = await readDownloadedFile(await downloadPromise);

    // Markdown structure: agenda heading, topic list, participants table.
    expect(content).toContain('# Meeting Log');
    expect(content).toContain('## Export item');
    expect(content).toContain('**New Topic:** Admin speaks');
    expect(content).toContain('## Participants');
    expect(content).toMatch(/\|\s*Speaker\s*\|\s*Time\s*\|/);
    // Both attendees appear in the participants table — bob with 0s.
    expect(content).toContain('@admin');
    expect(content).toContain('@bob');
    // Admin has a non-zero duration, so should sort before bob (0s) in the
    // table. We locate the two rows and assert admin appears first.
    const tableMatch = content.split('## Participants')[1] ?? '';
    const adminIndex = tableMatch.indexOf('@admin');
    const bobIndex = tableMatch.indexOf('@bob');
    expect(adminIndex).toBeGreaterThan(-1);
    expect(bobIndex).toBeGreaterThan(adminIndex);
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
    for (const item of items.slice(1)) {
      await advanceAgenda(page);
      await expect(queueSection(page, 'Agenda Item')).toContainText(item);
    }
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
    await expect(queueSection(page, 'Agenda Item')).toContainText('Bravo Item');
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
