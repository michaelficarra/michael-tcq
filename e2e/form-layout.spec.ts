import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Locator } from './fixtures.js';
import {
  addAgendaItem,
  addQueueEntry,
  agendaRows,
  chooseAgendaFile,
  chooseChairAction,
  chooseFromQueueMenu,
  chooseMenuAction,
  createMeeting,
  createStartedMeeting,
  entryAction,
  goToAgendaTab,
  goToQueueTab,
  meetingIdOf,
  openManageChairs,
  openNewMeeting,
  openSecondContext,
  openStartDialog,
  waitForHomePage,
} from './helpers.js';

/**
 * What every dialog and form has in common, whichever component draws it: the
 * height of its fields, the space around their labels and hints and below its
 * title, and the 1 way out that it offers.
 */

// A dialog grows as it opens, unless the user prefers less motion, and would
// be measured on the way.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

/** A field, as it is laid out, in CSS px. */
interface FieldLayout {
  /** What the field is called. */
  name: string;
  height: number;
  /** Its text's size. */
  text: number;
  /** For a field with a label above it: the label's text size, and the gap between the 2. */
  label?: { text: number; gap: number };
  /** For a field with a hint below it: the hint's text size, and the gap between the 2. */
  hint?: { text: number; gap: number };
}

/** The layout of every text field and list of choices in `form`. */
function fieldsOf(form: Locator): Promise<FieldLayout[]> {
  return form.evaluate((root) => {
    const round = (px: number) => Math.round(px * 100) / 100;
    const textSize = (el: Element) => round(parseFloat(getComputedStyle(el).fontSize));
    const fields = root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select',
    );
    return [...fields].map((field) => {
      // The border of a field that holds chips too is around them all.
      const bordered = getComputedStyle(field).borderTopWidth === '0px' ? field.parentElement! : field;
      const { top, bottom, height } = bordered.getBoundingClientRect();
      const label = field.labels?.[0];
      const hint = (field.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id))
        .find((el) => el !== null && el.getBoundingClientRect().top >= bottom);
      return {
        name: field.getAttribute('aria-label') ?? label?.textContent.trim() ?? '',
        height: round(height),
        text: textSize(field),
        ...(label && { label: { text: textSize(label), gap: round(top - label.getBoundingClientRect().bottom) } }),
        ...(hint && { hint: { text: textSize(hint), gap: round(hint.getBoundingClientRect().top - bottom) } }),
      };
    });
  });
}

/** The space between the title that heads `dialog` and whatever is first below it. */
function gapBelowTitle(dialog: Locator): Promise<number> {
  return dialog.evaluate((root) => {
    const { bottom } = root.querySelector('h2')!.getBoundingClientRect();
    const tops = [...root.querySelectorAll('*')]
      .map((el) => el.getBoundingClientRect())
      .filter(({ top, height }) => height > 1 && top >= bottom)
      .map(({ top }) => top);
    return Math.round((Math.min(...tops) - bottom) * 100) / 100;
  });
}

/** What a 1-line field measures at a computer, with any label and hint that it has. */
const AT_A_COMPUTER = {
  field: { height: 34, text: 14 },
  label: { text: 14, gap: 6 },
  hint: { text: 12, gap: 8 },
};

/** Check `form`'s fields, which must be those `named`, against `AT_A_COMPUTER`. A `tall` one starts with several lines. */
async function expectFields(form: Locator, named: { name: string; label?: boolean; hint?: boolean; tall?: boolean }[]) {
  const { field, label, hint } = AT_A_COMPUTER;
  await expect
    .poll(() => fieldsOf(form))
    .toEqual(
      named.map((expected) => ({
        name: expected.name,
        ...field,
        ...(expected.tall && { height: expect.any(Number) }),
        ...(expected.label && { label }),
        ...(expected.hint && { hint }),
      })),
    );
}

/**
 * Check the dialog that `open` opens, then leave it by its 1 way out: Cancel or
 * Done at its foot, or, for one with nothing to confirm, the ✕ named Close at its
 * top. The focus then goes back to `opener`, if it is a button that opened it.
 */
