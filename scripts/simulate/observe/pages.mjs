// Looks at people's pages on their behalf, and reports what isn't as it should
// be: what a page says of the meeting has to follow from what it has been sent.

import { unexplained } from '../footprints.mjs';
import {
  ADDABLE,
  ENTRY_TYPES,
  POINT_OF_ORDER,
  concluded,
  conclusionOf,
  differences,
  isChair,
  mayCorrect,
  nextItem,
  running,
  started,
} from '../room.mjs';
import { mayHaveRunOut, unexpected } from './notifications.mjs';
import { Shows, anyOf, line } from './shows.mjs';

/** How long chairs' buttons may pause for when the head of the queue changes, with the 400 ms after a press. */
const PAUSE_MS = 2_500;

/**
 * How far behind the clock a page's totals for sessions may be, which catch up
 * "at least every 15 seconds". What they are as of isn't said, so each is tried.
 */
const TOTALS_BEHIND_MS = [0, 3_000, 6_000, 9_000, 12_000, 15_000];

/** What an entry that is being moved may say that it would become. */
const BECOMES = Object.values(ENTRY_TYPES).map((type) => `Becomes ${type}`);

/** What a browser logs of every request that fails or is refused, which is checked elsewhere. */
const EXPECTED_COMPLAINTS = /^logged (Failed to load resource|WebSocket connection to)/;

/**
 * Whether the agenda should be open beside the queue: "open whenever the window
 * has room", which is from 1152 px, until somebody closes it, and never "while
 * the agenda has no items, once the meeting has concluded, and in presentation
 * mode".
 */
const hasAgendaBeside = ({ state, hasClosedAgenda }, { tab, width, isPresenting }) =>
  tab === 'Queue' &&
  width >= 1152 &&
  !hasClosedAgenda &&
  !isPresenting &&
  !concluded(state) &&
  state.agenda.some(({ kind }) => kind !== 'session');

/**
 * What is wrong with which link a list of contents marks, given where its
 * sections are in the tab's view, which is `height` px high. "Of the sections
 * that start in the upper half of the tab's visible area, that is the first one
 * wholly on the screen, or, if there is none, the last one, as long as any of
 * it is on the screen." Once scrolled to the end, "the section whose link was
 * followed stays marked while its start is on the screen."
 */
function contentsWrong(contents) {
  if (!contents) return [];
  const { marked, sections, height, isAtEnd, followed } = contents;
  // Sizes are rounded, so what is about on an edge may count as on either side of it.
  const possible = [-1.5, 0, 1.5].map((give) => {
    const isInView = (at) => at >= -give && at < height + give;
    if (isAtEnd && sections.some(({ id, top }) => id === followed && isInView(top))) return followed;
    const upper = sections.filter(({ top }) => top < height / 2 + give);
    const whole = upper.find(({ top, bottom }) => top >= -give && bottom <= height + give);
    const last = upper.at(-1);
    return (whole ?? (last && last.bottom > give ? last : undefined))?.id;
  });
  return possible.includes(marked) ? [] : [{ path: 'contents.marked', expected: possible[1], actual: marked }];
}

/**
 * What is wrong with where the agenda is scrolled to while it's presented, which
 * nobody in a simulated meeting scrolls by hand: "the current item, the one before it,
 * and the one after it are all on the screen", unless "the names are too long
 * for all 3 items to fit". "While it is paused, the list shows the item that it
 * will resume with as if that were current. Once the meeting has concluded, it
 * shows the last item as if that were still current." `rows` has where each is in
 * the view, `height` px high.
 */
