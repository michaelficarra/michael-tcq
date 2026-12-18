/**
 * Shared helpers for Playwright e2e tests.
 *
 * The app runs in mock auth mode during development (no GITHUB_CLIENT_ID),
 * so the default user is automatically logged in as "admin".
 */

import {
  type Browser,
  type BrowserContext,
  type Download,
  type Locator,
  type Page,
  type WebSocketRoute,
  blockOtherSites,
  expect,
} from './fixtures.js';
import { readFile } from 'node:fs/promises';
import { io, type Socket } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import type { ClientToServerEvents, MeetingState, ServerToClientEvents } from '@tcq/shared';

/** Wait for the home page to be loaded and the user to be authenticated. */
export async function waitForHomePage(page: Page) {
  await page.goto('/');
  // The home page leads with the field for joining a meeting by link or ID.
  await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toBeVisible();
}

/**
 * On the home page, open the Create meeting popover and return it. Its title
 * field is labelled "Title", and its submit button reads "Create meeting" too.
 */
export async function openNewMeeting(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Create meeting' }).click();
  const popover = page.getByRole('dialog', { name: 'Create meeting' });
  await expect(popover).toBeVisible();
  return popover;
}

/** The ID of the meeting that the page is on. */
export function meetingIdOf(page: Page): string {
  return decodeURIComponent(new URL(page.url()).pathname.split('/meeting/')[1]);
}

/**
 * Create a new meeting, with the current user as its only chair, and open it
 * on the Agenda tab, where the home page would leave its creator. Returns the
 * meeting ID. The meeting is created by request, which takes a fraction of the
 * time that the home page does; creating one from there has tests of its own.
 *
 * The meeting gets a fixed title unless the caller passes another; an empty
 * one leaves it titled with its ID. A random ID in the nav would make tests
 * flaky: role locators match names by substring, so an ID such as
 * "stale-sheep-add-oddly" also matches `{ name: 'Add' }`. Tests that
 * need an ID-titled meeting still call the helpers below, so a helper that
 * finds a control by a single-word name matches it exactly.
 */
export async function createMeeting(page: Page, { title = 'E2E plenary' }: { title?: string } = {}): Promise<string> {
  // The browser's cookies go with the requests, so they act as its user.
  const { provider, accountId } = await (await page.request.get('/api/me')).json();
  const res = await page.request.post('/api/meetings', {
    data: { chairs: [{ provider, accountId }], title: title || undefined },
  });
  expect(res.status()).toBe(201);
  const { id } = await res.json();

  await page.goto(`/meeting/${encodeURIComponent(id)}#agenda`);
  // The panel renders only once the meeting has loaded.
  await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
  return id;
}

/**
 * A username no other test (or run) uses, for `switchUser`. A test that does
 * something people may do only so often, such as creating a meeting, needs one,
 * as parallel tests, browsers, and repeats would otherwise share the allowance.
 */