async function expectDialog(
  opener: Locator | null,
  dialog: Locator,
  { wayOut, check }: { wayOut: 'Cancel' | 'Done' | 'Close'; check?: () => Promise<void> },
) {
  // The first poll form to open is loaded only then.
  await expect(dialog.getByRole('heading').first()).toBeVisible();
  expect(await gapBelowTitle(dialog)).toBe(12);
  await check?.();
  const waysOut = dialog.getByRole('button', { name: /^(Cancel|Done|Close)$/ });
  await expect(waysOut).toHaveAccessibleName(wayOut);
  await waysOut.click();
  await expect(dialog).not.toBeVisible();
  if (opener) await expect(opener).toBeFocused();
}

/**
 * The dialogs that each component makes, all of which the tests below open, for
 * the last of them to find any that they miss. `unlike` is for the ones with a
 * layout of their own, and says why, and what tests them instead.
 */
const DIALOGS: Record<string, { like?: string[]; unlike?: Record<string, string> }> = {
  'ChairsSection.tsx': { like: ['Chairs'] },
  'ContentsSheet.tsx': { unlike: { Contents: 'a list of links from edge to edge, tested in log.spec.ts' } },
  'FormSheet.tsx': { like: ['Add session'] },
  'ImportAgendaDialog.tsx': { like: ['Import'] },
  'KeyboardShortcutsDialog.tsx': { like: ['Keyboard shortcuts'] },
  'LazyPreferences.tsx': { like: ['Preferences, if they couldn’t be loaded'] },
  'MeetingBody.tsx': {
    like: ['Create poll'],
    unlike: { 'Active poll': 'the poll itself, as the card beside the queue shows it, tested in polls.spec.ts' },
  },
  'MeetingFooter.tsx': { like: ['Confirm agenda advancement'] },
  'MoveEntryDialog.tsx': { like: ['Move “An entry”'] },
  'PollRequests.tsx': { like: ['Edit poll request'] },
  'PreferencesModal.tsx': { like: ['Preferences'] },
  'RenameMeetingDialog.tsx': { like: ['Rename meeting'] },
  'SavedQueueDialog.tsx': { like: ['Add saved queue'] },
  'ShareMeetingDialog.tsx': { like: ['Invite participants'] },
  'StartMeetingDialog.tsx': { like: ['Start meeting'] },
  // What asks before anything is deleted or overwritten, wherever it is.
  'ui/ConfirmDialog.tsx': { like: ['Delete queue entry'] },
};