function presentedWrong(presented, state) {
  if (!presented || !started(state)) return [];
  const { rows, height } = presented;
  const { agenda, current } = state;
  const items = agenda.filter(({ kind }) => kind === 'item');
  const followed = current.agendaItemId ?? (nextItem(state) ?? items.at(-1))?.id;
  const at = agenda.findIndex(({ id }) => id === followed);
  if (at === -1 || rows.length !== agenda.length) return [];
  const isItem = (i) => agenda[i].kind === 'item';
  const previous = [...agenda.keys()].slice(0, at).findLast(isItem);
  const next = [...agenda.keys()].slice(at + 1).find(isItem);
  const last = next ?? at;
  // Whichever is the earliest to start from that has the next one fit, the last being all that can be had.
  const first = [previous, at].find((i) => i !== undefined && rows[last].bottom - rows[i].top <= height);
  const isInView = ({ top, bottom }) => top >= -2 && bottom <= height + 2;
  const missing = first === undefined ? [] : [first, at, last].filter((i) => !isInView(rows[i]));
  return [...new Set(missing)].map((i) => ({
    path: `presented agenda.${i}`,
    expected: `in view, which is ${Math.round(height)} px high`,
    actual: `from ${Math.round(rows[i].top)} to ${Math.round(rows[i].bottom)} px`,
  }));
}

/**
 * What a page looks like and what it's made of, by the names of the files to keep
 * them in. It goes without either that the page doesn't give, as a page that has
 * stopped answering doesn't, because what led to this is what has to be reported.
 */
export async function pictureOf(page) {
  const [drawn, made] = await Promise.allSettled([page.screenshot(), page.content()]);
  return {
    ...(drawn.status === 'fulfilled' && { 'page.png': drawn.value }),
    ...(made.status === 'fulfilled' && { 'page.html': made.value }),
  };
}

/** What a phone's sheet says to whoever writes something new in it: an entry, or a point of order. */
function sheetNote({ id, type }, { state }) {
  // "[…] or, once the meeting has concluded, 'The chairs can see that you’ve raised one.'"
  if (type === POINT_OF_ORDER) return `The ${concluded(state) ? 'chairs' : 'meeting'} can see that you’ve raised one.`;
  return state.current.speaker?.id === id ? 'You’ve been called.' : 'You’re already in the queue';
}

/**
 * What is wrong with where a phone has new entries and points of order written:
 * "in a dialog along the bottom of the screen", for a point of order "over
 * whichever tab is open", and for an entry over the Queue tab. "If another dialog
 * is open when there is something to write, this one waits for it to close."
 */
function sheetWrong({ sheet, isPhone, isPresenting, tab, dialogs }, link) {
  const due = link.writing.filter(({ type }) => type === POINT_OF_ORDER || tab === 'Queue');
  if (!isPhone || isPresenting || due.length === 0 || (sheet === undefined && dialogs.length > 0)) return [];
  const found = due.some((one) => sheet?.name === ADDABLE[one.type] && sheet.says.includes(sheetNote(one, link)));
  if (found) return [];
  const should = due.map((one) => `${ADDABLE[one.type]}: ${sheetNote(one, link)}`).join(' or ');
  return [{ path: 'sheet', expected: should, actual: sheet && `${sheet.name}: ${sheet.says}` }];
}

export class PageObserver {
  /** What was wrong at the last look at each page, even after a reload, which isn't reported again until it has been right. */
  #known = new WeakMap();

  /** Which rules of layout were broken at the last look at each page, and where. */
  #broken = new WeakMap();

  /**
   * `report` takes a problem, `logOf` gives the log of a meeting, `isLogBroken`
   * says whether the server has lost some of it, `lastActivityOf` gives when the
   * server has a meeting last changing, and `reload` loads somebody's page again.
   */
  constructor({ report, logOf, isLogBroken, lastActivityOf, now, reload }) {
    Object.assign(this, { report, logOf, isLogBroken, lastActivityOf, now, reload });
  }

  /**
   * Look at `link`'s page, and report whatever is wrong with it. If its owner
   * `hasActed` since the last look, what is the page's own may have changed. If
   * all that they did was to come back to what they were writing, they `isBack`.
   * Says whether the page had to be loaded again, which it isn't unless it `mayReload`.
   */
  async look(link, hasActed, { mayReload = true, isBack = false } = {}) {
    const reading = await link.look();
    this.#checkComplaints(link);
    this.#checkNotifications(link, reading);
    await this.#checkLayout(link, reading);
    this.#checkOwn(link, reading, { hasActed, isBack });
    const all = this.#compare(link, reading);
    const known = this.#known.get(link) ?? [];
    const wrong = all.filter(({ path }) => !known.includes(path));
    this.#known.set(
      link,
      all.map(({ path }) => path),
    );
    if (wrong.length === 0) return false;

