/**
 * The pause at the end of a session: the meeting stops by itself once a chair
 * concludes the session's last item, and waits for a chair to resume it.
 */

import { test, expect, type Page } from './fixtures.js';
import {
  addAgendaItem,
  addSession,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseMenuAction,
  createMeeting,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  openSecondContext,
  pointsOfOrder,
  queueSection,
  raisePointOfOrder,
  resumeMeeting,
  startMeeting,
} from './helpers.js';

const pausedCard = (page: Page) => page.getByRole('region', { name: 'This meeting is paused' });

/**
 * The rows of the Agenda tab's list, the line where the meeting is paused
 * included, by what they are.
 *
 * It reads them in one `evaluate` on the list, not `evaluateAll` on its rows,
 * after which the next query crashes the page in Playwright's Firefox.
 */
const agendaOutline = (page: Page) =>
  page
    .getByRole('list', { name: 'Agenda items' })
    .evaluate((list) =>
      [...list.children].map(
        (row) => row.textContent?.match(/Morning|Afternoon|Alpha|Bravo|Charlie|Paused since/)?.[0],
      ),
    );

/** A meeting with 2 sessions, on the last item of the first. Returns its ID. */
async function createMeetingBeforeLunch(page: Page): Promise<string> {
  const meetingId = await createMeeting(page);
  await goToAgendaTab(page);
  await addSession(page, 'Morning', 60);
  await addAgendaItem(page, 'Alpha');
  await addSession(page, 'Afternoon', 60);
  await addAgendaItem(page, 'Bravo', 'bob', 20);
  await addAgendaItem(page, 'Charlie');
  await startMeeting(page);
  return meetingId;
}

test('concluding a session pauses the meeting for everyone, until a chair resumes it', async ({ browser, page }) => {
  const meetingId = await createMeetingBeforeLunch(page);
  const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
  const bob = second.page;
  try {
    await goToQueueTab(bob);

    // The button says what the step does, and so does its dialog.
    await chairDock(page).getByRole('button', { name: 'Conclude session' }).click();
    const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
    await expect(dialog.getByRole('heading', { name: 'Conclude session' })).toBeVisible();
    await expect(dialog.getByRole('term')).toHaveText(['Ending', 'Next']);
    await expect(dialog.getByRole('definition').last().locator('> *').first()).toHaveText('End of session');
    await expect(dialog).toContainText('The meeting will pause until you resume it.');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();
    await advanceAgenda(page, 'Agreed');

    // Everyone sees what ended, and what comes next.
    await expect(pausedCard(page)).toContainText(/Morning ended at .+\. Resume when you’re ready\./);
    await expect(pausedCard(bob)).toContainText(/Morning ended at .+\. A chair will resume the meeting\./);
    await expect(pausedCard(bob).getByRole('heading', { name: 'Next up · Afternoon' })).toBeVisible();
    await expect(pausedCard(bob)).toContainText('Bravo');
    await expect(chairDock(page).getByRole('button')).toHaveText(['Resume Meeting']);
    await expect(chairDock(bob)).toHaveCount(0);

    // Nobody can queue, but points of order still work.
    await expect(bob.getByText('Until the meeting resumes, you can only raise a Point of Order.')).toBeVisible();
    await expect(bob.getByRole('button', { name: /New Topic/ })).toHaveCount(0);
    await raisePointOfOrder(bob, 'No sound in the room');
    await expect(pointsOfOrder(page)).toContainText('No sound in the room');

    await resumeMeeting(page);
    await expect(queueSection(bob, 'Agenda Item')).toContainText('Bravo');
    await expect(pausedCard(bob)).toHaveCount(0);
    // The item, and its presenter's turn, start from nothing.
    await expect(queueSection(bob, 'You’re speaking')).toContainText(/0:0\d/);
  } finally {
    await second.context.close();
  }
});

