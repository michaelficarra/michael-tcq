/**
 * Coming back to an agenda item later: the offer in the dialog that ends it, the
 * queue that is saved with its continuation and restored once that is reached,
 * the editor of a saved queue, and restoring one from the Log.
 */

import { test, expect, type Locator, type Page } from './fixtures.js';
import {
  addAgendaItem,
  addChair,
  addQueueEntry,
  addSession,
  advanceAgenda,
  agendaRows,
  chairDock,
  chooseMenuAction,
  createMeeting,
  expectDismissed,
  goToAgendaTab,
  goToLogTab,
  goToQueueTab,
  openSecondContext,
  queueSection,
  resumeMeeting,
  startMeeting,
} from './helpers.js';

/** The queue's entries, in order, without the current speaker. */
const queued = (page: Page) => page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem');

const advanceDialog = (page: Page) => page.getByRole('dialog', { name: 'Confirm agenda advancement' });
const addContinuation = (dialog: Locator) => dialog.getByRole('button', { name: 'Add continuation…' }).click();
const savedQueueDialog = (page: Page) => page.getByRole('dialog', { name: /^(Add|Edit) saved queue$/ });

/** A started meeting on the first of 2 items, with no sessions and nothing queued. Returns its ID. */
async function createMeetingOf2(page: Page): Promise<string> {
  const meetingId = await createMeeting(page);
  await goToAgendaTab(page);
  await addAgendaItem(page, 'Alpha');
  await addAgendaItem(page, 'Bravo');
  await startMeeting(page);
  return meetingId;
}

test('an item carried over a pause comes back with its queue', async ({ browser, page }) => {
  const meetingId = await createMeeting(page);
  await goToAgendaTab(page);
  await addSession(page, 'Morning', 60);
  await addAgendaItem(page, 'Alpha', 'bob');
  await addSession(page, 'Afternoon', 60);
  await addAgendaItem(page, 'Bravo');
  await startMeeting(page);
  const second = await openSecondContext(browser, meetingId, { asUser: 'bob' });
  const bob = second.page;
  try {
    await goToQueueTab(bob);
    await addQueueEntry(bob, 'New Topic', 'A new idea');
    await addQueueEntry(bob, 'New Topic', 'I agree (EOM)');
    const plusOne = page.getByRole('button', { name: '+1 entry: I agree' });
    await plusOne.click();
    await expect(plusOne).toHaveAttribute('aria-pressed', 'true');

    // The last item of its session can only go on in a later one.
    await chairDock(page).getByRole('button', { name: 'Conclude session' }).click();
    const dialog = advanceDialog(page);
    await expect(dialog).toContainText('2 entries will be cleared from the queue');
    await addContinuation(dialog);
    await expect(dialog).toContainText('Its 2 queue entries will be saved and restored later.');
    await expect(dialog).not.toContainText('will be cleared');
    const afternoon = dialog.getByRole('radio', { name: 'Afternoon 1h remaining of 1h After Bravo' });
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(afternoon).toBeChecked();

    // An estimate that is out of range doesn't end the item.
    const estimate = dialog.getByRole('spinbutton', { name: 'Estimate in minutes' });
    await expect(estimate).toHaveValue('15');
    await estimate.fill('100000');
    await estimate.press('Enter');
    await dialog.getByRole('button', { name: 'Conclude session' }).click();
    await expect(dialog).toBeVisible();
    await estimate.fill('20');

    // A stray click outside loses none of it.
    await page.mouse.click(5, 300);
    await expectDismissed(page, 'Confirm agenda advancement');
    await chairDock(page).getByRole('button', { name: 'Conclude session' }).click();
    await addContinuation(dialog);
    await expect(estimate).toHaveValue('20');
    await dialog.getByRole('button', { name: 'Conclude session' }).click();

    // Everyone sees where it went, and how much of the queue went with it.
    await goToAgendaTab(bob);
    const continuation = agendaRows(bob).last();
    await expect(continuation).toContainText('Continuation: Alpha');
    await expect(continuation).toContainText('20m');
    await expect(continuation).toContainText('bob');
    await expect(continuation).toContainText('2 in queue');

    // The item in between has a queue of its own.
    await resumeMeeting(page);
    await goToQueueTab(bob);
    await expect(queueSection(bob, 'Agenda Item')).toContainText('Bravo');
    await expect(queued(bob)).toHaveCount(0);

    await advanceAgenda(page);
    await expect(queueSection(bob, 'Agenda Item')).toContainText('Continuation: Alpha');
    await expect(queued(bob)).toHaveCount(2);
    await expect(queued(bob).first()).toContainText('A new idea');
    await expect(queued(bob).last()).toContainText('I agree');
    // The entry that needs no reply is still one, with the chair's +1.
    await expect(plusOne).toHaveAttribute('aria-pressed', 'true');
    // They are Bob's own, to change as before.
    await expect(bob.getByRole('button', { name: 'Actions for: A new idea' })).toHaveCount(1);

    // It can't come back twice.
    await goToAgendaTab(bob);
    await expect(agendaRows(bob).last()).not.toContainText('in queue');
  } finally {
    await second.context.close();
  }
});