test('every dialog is in one of these tests', () => {
  const components = join(test.info().project.testDir, '../packages/client/src/components');
  const found = readdirSync(components, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    .map((file) => [file, readFileSync(join(components, file), 'utf8').match(/<Dialog\s/g)?.length ?? 0] as const)
    .filter(([, dialogs]) => dialogs > 0);
  expect(
    Object.fromEntries(found),
    'Open each new dialog in a test in this file, with `expectDialog`, then add it to `DIALOGS`',
  ).toEqual(
    Object.fromEntries(
      Object.entries(DIALOGS).map(([file, { like = [], unlike = {} }]) => [
        file,
        like.length + Object.keys(unlike).length,
      ]),
    ),
  );
});

test.describe('At a computer', () => {
  test('the dialogs of a meeting that is under way agree on their layout', async ({ page }) => {
    await createStartedMeeting(page);
    await addQueueEntry(page, 'Clarifying Question', 'Why?');
    await addQueueEntry(page, 'New Topic', 'An entry');
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });

    const title = page.getByRole('button', { name: 'E2E plenary, rename meeting' });
    await title.click();
    await expectDialog(title, dialog('Rename meeting'), {
      wayOut: 'Cancel',
      check: () => expectFields(dialog('Rename meeting'), [{ name: 'Meeting title', label: true, hint: true }]),
    });

    const createPoll = page.getByRole('button', { name: 'Create poll' });
    await createPoll.click();
    await expectDialog(createPoll, dialog('Create poll'), {
      wayOut: 'Cancel',
      check: () =>
        expectFields(dialog('Create poll'), [
          { name: 'Poll topic' },
          ...Array.from({ length: 7 }, () => ({ name: 'Option label' })),
        ]),
    });

    const entry = page.getByRole('list', { name: 'Queued speakers' }).getByRole('listitem').last();
    await entryAction(entry, 'Move to…');
    await expectDialog(entry.getByRole('button', { name: 'Actions for: An entry' }), dialog('Move “An entry”'), {
      wayOut: 'Cancel',
      check: () => expectFields(dialog('Move “An entry”'), [{ name: 'Position', label: true }]),
    });

    await entryAction(entry, 'Delete…');
    await expectDialog(entry.getByRole('button', { name: 'Actions for: An entry' }), dialog('Delete queue entry'), {
      wayOut: 'Cancel',
    });

    const advance = page.getByRole('button', { name: 'Conclude meeting' });
    await advance.click();
    await expectDialog(advance, dialog('Confirm agenda advancement'), {
      wayOut: 'Cancel',
      check: () =>
        expectFields(dialog('Confirm agenda advancement'), [
          { name: 'Conclusion (optional)', label: true, hint: true, tall: true },
        ]),
    });

    // A setting's name is beside its field, not above it.
    const menu = page.getByRole('button', { name: 'Open menu' });
    for (const [item, name] of [
      ['Preferences', 'Preferences'],
      ['Share', 'Invite participants'],
    ]) {
      await menu.click();
      await page.getByRole('menuitem', { name: item }).click();
      await expectDialog(menu, dialog(name), { wayOut: 'Close' });
    }
    await page.keyboard.press('?');
    await expectDialog(null, dialog('Keyboard shortcuts'), { wayOut: 'Close' });
  });

  test('so does the dialog that says that the preferences couldn’t be loaded', async ({ page }) => {
    // The page reloads itself if a part of the app is missing, but not when it
    // has only just done so (see `loadChunk`).
    await page.addInitScript(() => sessionStorage.setItem('tcq:chunk-reload', String(Date.now())));
    await page.route(/\/assets\/PreferencesModal-[^/]+\.js$/, (route) => route.abort());
    await waitForHomePage(page);

    const menu = page.getByRole('button', { name: 'Open menu' });
    await menu.click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const dialog = page.getByRole('dialog', { name: 'Preferences', exact: true });
    await expect(dialog).toContainText('Couldn’t load your preferences. Reload the page to try again.');
    await expectDialog(menu, dialog, { wayOut: 'Close' });
  });

  test('so do the dialogs and forms of the Agenda tab', async ({ page }) => {
    await createMeeting(page);
    await addAgendaItem(page, 'First');
    await addAgendaItem(page, 'Second');
    const tab = page.getByRole('tabpanel', { name: 'Agenda' });
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });

    await openManageChairs(page);
    await expectDialog(page.getByRole('button', { name: 'Manage chairs' }), dialog('Chairs'), {
      wayOut: 'Done',
      check: () => expectFields(dialog('Chairs'), [{ name: 'Add a chair', label: true }]),
    });

    const actions = page.getByRole('button', { name: 'Actions for Second', exact: true });
    await chooseMenuAction(page, 'Actions for Second', 'Add saved queue…');
    await expectDialog(actions, dialog('Add saved queue'), {
      wayOut: 'Cancel',
      check: () =>
        expectFields(dialog('Add saved queue'), [
          { name: 'Queue entries, 1 per line', label: true, hint: true, tall: true },
        ]),
    });

    const startMeeting = page.getByRole('button', { name: 'Start meeting' });
    await openStartDialog(page);
    await expectDialog(startMeeting, dialog('Start meeting'), { wayOut: 'Cancel' });

    const importing = await chooseAgendaFile(page, [{ type: 'topic', name: 'Third' }]);
    expect(await gapBelowTitle(importing)).toBe(12);
    await importing.getByRole('button', { name: 'Cancel' }).click();

    await chooseMenuAction(page, 'Actions for Second', 'Edit');
    await expectFields(agendaRows(page).last().locator('form'), [
      { name: 'Agenda item name' },
      { name: 'Presenters' },
      { name: 'Estimate in minutes' },
    ]);
    await page.keyboard.press('Escape');

    await chooseMenuAction(page, 'More ways to add', 'Add session');
    await expectFields(tab.getByRole('form', { name: 'Add session' }), [
      { name: 'Session name' },
      { name: 'Capacity' },
    ]);
    await page.keyboard.press('Escape');

    await chooseMenuAction(page, 'More ways to add', 'Import from URL…');
    await expectFields(tab.locator('form', { has: page.getByLabel('Agenda markdown URL') }), [
      { name: 'Agenda markdown URL' },
    ]);
  });

  test('so do a topic being written, a saved topic, and the form for restoring a queue', async ({ page }) => {
    await createStartedMeeting(page);

    await page.getByRole('button', { name: 'New Topic', exact: true }).click();
    const topic = page.getByRole('textbox', { name: 'Topic description' });
    await expect(topic).toBeFocused();
    await expectFields(page.locator('form', { has: topic }), [{ name: 'Topic description' }]);
    await page.keyboard.press('Escape');

    await chooseFromQueueMenu(page, 'Restore queue…');
    const restore = page.getByRole('textbox', { name: /^Queue entries/ });
    await expectFields(page.getByRole('tabpanel', { name: 'Queue' }), [
      { name: 'Queue entries, 1 per line', label: true, hint: true, tall: true },
    ]);
    await expect(restore).toBeFocused();

    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('menuitem', { name: 'Preferences' }).click();
    const preferences = page.getByRole('dialog', { name: 'Preferences' });
    await preferences.getByRole('button', { name: 'Add saved topic' }).click();
    await expect(preferences.getByRole('textbox', { name: 'Saved topic text' }).last()).toBeFocused();
    const heights = (await fieldsOf(preferences)).map(({ height }) => height);
    expect(heights.length).toBeGreaterThanOrEqual(3);
    expect(new Set(heights)).toEqual(new Set([34]));
  });

  test('so does a poll request, opened again by whoever made it', async ({ browser, page }) => {
    await createStartedMeeting(page);
    const participant = await openSecondContext(browser, meetingIdOf(page), { asUser: 'bob' });
    try {
      await goToQueueTab(participant.page);
      const dialog = (name: string) => participant.page.getByRole('dialog', { name, exact: true });
      await participant.page.getByRole('button', { name: 'Request poll' }).click();
      await dialog('Request poll').getByRole('button', { name: 'Request poll' }).click();

      const requests = participant.page.getByRole('region', { name: 'Poll requests' });
      const edit = requests.getByRole('button', { name: 'Edit', exact: true });
      await edit.click();
      await expectDialog(edit, dialog('Edit poll request'), { wayOut: 'Cancel' });
    } finally {
      await participant.context.close();
    }
  });

  test('so does Create meeting, on the home page', async ({ page }) => {
    await page.goto('/');
    await waitForHomePage(page);
    const popover = await openNewMeeting(page);
    // Its own button has the same name.
    const opener = page.locator('button[aria-haspopup="dialog"]', { hasText: 'Create meeting' });
    await expectDialog(opener, popover, {
      wayOut: 'Cancel',
      check: () => expectFields(popover, [{ name: 'Title (optional)', label: true, hint: true }]),
    });
  });
});