test('a chair can prolong a session that was about to end with a later item', async ({ page }) => {
  await createMeetingBeforeLunch(page);
  await chairDock(page).getByRole('button', { name: 'Conclude session' }).click();
  const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
  const next = dialog.getByRole('definition').last().locator('> *').first();
  const list = dialog.getByRole('combobox', { name: 'Change what comes next' });
  await expect(next).toHaveText('End of session');
  // Everything to come is on offer, the next session's first item included.
  await expect(list.locator('option')).toHaveText(['End of session', '2. Bravo · 20m', '3. Charlie']);
  await list.selectOption({ label: '3. Charlie' });
  await expect(dialog.getByRole('heading', { name: 'Next Agenda Item' })).toBeVisible();
  await expect(dialog.getByRole('term')).toHaveText(['Ending', 'Starting']);
  await expect(next).toHaveText('Charlie');
  await expect(dialog).not.toContainText('The meeting will pause');

  // It can still end instead.
  await list.selectOption({ label: 'End of session' });
  await expect(dialog.getByRole('button', { name: 'Conclude session' })).toBeVisible();
  await list.selectOption({ label: '3. Charlie' });
  await dialog.getByRole('button', { name: 'Advance' }).click();
  await expect(queueSection(page, 'Agenda Item')).toContainText('Charlie');
  await expect(pausedCard(page)).toHaveCount(0);

  // The session goes on with it, and ends after it.
  await goToAgendaTab(page);
  await expect.poll(() => agendaOutline(page)).toEqual(['Morning', 'Alpha', 'Charlie', 'Afternoon', 'Bravo']);
  await expect(chairDock(page).getByRole('button', { name: 'Conclude session' })).toBeVisible();
});

test('the agenda shows where the meeting paused, even as the item that ended is put off until later', async ({
  browser,
  page,
}) => {
  const meetingId = await createMeetingBeforeLunch(page);
  const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
  const bob = second.page;
  try {
    await goToAgendaTab(page);
    await goToAgendaTab(bob);
    await advanceAgenda(page, 'To be continued');
    for (const tab of [page, bob]) {
      await expect
        .poll(() => agendaOutline(tab))
        .toEqual(['Morning', 'Alpha', 'Paused since', 'Afternoon', 'Bravo', 'Charlie']);
    }

    await chooseMenuAction(page, 'Actions for Alpha', 'Move to…');
    const move = page.getByRole('dialog', { name: 'Move Alpha' });
    await move.getByLabel('Position').selectOption({ label: 'After 3. Charlie' });
    await move.getByRole('button', { name: 'Move' }).click();
    const rearranged = ['Morning', 'Paused since', 'Afternoon', 'Bravo', 'Charlie', 'Alpha'];
    for (const tab of [page, bob]) await expect.poll(() => agendaOutline(tab)).toEqual(rearranged);
    // It is kept, as the rest of the meeting is.
    await bob.reload();
    await expect.poll(() => agendaOutline(bob)).toEqual(rearranged);

    await resumeMeeting(page);
    const current = agendaRows(bob).filter({ has: bob.getByText('Now', { exact: true }) });
    await expect(current).toContainText('Bravo');
    await expect(bob.getByText(/^Paused since/)).toHaveCount(0);

    // What was put off comes round again, as the agenda's last item.
    await advanceAgenda(page);
    await advanceAgenda(page);
    await expect(current).toContainText('Alpha');
    await expect(chairDock(page).getByRole('button', { name: 'Conclude meeting' })).toBeVisible();

    // The log has the items alone.
    await goToLogTab(page);
    await expect(page.getByRole('region', { name: /Bravo/ })).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Log' })).not.toContainText(/paused/i);
  } finally {
    await second.context.close();
  }
});

test('a chair can choose during the pause what the meeting resumes with', async ({ page }) => {
  await createMeetingBeforeLunch(page);
  await goToAgendaTab(page);
  await advanceAgenda(page);
  await chooseMenuAction(page, 'Actions for Charlie', 'Move to…');
  const move = page.getByRole('dialog', { name: 'Move Charlie' });
  await expect(
    move.getByRole('radio', { name: 'Next After session Afternoon, when the meeting resumes' }),
  ).toBeChecked();
  await move.getByRole('button', { name: 'Move' }).click();
  await expect
    .poll(() => agendaOutline(page))
    .toEqual(['Morning', 'Alpha', 'Paused since', 'Afternoon', 'Charlie', 'Bravo']);

  await resumeMeeting(page);
  await expect(agendaRows(page).filter({ has: page.getByText('Now', { exact: true }) })).toContainText('Charlie');
});

test('a paused meeting with nothing left on its agenda can be concluded', async ({ page }) => {
  await createMeetingBeforeLunch(page);
  await goToAgendaTab(page);
  await advanceAgenda(page);
  for (const name of ['Bravo', 'Charlie']) {
    await chooseMenuAction(page, `Actions for ${name}`, 'Delete…');
    await page.getByRole('dialog', { name: 'Delete Agenda Item' }).getByRole('button', { name: 'Delete' }).click();
    await expect(agendaRows(page).filter({ hasText: name })).toHaveCount(0);
  }

  await goToQueueTab(page);
  await expect(pausedCard(page)).toContainText('There’s nothing left on the agenda.');
  await chairDock(page).getByRole('button', { name: 'Conclude meeting' }).click();
  await expect(page.getByRole('region', { name: 'This meeting has concluded' })).toBeVisible();
  await expect(chairDock(page)).toHaveCount(0);
});