test('a chair edits the queue that an item will start with', async ({ page }) => {
  await createMeetingOf2(page);
  await goToAgendaTab(page);
  const bravo = agendaRows(page).filter({ hasText: 'Bravo' });
  const dialog = savedQueueDialog(page);
  const field = dialog.getByRole('textbox', { name: 'Queue entries, one per line' });

  // The current item's queue is the meeting's.
  await page.getByRole('button', { name: 'Actions for Alpha' }).click();
  await expect(page.getByRole('menuitem', { name: 'Add saved queue…' })).toBeDisabled();
  await page.keyboard.press('Escape');

  await chooseMenuAction(page, 'Actions for Bravo', 'Add saved queue…');
  await expect(field).toBeFocused();
  await field.fill('\nNew Topic: A topic (bob)\n   \nClarifying Question: Why?\nWhatever this is\n');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Line 5 (“Whatever this is”) isn’t a queue entry');
  await expect(field).toBeFocused();
  // The line is selected, so typing replaces it.
  await page.keyboard.type('Reply: Yes (bob)');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(bravo).toContainText('3 in queue');

  // Going back to another tab closes the dialog, which would otherwise hold a
  // page that it can't be seen on, and keeps what was typed for later.
  await chooseMenuAction(page, 'Actions for Bravo', 'Edit saved queue…');
  await field.fill('Reply: Half a tho');
  await page.goBack();
  await goToAgendaTab(page);
  await expect(field).toHaveValue('Reply: Half a tho');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // It is kept in the order that the queue will have.
  await chooseMenuAction(page, 'Actions for Bravo', 'Edit saved queue…');
  await expect(field).toHaveValue(
    /^Clarifying Question: Why\? \(admin\)\nReply: Yes \(bob\)\nNew Topic: A topic \(bob\)$/,
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await advanceAgenda(page);
  await goToQueueTab(page);
  await expect(queued(page)).toHaveCount(3);
  for (const [i, topic] of ['Why?', 'Yes', 'A topic'].entries()) await expect(queued(page).nth(i)).toContainText(topic);
});

test('a chair is told that another has changed the queue that they are editing', async ({ browser, page }) => {
  const meetingId = await createMeetingOf2(page);
  await goToAgendaTab(page);
  await addChair(page, 'bob');
  const { context, page: other } = await openSecondContext(browser, meetingId, { asUser: 'bob' });
  try {
    await goToAgendaTab(other);
    for (const [chair, topic] of [
      [page, 'From the first chair'],
      [other, 'From the second'],
    ] as const) {
      await chooseMenuAction(chair, 'Actions for Bravo', 'Add saved queue…');
      await savedQueueDialog(chair).getByRole('textbox').fill(`New Topic: ${topic}`);
    }
    await savedQueueDialog(other).getByRole('button', { name: 'Save' }).click();
    await expect(savedQueueDialog(page).getByRole('alert')).toContainText('This queue has changed');

    await savedQueueDialog(page).getByRole('button', { name: 'Save' }).click();
    await expect(savedQueueDialog(page)).not.toBeVisible();
    await chooseMenuAction(other, 'Actions for Bravo', 'Edit saved queue…');
    await expect(savedQueueDialog(other).getByRole('textbox')).toHaveValue('New Topic: From the first chair (admin)');
  } finally {
    await context.close();
  }
});

test('a queue that was left behind is restored from the Log', async ({ page }) => {
  await createMeetingOf2(page);
  await addQueueEntry(page, 'New Topic', 'Left over');
  await advanceAgenda(page);
  await expect(queued(page)).toHaveCount(0);

  await goToLogTab(page);
  const alpha = page.getByRole('region', { name: /Alpha/ });
  await alpha.getByText('Remaining queue').click();
  await expect(alpha.getByRole('button', { name: 'Copy Queue' })).toBeVisible();
  await alpha.getByRole('button', { name: 'Restore Queue' }).click();
  await expect(page.getByText('1 entry was added to the queue')).toBeVisible();

  await goToQueueTab(page);
  await expect(queued(page)).toHaveCount(1);
  await expect(queued(page)).toContainText('Left over');
});