    const picture = await pictureOf(link.page);
    if (!mayReload) {
      this.#reportWrong(link, wrong, { picture, reading });
      return false;
    }
    // As anybody would, they try again with a fresh page.
    await this.reload(link.person);
    const after = this.#compare(link, await link.look());
    const lasts = wrong.filter(({ path }) => after.some((other) => other.path === path));
    this.#known.set(
      link,
      after.map(({ path }) => path),
    );
    link.lookedAt = undefined;
    const afterReload = lasts.length === 0 ? 'A reload puts it right' : 'A reload doesn’t help';
    this.#reportWrong(link, wrong, { afterReload, picture, reading });
    return true;
  }

  #reportWrong(link, wrong, details) {
    this.report({
      at: this.now(),
      noticedBy: link.person.name,
      what: `the page is wrong about: ${[...new Set(wrong.map(({ path }) => path.split('.')[0]))].join(', ')}`,
      differences: wrong,
      ...details,
    });
  }

  /** Report what the page has thrown, or logged as an error. */
  #checkComplaints(link) {
    for (const complaint of link.complaints.splice(0)) {
      if (EXPECTED_COMPLAINTS.test(complaint)) continue;
      this.report({ at: this.now(), noticedBy: link.person.name, what: `their page ${complaint}`, differences: [] });
    }
  }

  /** Report each rule of layout that the page has started to break since the last look. */
  async #checkLayout(link, { broken, own }) {
    const known = this.#broken.get(link) ?? [];
    const keyed = broken.map((one) => ({ ...one, key: `${one.rule}: ${one.where}` }));
    this.#broken.set(
      link,
      keyed.map(({ key }) => key),
    );
    const added = keyed.filter(({ key }) => !known.includes(key));
    if (added.length === 0) return;
    this.report({
      at: this.now(),
      noticedBy: link.person.name,
      what: `something on the page ${[...new Set(added.map(({ rule }) => rule))].join(', and something ')}`,
      differences: added.map(({ where, details }) => ({ path: where, expected: undefined, actual: details })),
      picture: await pictureOf(link.page),
      reading: { own },
    });
  }

  /** Check that the page has notified its owner of what it should have since the last look, and of nothing else. */
  #checkNotifications(link, { notified, diary }) {
    const runOut = mayHaveRunOut(link.state, link.person, link.toldRunOut);
    const differences = unexpected([...link.due.splice(0), ...runOut], notified);
    if (runOut.length > 0 && notified.some(({ title }) => title === runOut[0].title)) {
      link.toldRunOut = link.state.current.agendaItemStartTime;
    }
    if (differences.length === 0) return;
    const what = 'their page gave them the wrong notifications';
    this.report({ at: this.now(), noticedBy: link.person.name, what, differences, diary });
  }

  /** Check that what is the page's own hasn't changed without a reason. */
  #checkOwn(link, { shows, own, diary }, { hasActed, isBack }) {
    const last = link.lookedAt;
    const seen = last?.seen ?? new Map();
    const isSamePage = last?.page === link.page;
    const closedEditors = isSamePage ? last.closedEditors : new Map();
    link.lookedAt = {
      own,
      state: link.state,
      // What was typed in each editor that closed as its turn was cut short, by the ID of the entry.
      closedEditors,
      // Which entries the question of whether to delete one may be about.
      deleting: this.#showsFor(link, own).asksAbout(shows['asks to delete']),
      deletingFromAgenda: this.#showsFor(link, own).asksAboutOnAgenda(shows['asks to delete from the agenda']),
      // The same for which items a dialog with a saved queue may be for.
      savingQueueFor: this.#showsFor(link, own).savesQueueFor(shows['saves a queue']),
      // Whether they may have their pointer over the results of a poll, which then stay.
      mayLinger: own.closedPoll !== undefined && (hasActed || last?.mayLinger === true),
      isAdmin: link.isAdmin,
      reading: link.reading,
      page: link.page,
      // When each message was first seen.
      seen: new Map(own.messages.map((text) => [text, seen.get(text) ?? this.now()])),
    };
    if (!isSamePage) return;
    const all = unexplained(last.own, own, {
      was: last.state,
      is: link.state,
      deleting: last.deleting,
      deletingFromAgenda: last.deletingFromAgenda,
      savingQueueFor: last.savingQueueFor,
      closedPoll: link.closedPoll,
      mayLinger: last.mayLinger,
      now: this.now(),
      closedEditors,
      hasActed,
      isBack,
      viewer: link.person.key,
      zone: link.person.zone,
      isAdmin: link.isAdmin,
      wasAdmin: last.isAdmin,
      mayCorrect: (state) => mayCorrect(state, link.person.key, this.#startOf(link, link.correcting)),
      isCorrecting: link.correcting !== undefined,
      hasRead: link.reading !== undefined && link.reading !== last.reading,
      ageOf: (text) => this.now() - seen.get(text),
    });
    // Whoever has done something may have changed anything, though only their preferences change what their browser keeps.
    const mayHaveChanged = ({ path }) =>
      !path.startsWith('reopened.') && (!path.startsWith('stored.') || link.person.setsPreferences);
    const changes = hasActed ? all.filter((change) => !mayHaveChanged(change)) : all;
    if (changes.length === 0) return;
    this.report({
      at: this.now(),
      noticedBy: link.person.name,
      what: `while they did nothing${hasActed ? ' to what it keeps' : ''}, their page changed its ${[...new Set(changes.map(({ path }) => path.split('.')[0]))].join(', ')}`,
      differences: changes,
      diary,
      reading: { was: last.own, own },
    });
  }

  /** The log as somebody's page has been sent it. */
  #logFor({ meetingId, logEndsAt }) {
    const log = this.logOf(meetingId);
    return logEndsAt === undefined ? log : log.slice(0, log.findIndex(({ id }) => id === logEndsAt) + 1);
  }

  /** The entry of the log that says how the item started whose end is the entry `finishedId`, if anything is. */
  #startOf(link, finishedId) {
    return finishedId && conclusionOf(this.#logFor(link), finishedId)?.started;
  }

  /** What `link`'s page should show, laid out as it is, where `shows` is what it does, and `asOf` when its totals are from. */
  #showsFor(link, own, shows = {}, asOf = this.now()) {
    return new Shows({
      state: link.state,
      log: this.#logFor(link),
      lastActivity: this.lastActivityOf(link.meetingId),
      now: this.now(),
      asOf,
      viewer: link.person.key,
      zone: link.person.zone,
      isAdmin: link.isAdmin,
      connections: link.connections,
      isOutdated: link.isOutdated,
      tab: own.tab,
      beside: hasAgendaBeside(link, own),
      layout: own,
      menus: shows.menus ?? [],
      shown: shows.queue?.length,
      savedTopics: link.person.savedTopics,
      isPausing: this.now() - link.pausedAt < PAUSE_MS,
      arePointsPausing: this.now() - link.pointsPausedAt < PAUSE_MS,
      isWriting: link.isWriting,
      closedPoll: link.closedPoll,
      isPollNew: this.now() - link.pollSince < PAUSE_MS,
      reading: link.reading,
      expanded: (shows.log ?? []).map(({ isExpanded, isQueueOpen }) => ({ isExpanded, isQueueOpen })),
    });
  }

  /** Whatever is wrong with what a page shows, as differences from what it should. */
  #compare(link, reading) {
    let least;
    for (const behind of running(link.state) ? TOTALS_BEHIND_MS : [0]) {
      const wrong = this.#compareAsOf(link, reading, this.now() - behind);
      if (!least || wrong.length < least.length) least = wrong;
      if (wrong.length === 0) break;
    }
    return least;
  }

  #compareAsOf(link, { shows, own }, asOf) {
    const should = this.#showsFor(link, own, shows, asOf);
    const expected = should.all;
    // A poll may have been put away, and a row may be a form for now. Both are
    // for the checks of what only this page has.
    if (!shows.poll) delete expected.poll;
    if (!shows['closed poll']) delete expected['closed poll'];
    if (!shows.manage) delete expected.manage;
    // It closes while another tab is open, and keeps what has been ticked.
    if (!shows['import agenda']) delete expected['import agenda'];
    // Where the tab is scrolled to is too, and `readLayout` says whether these should be there.
    for (const part of ['now strip', 'lines over the queue']) if (!shows[part]) delete expected[part];
    if (!shows['agenda controls']) delete expected['agenda controls'];
    // Whose removal awaits confirmation is up to whoever has it open.
    shows.manage?.forEach((row, i) => {
      if (/^Remove .* as a chair\?$/.test(row.says) && expected.manage[i]) expected.manage[i] = row;
    });
    if (this.isLogBroken()) for (const part of ['log', 'log notice', 'log ends']) expected[part] = shows[part];
    for (const section of ['prologue', 'epilogue']) {
      if (shows[section]?.isEdited) expected[section] = shows[section];
    }
    const { queue = [], agenda = [], ...rest } = expected;
    const { key } = link.person;
    // Having a form open for something is the page's own affair, as long as it's theirs to change.
    const mayEdit = (id) => isChair(link.state, key) || link.state.queue.entries[id]?.userId === key;
    // Whoever had an entry open as it was called still has, as its author does until they have written it.
    const { speaker } = link.state.current;
    const mayEditTurn = speaker?.source === 'queue' && (speaker.userId === key || isChair(link.state, key));
    const isShown = own.tab === 'Queue' && !own.isPresenting;
    const mustEditTurn = speaker && link.isWriting(speaker.id) && isShown && !own.isPhone;
    const { pointsOfOrder } = link.state;
    const ownPoint = pointsOfOrder?.find(({ userId }) => userId === key);
    expected['points of order']?.rows.forEach((row, i) => {
      const shown = shows['points of order']?.rows[i];
      if (shown?.isEdited) expected['points of order'].rows[i] = { ...shown, isEdited: ownPoint !== undefined };
    });
    expected.log?.forEach((part, i) => {
      if (shows.log?.[i]?.isEdited) expected.log[i] = { ...shows.log[i], isEdited: should.correctable.has(part) };
    });
    const isTurnWrong = own.isTurnEdited ? !mayEditTurn : mustEditTurn;
    return [
      ...sheetWrong(own, link),
      ...(isTurnWrong ? [{ path: 'speaking.isEdited', expected: !own.isTurnEdited, actual: own.isTurnEdited }] : []),
      ...contentsWrong(own.contents),
      ...presentedWrong(own.presented, link.state),
      ...differences(rest, omit(shows, 'queue', 'agenda')),
      ...this.#compareRows('queue', queue, shows.queue ?? [], (row, should) => {
        if (row.isEdited) return { ...row, id: should.id, isEdited: mayEdit(should.id) };
        // A row that's held also says which type it would take where it is.
        return {
          ...should,
          isHeld: row.isHeld,
          says: row.isHeld ? line(should.says, anyOf('', ...BECOMES)) : should.says,
        };
      }),
      ...this.#compareRows(
        'agenda',
        agenda,
        (shows.agenda ?? []).filter(({ isNew }) => !isNew),
        (row, should) => (row.isEdited ? { ...row, isEdited: isChair(link.state, key) } : { ...row, ...should }),
      ),
    ];
  }

  #compareRows(name, expected, actual, shouldBe) {
    if (expected.length !== actual.length) {
      return [{ path: `${name}.length`, expected: expected.length, actual: actual.length }];
    }
    return actual.flatMap((row, i) => differences(shouldBe(row, expected[i]), row, `${name}.${i}`));
  }
}

const omit = (object, ...keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