export function freshUsername(): string {
  return `fresh-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Switch to a different mock user via the dev user-switcher.
 *
 * The page swaps identity in place, and a meeting page replaces its socket
 * with one that connects as the new user. There, the helper returns only once
 * the new socket has connected and joined the meeting. Until then, the new
 * user isn't yet in the meeting, and anything the page emits is held in the
 * socket's buffer, and lost if a further switch replaces the socket before it
 * connects.
 */
export async function switchUser(page: Page, username: string) {
  // The page's top bar. On a phone, a meeting's bottom tab bar is a second
  // navigation landmark, holding buttons of its own.
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const userMenu = nav.getByRole('combobox');
  // If the form isn't visible, click the user button to show it
  if (!(await userMenu.isVisible())) {
    await nav.getByRole('button').filter({ hasText: /\w/ }).last().click();
  }

  // The server's first Socket.IO packet on a connection acknowledges it, and
  // the server joins the socket to the meeting named in the handshake before
  // handling anything sent on it. Engine.IO's own packets are text, but with
  // the MessagePack parser, every Socket.IO packet is binary.
  const connected = new URL(page.url()).pathname.startsWith('/meeting/')
    ? page
        .waitForEvent('websocket', { predicate: (socket) => socket.url().includes('/socket.io/') })
        .then((socket) =>
          socket.waitForEvent('framereceived', { predicate: (frame) => typeof frame.payload !== 'string' }),
        )
    : undefined;

  await userMenu.fill(username);
  await userMenu.press('Enter');
  await expect(userMenu).not.toBeVisible();
  await connected;
}

/** Click a tab by name and wait for it to become the active one. */
async function switchToTab(page: Page, name: string) {
  const tab = page.getByRole('tab', { name });
  // On a phone, the tab bar stows away once a tab has scrolled down, as a
  // test's clicks and `scrollIntoViewIfNeeded` calls can make it do. Focus
  // brings it back, as it would for a keyboard user.
  if ((await page.locator('[data-stowed]').count()) > 0) await tab.focus();
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}

/** Navigate to the Agenda tab. */
export async function goToAgendaTab(page: Page) {
  await switchToTab(page, 'Agenda');
}

/** Navigate to the Queue tab. */
export async function goToQueueTab(page: Page) {
  await switchToTab(page, 'Queue');
}

/**
 * Navigate to the Log tab, and wait for the log to be drawn. The tab opens
 * before that, showing only “Loading…” (see `LogPanel`), which a test could
 * otherwise scroll or measure, or find to be without what the log shouldn't say.
 */
export async function goToLogTab(page: Page) {
  await switchToTab(page, 'Log');
  // Its text, as “Loading…” is there for a moment before it is visible.
  await expect(page.getByRole('tabpanel', { name: 'Log' })).not.toHaveText(/^(Loading…)?$/);
}

/** Navigate to the Help tab. */
export async function goToHelpTab(page: Page) {
  await switchToTab(page, 'Help');
}

/**
 * Where the text inside `locator`'s element sits, in page pixels: the union
 * of its text nodes' boxes. The padding and borders of the elements around
 * the text don't count, so two pieces of text compare by where their glyphs
 * sit, whatever each element adds around them.
 */
function textBox(locator: Locator): Promise<{ top: number; bottom: number; centre: number }> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let top = Infinity;
    let bottom = -Infinity;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.height === 0) continue;
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
    }
    return { top, bottom, centre: (top + bottom) / 2 };
  });
}

/**
 * Asserts that every tab label in the top bar sits level, within a pixel,
 * with the text of each of `others`, and that the active tab's underline
 * sits below its label, nearer the label than the bar's bottom edge.
 */
export async function expectNavTabsLevelWith(page: Page, others: Locator[]) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const othersText = await Promise.all(others.map(textBox));
  for (const tab of await nav.getByRole('tab').all()) {
    const label = await textBox(tab);
    for (const other of othersText) {
      expect(Math.abs(label.centre - other.centre)).toBeLessThanOrEqual(1);
    }
  }

  // The underline is the decorative element in the tablist. How far it sits
  // below the text depends on the font's metrics, so it is measured against
  // the bar rather than by a fixed distance.
  const underline = nav.getByRole('tablist').locator('[aria-hidden="true"]');
  const active = await textBox(nav.getByRole('tab', { selected: true }));
  const underlineTop = (await underline.boundingBox())!.y;
  const navBox = (await nav.boundingBox())!;
  expect(underlineTop).toBeGreaterThan(active.bottom);
  expect(underlineTop - active.bottom).toBeLessThan(navBox.y + navBox.height - underlineTop);
}

/**
 * Add an agenda item (must be on the Agenda tab as a chair).
 * `presenters` accepts a single username or an array; the chip combobox
 * commits each entry on Enter. When omitted, the helper adds the default
 * mock-auth user ('admin') so the form passes its "≥1 presenter" check —
 * the form no longer pre-populates the field, so a missing presenter
 * would otherwise silently block submission.
 */
export async function addAgendaItem(page: Page, name: string, presenters?: string | string[], estimate?: number) {
  // Open the form, at the end of the agenda. Playwright's click auto-waits for
  // the button to be actionable, so this handles the race where the meeting
  // state hasn't finished syncing yet when the helper is called.
  await page.getByRole('button', { name: 'Add item', exact: true }).click();

  // Fill in the form
  await page.getByLabel('Agenda item name').fill(name);
  const presentersList = presenters === undefined ? ['admin'] : Array.isArray(presenters) ? presenters : [presenters];
  const presentersInput = page.getByLabel('Presenters');
  for (const p of presentersList) {
    await presentersInput.fill(p);
    await presentersInput.press('Enter');
  }
  if (estimate !== undefined) {
    // `exact: true` avoids matching the display-side "Estimate: Xm" aria-label
    // on already-rendered agenda items, which would otherwise make the locator
    // ambiguous once an item with an estimate is in the list.
    await page.getByLabel('Estimate', { exact: true }).fill(String(estimate));
  }

  // Wait for the new item to appear in the list by counting the chair-only
  // per-row "Actions for …" menu buttons (addAgendaItem is chair-only), which
  // sidesteps two ambiguity pitfalls of a `li`-based check:
  //   - The auto-inserted `<li aria-label="Overflow">` subheader appears
  //     once a session's run exceeds capacity, throwing off `li` counts.
  //   - `hasText: name` matches substrings (e.g. `'A'` matches `'Agenda'`
  //     in surrounding chrome), so a count of 1 isn't guaranteed.
  // The button's name can't be matched directly: it repeats the item name
  // as plain text, with markdown stripped and date-times localised.
  const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
  const menuButtons = agendaPanel.getByRole('button', { name: /^Actions for / });
  const before = await menuButtons.count();

  await page.getByRole('button', { name: 'Add', exact: true }).click();

  await expect(menuButtons).toHaveCount(before + 1);
}

/**
 * Add a session at the end of the agenda (must be on the Agenda tab as a
 * chair), waiting for its header to appear. An empty agenda offers this as
 * "+ Session", and one with entries in the menu beside Add item.
 */
export async function addSession(page: Page, name: string, capacity: number) {
  // Counted rather than found by name, as in `addAgendaItem`.
  const menuButtons = page
    .getByRole('tabpanel', { name: 'Agenda' })
    .getByRole('button', { name: /^Actions for session / });
  const before = await menuButtons.count();
  const plusSession = page.getByRole('button', { name: 'Add session', exact: true });
  const moreWaysToAdd = page.getByRole('button', { name: 'More ways to add', exact: true });
  await expect(plusSession.or(moreWaysToAdd)).toBeVisible();
  if (await plusSession.isVisible()) {
    await plusSession.click();
  } else {
    await chooseMenuAction(page, 'More ways to add', 'Add session');
  }
  await page.getByLabel('Session name').fill(name);
  await page.getByLabel('Capacity', { exact: true }).fill(String(capacity));
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(menuButtons).toHaveCount(before + 1);
}

/** Import `sessions` sessions of 4 items each, called "Session 1", "Item 1", and so on. */
export async function importSessions(page: Page, sessions: number) {
  const agenda = Array.from({ length: sessions }, (_, s) => [
    { type: 'session', name: `Session ${s + 1}`, capacity: 120 },
    ...importedItems(4, s * 4),
  ]).flat();
  await importAgenda(page, agenda);
}

/** `count` items to import, numbered from `after` + 1. */
export const importedItems = (count: number, after = 0) =>
  Array.from({ length: count }, (_, i) => ({ type: 'topic', name: `Item ${after + i + 1}`, duration: 30 }));

/** Add `agenda`, in the format of an agenda file, to the end of the meeting's agenda. */
export async function importAgenda(page: Page, agenda: object[]) {
  const meetingId = meetingIdOf(page);
  const res = await page.request.post(`/api/meetings/${meetingId}/import-agenda`, { data: { entries: agenda } });
  expect(res.status()).toBe(200);
}

/**
 * Choose a file holding `agenda` to import, as a chair does on the Agenda tab.
 * Returns the dialog that then asks what to add from it.
 */
export async function chooseAgendaFile(page: Page, agenda: object[]): Promise<Locator> {
  await page.getByLabel('Agenda file').setInputFiles({
    name: 'agenda.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(agenda)),
  });
  const dialog = page.getByRole('dialog', { name: 'Import agenda' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Choose `action` from the menu that the button labelled `menuLabel` opens:
 * an agenda row's "Actions for …" menu, or the one beside Add item. A
 * row's menu button shows only while the row is hovered or focused, which
 * clicking it does.
 */
export async function chooseMenuAction(page: Page, menuLabel: string, action: string) {
  const button = page.getByRole('button', { name: menuLabel, exact: true });
  // Scrolling closes a menu, and the page hears of a scroll only as it is next
  // drawn. So a click that had to scroll to the button first could have its
  // menu closed again by that scroll.
  await button.scrollIntoViewIfNeeded();
  await drawn(page);
  await button.click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

/** The agenda list's rows: items, session headers, and overflow dividers. */
export function agendaRows(page: Page): Locator {
  return page.getByRole('list', { name: 'Agenda items' }).locator(':scope > li');
}

/**
 * The colour of the edge at the left of a row, which marks it as the viewer's
 * own, or `null` if it has none. The `left-edge-*` styles in index.css draw it
 * as a gradient of 1 colour on the `::before` of the row, or of something in it.
 */
export function leftEdge(row: Locator): Promise<string | null> {
  return row.evaluate((el) => {
    for (const part of [el, ...el.querySelectorAll('*')]) {
      const colour = /[a-z]+\([^()]*\)/.exec(getComputedStyle(part, '::before').backgroundImage)?.[0];
      if (colour) return colour;
    }
    return null;
  });
}

/**
 * Open the Manage chairs dialog (must be on the Agenda tab as a chair or
 * admin), returning it.
 */
export async function openManageChairs(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Manage chairs' }).click();
  const dialog = page.getByRole('dialog', { name: 'Chairs' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Add `username` as a chair through the Manage chairs dialog, waiting for
 * them to be listed, then close the dialog.
 */
export async function addChair(page: Page, username: string) {
  const dialog = await openManageChairs(page);
  const input = dialog.getByLabel('Add a chair');
  await input.fill(username);
  await input.press('Enter');
  await expect(dialog.getByRole('button', { name: `Remove chair ${username}` })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).not.toBeVisible();
}

/** Press the chair dock's Start meeting, and return the dialog it opens, which asks whether to. */
export async function openStartDialog(page: Page): Promise<Locator> {
  await chairDock(page).getByRole('button', { name: 'Start meeting' }).click();
  const dialog = page.getByRole('dialog', { name: 'Start meeting' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Start the meeting from the Queue tab, whose now card says when it has started. */
export async function startMeeting(page: Page) {
  await goToQueueTab(page);
  const dialog = await openStartDialog(page);
  await dialog.getByRole('button', { name: 'Start meeting' }).click();
  await expect(dialog).not.toBeVisible();
  // Wait for the agenda item to appear
  await expect(page.getByRole('heading', { name: 'This meeting hasn’t started' })).not.toBeVisible();
}

/**
 * Create a meeting with 1 agenda item and start it, leaving the chair on the
 * Queue tab with the item current and nobody speaking. Returns the meeting ID.
 */
export async function createStartedMeeting(page: Page): Promise<string> {
  const meetingId = await createMeeting(page);
  await addAgendaItem(page, 'Item 1');
  await startMeeting(page);
  return meetingId;
}

/** How the dialog that advances the agenda labels what comes next: "Next" where a session ends. */
const NEXT_LABEL = /^(Starting|Next)$/;

/**
 * `name`, as the dialog that advances the agenda gives it for what comes next,
 * but not in the list of what else could, which is closed.
 */
export function nextNamed(dialog: Locator, name: string): Locator {
  return dialog.getByRole('group', { name: NEXT_LABEL }).getByText(name, { exact: true }).filter({ visible: true });
}

/**
 * Advance past the current agenda item via the "Next agenda item" button, from
 * the Queue or Agenda tab. Always opens the confirmation dialog (so the chair
 * can record a conclusion); this helper fills the conclusion if one is
 * provided and then confirms.
 *
 * Returns once the page shows the next item as the current one, or that the
 * meeting has concluded, or at the end of a session, that it is paused, as
 * `resumeMeeting` then ends. The result says whether it is.
 */
export async function advanceAgenda(page: Page, conclusion?: string): Promise<boolean> {
  // On the last item of a session the button is relabelled "Conclude session",
  // and on the last of all, "Conclude meeting"; every form opens the same
  // confirmation dialog, whose button follows suit.
  const advance = page.getByRole('button', { name: /^(Next agenda item|Conclude session|Conclude meeting)$/ });
  const pauses = (await advance.innerText()) === 'Conclude session';
  await advance.click();
  const dialog = page.getByRole('dialog', { name: /confirm agenda advancement/i });
  await expect(dialog).toBeVisible();
  if (conclusion !== undefined) {
    await dialog.getByLabel(/conclusion/i).fill(conclusion);
  }
  // What comes next, if anything does, is named first under its label.
  const nextRow = dialog.getByRole('group', { name: NEXT_LABEL });
  const next = (await nextRow.count()) > 0 ? (await nextRow.innerText()).split('\n')[0] : null;
  await dialog.getByRole('button', { name: /^(Advance|Conclude session|Conclude meeting)$/ }).click();
  await expect(dialog).not.toBeVisible();

  // The dialog can close a moment before the page hears of the new state.
  if (next === null) {
    await expect(advance).toHaveCount(0);
  } else if (pauses) {
    await expect(page.getByText(/^(This meeting is paused|Paused since )/).first()).toBeVisible();
  } else {
    const current = queueSection(page, 'Agenda item')
      .or(agendaRows(page).filter({ has: page.getByText('Now', { exact: true }) }))
      .filter({ hasText: next });
    await expect(current.first()).toBeVisible();
  }
  return pauses;
}

/** Advance past `count` agenda items, as `advanceAgenda` does, resuming the meeting wherever that pauses it. */
export async function advancePastItems(page: Page, count: number) {
  for (let i = 0; i < count; i++) if (await advanceAgenda(page)) await resumeMeeting(page);
}

/**
 * Expect the dialog labelled `label` to have closed after Esc or a press outside
 * it, and the page to know that it has. Wait for this before opening it again.
 *
 * The browser closes a dialog by itself then, and tells the page a frame later,
 * or more on a busy machine. Until it has, the page takes the dialog to be open
 * still, so pressing what opens it does nothing. The page empties the dialog only
 * once it has been told.
 */
export async function expectDismissed(page: Page, label: string) {
  await expect(page.locator(`dialog[aria-label="${label}"]`)).toBeEmpty();
}

/** Resume a paused meeting, once its button, which is held for a moment as the meeting pauses, can be pressed. */
export async function resumeMeeting(page: Page) {
  const resume = page.getByRole('button', { name: 'Resume meeting' });
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(resume).toHaveCount(0);
}

/**
 * Add a queue entry by clicking one of the speaker control buttons.
 *
 * With a `topic`, the entry is saved with that topic, and the helper returns
 * only once the page holds the saved entry, so callers may read the queue
 * from client state (Copy queue) or leave the page straight away. Without
 * one, it returns after the click, and the entry's editor opens once the
 * server has added the entry.
 *
 * The button name match is scoped to the "Queue entry types" region
 * (rendered by SpeakerControls), so an entry already in the queue whose
 * topic starts with the same words can't match it.
 */
export async function addQueueEntry(page: Page, type: 'New Topic' | 'Reply' | 'Clarifying Question', topic?: string) {
  // Any typing indicators on screen before there is an entry belong to other
  // people. While its topic is being written, the author's own has one too on a
  // phone, where the editor is in a sheet over the queue.
  const composing = page
    .getByRole('list', { name: 'Queued speakers' })
    .getByRole('status', { name: 'Composing topic' });
  const othersComposing = await composing.count();
  const controls = page.getByRole('region', { name: 'Queue entry types' });
  await controls.getByRole('button', { name: type, exact: true }).click();

  if (topic) {
    // The entry opens in edit mode — type the topic and save
    const input = page.getByLabel('Topic description');
    await input.fill(topic);
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // Save closes the editor at once, but until the server's `queue:edited`
    // delta arrives, the page still holds the entry as pending, with its
    // placeholder topic, and shows a typing indicator in its place.
    await expect(input).toBeHidden();
    await expect(composing).toHaveCount(othersComposing);
  }
}

/**
 * Raise a point of order from whichever tab is open. With a `reason`, it is
 * saved with that, and the helper returns only once the page shows it. Without
 * one, its editor is left open.
 */
export async function raisePointOfOrder(page: Page, reason?: string) {
  await page
    .getByRole('region', { name: 'Queue entry types' })
    .getByRole('button', { name: 'Point of Order', exact: true })
    .click();
  const input = reasonField(page);
  await expect(input).toBeVisible();

  if (reason) {
    await input.fill(reason);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(input).toBeHidden();
    await expect(pointsOfOrder(page).filter({ hasText: reason })).toHaveCount(1);
  }
}

/** The points of order that are up, in the Queue tab's card or the lines above any other tab. */
export function pointsOfOrder(page: Page): Locator {
  return page.getByRole('region', { name: /^Points? of Order/ }).getByRole('listitem');
}

/** The field in which somebody writes the reason for their point of order. */
export function reasonField(page: Page): Locator {
  return page.getByLabel('Reason for your Point of Order');
}

/** The chair dock, where every chair action lives, along the bottom of every tab. */
export function chairDock(page: Page): Locator {
  return page.getByRole('region', { name: 'Chair controls' });
}

/**
 * Take a chair action that the dock shows as a button of its own where there
 * is room and otherwise, as on a phone, holds in its ⋯ menu, Chair actions.
 */
export async function chooseChairAction(page: Page, name: 'Next agenda item' | 'Conclude meeting' | 'Create poll') {
  const button = chairDock(page).getByRole('button', { name });
  const chairActions = chairDock(page).getByRole('button', { name: /^Chair actions/ });
  await expect(button.or(chairActions).first()).toBeVisible();
  if (await button.isVisible()) {
    await button.click();
  } else {
    await chairActions.click();
    await page.getByRole('menu', { name: 'Chair actions' }).getByRole('menuitem', { name }).click();
  }
}

/**
 * The running poll while it is open: a card beside the page's content, or, on
 * a phone and in presentation mode, a dialog.
 */
export function activePoll(page: Page): Locator {
  const name = 'Active poll';
  return page.getByRole('region', { name }).or(page.getByRole('dialog', { name }));
}

/** The same once the poll has closed, while it shows how it ended. */
export function closedPoll(page: Page): Locator {
  const name = 'Closed poll';
  return page.getByRole('region', { name }).or(page.getByRole('dialog', { name }));
}

/** Start a poll with the setup form's defaults, and wait for it to open. */
export async function startDefaultPoll(page: Page) {
  await chooseChairAction(page, 'Create poll');
  await page.getByRole('dialog', { name: 'Create poll' }).getByRole('button', { name: 'Create poll' }).click();
  await expect(activePoll(page)).toBeVisible();
}

/**
 * Open the chair dock's Queue menu (Close / Open queue, Copy queue, Restore
 * queue) and return it.
 */
export async function openQueueMenu(page: Page): Promise<Locator> {
  await chairDock(page)
    .getByRole('button', { name: /^Queue\b/ })
    .click();
  const menu = page.getByRole('menu', { name: 'Queue' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Choose `item` from the chair dock's Queue menu. */
export async function chooseFromQueueMenu(
  page: Page,
  item: 'Close queue' | 'Open queue' | 'Copy queue' | 'Restore queue…',
): Promise<void> {
  const menu = await openQueueMenu(page);
  await menu.getByRole('menuitem', { name: item }).click();
  await expect(menu).toBeHidden();
}

/**
 * Choose `action` from the ⋯ menu of the queue entry `item` (a row of the
 * "Queued speakers" list): "Edit", one that moves it, such as "Move to…",
 * "Delete…" (see `deleteEntry`), or, for a chair, the name of the type to
 * change the entry to.
 */
export async function entryAction(item: Locator, action: string) {
  const button = item.getByRole('button', { name: /^Actions for: / });
  // Scrolling the queue closes an open menu, so an entry out of view is
  // scrolled to before its menu is opened, not as part of the click.
  await button.scrollIntoViewIfNeeded();
  await drawn(item.page());
  await button.click();
  const menu = item.getByRole('menu');
  await menu
    .getByRole('menuitem', { name: action, exact: true })
    .or(menu.getByRole('menuitemradio', { name: action, exact: true }))
    .click();
}

/** Delete the queue entry `item` from its ⋯ menu, confirming when asked. */
export async function deleteEntry(item: Locator) {
  await entryAction(item, 'Delete…');
  const dialog = item.page().getByRole('dialog', { name: 'Delete queue entry' });
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Locate a section on the Queue tab by its visible heading text.
 * Sections have headings like "Agenda item", "Speaking", "Topic", "Speaker queue".
 */
export function queueSection(page: Page, headingText: string) {
  return page.getByRole('region', { name: headingText });
}

/**
 * Navigate straight to an existing meeting and wait for it to load.
 *
 * The nav's tabs are clickable while the meeting is still connecting,
 * but they shift sideways when it loads and the meeting's title appears
 * before them, so a click sent at that moment can miss its tab. Waiting
 * for the open tab's panel, which renders in the same commit as the
 * title, settles the nav first.
 */
export async function openMeeting(page: Page, meetingId: string) {
  await page.goto(`/meeting/${encodeURIComponent(meetingId)}`);
  await expect(page.getByRole('tabpanel')).toBeVisible();
}

/**
 * Open a second browser context with its own cookies and storage,
 * open an existing meeting in it (see `openMeeting`), and (optionally)
 * switch to a different mock user. Returns the new context and page
 * so the caller can drive both sides of a multi-client interaction
 * and clean up both contexts at the end of the test.
 *
 * `asUser` signs the context in with the request that the dev user-switcher
 * sends (see `switchUser`), before the meeting is opened, which is quicker than
 * using the switcher. `init` runs on the new context before any navigation,
 * e.g. to install a context-level mock.
 */
export async function openSecondContext(
  browser: Browser,
  meetingId: string,
  options?: { asUser?: string; init?: (context: BrowserContext) => Promise<void> },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  await blockOtherSites(context);
  await options?.init?.(context);
  if (options?.asUser !== undefined) {
    const res = await context.request.post('/api/dev/switch-user', { data: { username: options.asUser } });
    expect(res.ok()).toBe(true);
  }
  const page = await context.newPage();
  await openMeeting(page, meetingId);
  return { context, page };
}

/**
 * Drag `source` onto `target` using a manual mouse sequence.
 *
 * @dnd-kit (used by agenda and queue lists) listens to native pointer events
 * and requires the activation distance to be exceeded before a drag begins.
 * Playwright's built-in `source.dragTo(target)` is unreliable for this
 * pattern: it can emit a single mousemove that bypasses the activation
 * distance check or skips over interpolation points the library relies on.
 *
 * This helper:
 *  1. Hovers the source, once it holds still, so it is the pointer target
 *  2. Resolves source/target bounding boxes
 *  3. Mouses down, then moves through 8 intermediate points to satisfy the
 *     activation distance and produce a smooth drag preview
 *  4. Waits for @dnd-kit to catch up with the pointer
 *  5. Calls `beforeDrop`, if given, with the pointer still down, so a
 *     test can check the drag's preview
 *  6. Mouses up on the target
 *
 * The source should be the draggable handle: the ⠿ handle for queue
 * entries and agenda items; the whole row for agenda sessions.
 * The target can be any element whose bounding box covers the drop position.
 * The drop aims at the target's far edge in the drag direction unless
 * `targetFraction` says where to aim instead, as a fraction of the target's
 * height from its top: 0.15 for just inside its upper edge, say, to drop a
 * queue entry above a group header rather than below it.
 */
export async function dragAndDrop(
  page: Page,
  source: Locator,
  target: Locator,
  beforeDrop?: () => Promise<void>,
  targetFraction?: number,
): Promise<void> {
  // Hovering first waits for the source to hold still, since a drop just
  // before may still be animating it into place, and a box measured
  // mid-animation would grab it off-centre.
  await source.hover();
  const sourceBox = await source.boundingBox();
  if (!sourceBox) throw new Error('Drag-and-drop source not visible');

  const sx = sourceBox.x + sourceBox.width / 2;
  const sy = sourceBox.y + sourceBox.height / 2;

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  // Nudge ~8px down to clear @dnd-kit's 5px activation distance BEFORE
  // resolving the target. Once a drag activates the source collapses to
  // its drag overlay and sibling rows reflow; the target's pre-drag
  // bounding box can land in the gap left behind by a taller source
  // (e.g. a past agenda item with a saved conclusion underneath its
  // name). Re-resolving here keeps the final drop point aimed at the
  // target's current on-screen position. Webkit was reproducibly missing
  // the drop in the taller-source case with the pre-drag coordinates.
  await page.mouse.move(sx, sy + 8, { steps: 2 });

  const liveTargetBox = await target.boundingBox();
  if (!liveTargetBox) {
    await page.mouse.up();
    throw new Error('Drag-and-drop target not visible after activation');
  }
  const tx = liveTargetBox.x + liveTargetBox.width / 2;
  const targetCentreY = liveTargetBox.y + liveTargetBox.height / 2;

  // Aim at the target's FAR edge in the drag direction rather than its
  // centre. @dnd-kit's verticalListSortingStrategy only commits to
  // "insert active after over" once the active rect's centre has crossed
  // the over rect's centre in the drag direction; dropping exactly on
  // the centre is a 50/50 boundary race and reproducibly mis-lands on
  // webkit. Inset by 2px so the drop is unambiguously still over the
  // target (rather than the next item up/down).
  const dragsDown = targetCentreY > sy + 8;
  const ty =
    targetFraction !== undefined
      ? liveTargetBox.y + liveTargetBox.height * targetFraction
      : dragsDown
        ? liveTargetBox.y + liveTargetBox.height - 2
        : liveTargetBox.y + 2;

  // Interpolated path from the post-activation pointer position to the
  // (now re-resolved) target drop point. Multiple sub-steps give
  // @dnd-kit's pointer move stream enough samples to keep the
  // collision-detection hot path stable.
  const steps = 10;
  const startX = sx;
  const startY = sy + 8;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await page.mouse.move(startX + (tx - startX) * t, startY + (ty - startY) * t, { steps: 2 });
  }
  // The drop goes wherever @dnd-kit last found the drag to be, which on a busy
  // machine can be a few moves behind the pointer.
  await caughtUp(page);
  try {
    await beforeDrop?.();
  } finally {
    await page.mouse.up();
  }
}

/** Drag with the mouse from the centre of `locator`, `dy` pixels down (or up, if negative). */
export async function swipe(page: Page, locator: Locator, dy: number) {
  const box = (await locator.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
}

/**
 * Pick up the item whose drag handle has focus, ready for the arrow keys to
 * move it. dnd-kit starts listening for those in a zero-delay timeout after the
 * pick-up, and Chromium handles input ahead of timers, so a key pressed at once
 * can go unheard. A zero-delay timeout of our own runs after dnd-kit's, so once
 * it has, dnd-kit is listening.
 */
export async function pickUpByKeyboard(page: Page) {
  await page.keyboard.press('Space');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/**
 * Expect a tab list's sliding underline to come to rest beneath the named tab.
 * The underline is the one decorative element in the list.
 */
export async function expectTabUnderlined(tabs: Locator, name: string) {
  await expect(async () => {
    const tab = (await tabs.getByRole('tab', { name }).boundingBox())!;
    const underline = (await tabs.locator('[aria-hidden="true"]').boundingBox())!;
    expect(Math.abs(underline.x - tab.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(underline.width - tab.width)).toBeLessThanOrEqual(2);
  }).toPass({ timeout: 5_000 });
}

/** Read a Playwright Download into a UTF-8 string. */
export async function readDownloadedFile(download: Download): Promise<string> {
  const path = await download.path();
  if (!path) throw new Error('Download has no file path (was it cancelled?)');
  return readFile(path, 'utf8');
}

/**
 * Wait until the page has been drawn as it now is. Any transitions that its
 * latest changes start have then begun.
 */
export async function drawn(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * Wait until React has finished with the page's latest pointer events. React
 * updates the page in tasks, which it starts by sending itself messages, so a
 * message sent after one of its own arrives after it, however busy the page is.
 * Waiting for frames, as `drawn` does, promises no such thing. One task can
 * lead to another: for a move of a drag, the first draws it, the second finds
 * the place that it is now over, and the third draws that. Going round 4 times
 * outlasts all 3.
 */
async function caughtUp(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const { port1, port2 } = new MessageChannel();
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => {
        port1.onmessage = resolve;
        port2.postMessage(null);
      });
    }
    port1.close();
  });
}

/**
 * Stand between a page, or every page of a context, and the server, so that a
 * test can break the connection as a restarting server or a failing network
 * would, or slow it down. `rewrite`, if given, can change what the server sends.
 */
export async function interceptSocket(
  target: Page | BrowserContext,
  rewrite: (message: string | Buffer) => string | Buffer = (message) => message,
) {
  /** The page's connections, each with its other half, from here to the server. */
  const connections: { ws: WebSocketRoute; server: WebSocketRoute }[] = [];
  /** What the server has sent since `hold`, to pass on in order, or null when nothing is held. */
  let held: (() => void)[] | null = null;
  /** Settles once the page may connect, which it may unless cut off. */
  let mayConnect = Promise.resolve();
  let allowConnecting = () => {};
  await target.routeWebSocket(/\/socket\.io\//, async (ws) => {
    // While cut off, an attempt to connect again gets no answer, as when the
    // network is down, and goes through once the page may connect. It isn't
    // closed instead, as a browser reports a refused connection with an
    // `error` event, which Socket.IO waits for before it tries again, and
    // Playwright has no way to send one.
    await mayConnect;
    const server = ws.connectToServer();
    connections.push({ ws, server });
    server.onMessage((message) => {
      const pass = () => ws.send(rewrite(message));
      if (held) held.push(pass);
      else pass();
    });
  });
  // A page that has waited long enough for a WebSocket tries long-polling, whose
  // requests are kept waiting in the same way. It may have given up on one by
  // the time that it could go through.
  await target.route(/\/socket\.io\/.*transport=polling/, async (route) => {
    await mayConnect;
    await route.continue().catch(() => {});
  });

  /** Close the page's connections. */
  const close = () => Promise.all(connections.splice(0).map(({ ws }) => ws.close()));
  /** Wait until the page has connected again. */
  const connected = () => expect.poll(() => connections.length, { timeout: 15_000 }).toBeGreaterThan(0);

  return {
    /** Close the page's connection, and wait until it has made another. */
    async drop() {
      await close();
      await connected();
    },
    /**
     * Close the page's connection without the server finding out, as when a
     * laptop changes networks, and wait until it has made another. Returns a
     * function that lets the server find out, as it would in time.
     */
    async strand() {
      const lost = connections.splice(0);
      for (const { ws, server } of lost) {
        ws.onClose(() => {});
        server.onMessage(() => {});
        await ws.close();
      }
      await connected();
      return () => Promise.all(lost.map(({ server }) => server.close()));
    },
    /** Close the page's connection, and keep it from making another until `reconnect`. */
    async cut() {
      mayConnect = new Promise((resolve) => {
        allowConnecting = resolve;
      });
      await close();
    },
    /** Let the page connect again, and wait until it has. */
    async reconnect() {
      allowConnecting();
      await connected();
    },
    /** Keep back everything the server sends, as a slow connection would, until `release`. What the page sends still arrives. */
    hold() {
      held = [];
    },
    /** Let the page have what has been held back, in order. */
    release() {
      const passes = held ?? [];
      held = null;
      for (const pass of passes) pass();
    },
  };
}

/** Participants in a meeting with no browser of their own (see `joinCrowd`). */
export interface Crowd {
  /** Each participant's socket, in the order of their usernames. */
  sockets: Socket<ServerToClientEvents, ClientToServerEvents>[];
  /** The meeting as the first of them found it on joining. */
  state: MeetingState;
  /** Leave the meeting. */
  close: () => void;
}

/**
 * Sign each of `usernames` in over HTTP and join them to the meeting that
 * `page` is in, each on a socket of their own: far quicker than a browser
 * each, for a test that needs a crowd, such as more +1s than fit in a list.
 * The server applies what they send in its own time, so wait for its effect.
 */
export async function joinCrowd(page: Page, meetingId: string, usernames: string[]): Promise<Crowd> {
  const origin = new URL(page.url()).origin;
  const joined = await Promise.all(
    usernames.map(async (username) => {
      const res = await fetch(`${origin}/api/dev/switch-user`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username }),
      });
      const cookie = res.headers
        .getSetCookie()
        .map((setCookie) => setCookie.split(';')[0])
        .join('; ');
      const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(origin, {
        transports: ['websocket'],
        extraHeaders: { cookie },
        parser: msgpackParser,
        auth: { meetingId },
      });
      const state = await new Promise<MeetingState>((resolve, reject) => {
        socket.once('state', resolve);
        socket.once('connect_error', reject);
      });
      return { socket, state };
    }),
  );
  const sockets = joined.map(({ socket }) => socket);
  return { sockets, state: joined[0].state, close: () => sockets.forEach((socket) => socket.disconnect()) };
}