test.describe('On a phone', () => {
  // What Safari's own bars leave of an iPhone's screen.
  test.use({ viewport: { width: 390, height: 664 } });

  // With smaller text, iOS zooms the page into a field as it takes the focus.
  test('fields are taller, with larger text', async ({ page }) => {
    const expectTallFields = async (form: Locator) => {
      await expect(form).toBeVisible();
      const fields = await fieldsOf(form);
      expect(fields.length).toBeGreaterThan(0);
      for (const { name, height, text } of fields)
        expect({ name, height, text }).toEqual({ name, height: 42, text: 16 });
    };

    await page.goto('/');
    await waitForHomePage(page);
    await expectTallFields(await openNewMeeting(page));

    await createStartedMeeting(page);
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
    const dismiss = async (form: Locator) => {
      await page.keyboard.press('Escape');
      await expect(form).not.toBeVisible();
    };

    await page.getByRole('button', { name: 'E2E plenary, rename meeting' }).click();
    await expectTallFields(dialog('Rename meeting'));
    await dismiss(dialog('Rename meeting'));

    await goToAgendaTab(page);
    await chooseMenuAction(page, 'More ways to add', 'Add session');
    await expectTallFields(dialog('Add session'));
    await dismiss(dialog('Add session'));
    await expectTallFields(await openManageChairs(page));
  });

  test('a poll’s options are no taller than at a computer, so that Create poll is in view', async ({ page }) => {
    await createStartedMeeting(page);
    await chooseChairAction(page, 'Create poll');
    const form = page.getByRole('dialog', { name: 'Create poll' });
    await expect(form.getByRole('button', { name: 'Create poll' })).toBeInViewport({ ratio: 1 });
    expect(await fieldsOf(form)).toEqual([
      { name: 'Poll topic', height: 42, text: 16 },
      ...Array.from({ length: 7 }, () => ({ name: 'Option label', height: 34, text: 16 })),
    ]);
  });
});
