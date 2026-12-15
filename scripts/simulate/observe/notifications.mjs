// What a page should notify its owner of, from the PRD's list of events, worked
// out from each change that the page has been sent.
//
// A browser without a screen can't show notifications, so the page has a
// recorder in place of the browser's own. `recordNotifications` puts it there.

/* global document, ServiceWorkerRegistration */

import { currentItem, isChair, nextItem, running, started } from '../room.mjs';
import { formatted, squash as squashed } from './shows.mjs';

/**
 * Runs in the page before anything else does. Permission is asked for once, and
 * is always given. What has been shown outlives the page, as it does on a
 * screen, so it's kept in the tab until `Symbol.for('simulation.notifications')`
 * is called, which gives it once.
 */
export const recordNotifications = () => {
  const KEY = 'simulation.notifications';
  const COOKIE = 'simulated-permission=granted';
  const shown = () => JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
  const show = (title, { body = '' } = {}) =>
    sessionStorage.setItem(KEY, JSON.stringify([...shown(), { title, body }]));
  const take = () => {
    const all = shown();
    sessionStorage.removeItem(KEY);
    return all;
  };
  Object.defineProperty(globalThis, Symbol.for(KEY), { value: take });
  globalThis.Notification = class {
    constructor(title, options) {
      show(title, options);
    }
    static get permission() {
      return document.cookie.includes(COOKIE) ? 'granted' : 'default';
    }
    static async requestPermission() {
      document.cookie = `${COOKIE}; path=/`;
      return 'granted';
    }
  };
  ServiceWorkerRegistration.prototype.showNotification = async (title, options) => show(title, options);
};

/** Each event by the title of its notification: what Preferences calls it, and whether it starts switched on. */
export const EVENTS = {
  'It’s your turn to speak': { label: 'When it’s your turn to speak', isOn: true },
  'You’re up next': { label: 'When your queue entry is next', isOn: true },
  'Your agenda item is next': { label: 'When your agenda item is next', isOn: true },
  'Meeting started': { label: 'When the meeting has started', isOn: true },
  'Agenda advanced': { label: 'When the agenda advances', isOn: true },
  'Poll started': { label: 'When a poll has started', isOn: true },
  'Clarifying Question': { label: 'When a Clarifying Question is raised on your topic', isOn: true },
  'Point of Order': { label: 'When a Point of Order is raised', isOn: false },
  'Poll requested': { label: 'When a poll is requested (chairs only)', isOn: false },
  'Over its estimate': { label: 'When the current agenda item goes over its estimate', isOn: false },
};

/** What everybody's notifications start as: off, with the kinds that will be on once they are. */
export const defaultNotifications = () => ({
  isOn: false,
  kinds: Object.fromEntries(Object.entries(EVENTS).map(([title, { isOn }]) => [title, isOn])),
});

/**
 * Whether an item's estimate may have been used up by the time that a page hears
 * of its start. The item has been current before, between 2 chairs who moved on
 * at once, and the time that it took then is its estimate now.
 */
const isMoment = (durationMs) => durationMs > 0 && durationMs < 1_000;

/**
 * What a change from `was` to `is` should notify `viewer` of, in their `zone`. Each
 * has its `title` and what it `says`, and those that the PRD leaves open `may` come.
 * The change is `cause`, the event that the page was sent, if it was only one.
 */
export function notificationsOf(was, is, viewer, zone, cause) {
  const found = [];
  const add = (title, says, may = false) => found.push({ title, says: formatted(says ?? '', zone), may });
  // What somebody is still writing has a topic of its own until they save it,
  // which isn't to be passed off as theirs.
  const topicOf = ({ pending, topic, reason }) => (pending ? '' : (topic ?? reason));
  const raise = (title, entry, may) => {
    add(title, topicOf(entry), may);
    // Several people may say the same, as those who keep the topic that they start with do.
    found.at(-1).about = entry.id;
    if (entry.pending) found.at(-1).unsaid = entry.topic ?? entry.reason;
  };
  const head = ({ queue }) => queue.entries[queue.orderedIds[0]];
  // Undoing Next Speaker puts their entry back, which isn't anything new.
  const added = Object.values(is.queue.entries).filter(
    ({ id, userId }) => !was.queue.entries[id] && id !== was.current.speaker?.id && userId !== viewer,
  );
  // Changing an entry's type raises something, though nothing was added.
  const retyped = Object.values(is.queue.entries).filter(
    ({ id, type, userId }) => was.queue.entries[id] && was.queue.entries[id].type !== type && userId !== viewer,
  );

  // "A chair has called a queue entry you authored, or undone the advancement that ended its turn, so you have the
  // floor. An EOM entry doesn't count […], nor does introducing your own agenda item […]. A chair who calls themselves is
  // not notified about their own action."
  const { speaker } = is.current;
  const isCalled = speaker?.userId === viewer && speaker.source === 'queue' && !speaker.eom;
  if (isCalled && speaker.id !== was.current.speaker?.id && is.operational.lastAdvancementBy !== viewer)
    add('It’s your turn to speak', topicOf(speaker));

  if (head(is)?.userId === viewer && head(is).id !== head(was)?.id) add('You’re up next', topicOf(head(is)));

  const [before, next] = [nextItem(was), nextItem(is)];
  if (next?.presenterIds.includes(viewer)) {
    if (next.id !== before?.id) add('Your agenda item is next', next.name);
    else if (!before.presenterIds.includes(viewer)) add('Your agenda item is next', next.name, true);
  }

  if (running(is) && was.current.agendaItemId !== is.current.agendaItemId) {
    const { name, durationMs } = currentItem(is) ?? {};
    add(started(was) ? 'Agenda advanced' : 'Meeting started', name);
    if (isMoment(durationMs)) add('Over its estimate', name, true);
  }

  if (is.poll && is.poll.startTime !== was.poll?.startTime && is.poll.startChairId !== viewer) {
    add('Poll started', is.poll.topic, was.poll !== undefined);
  }

  if (isChair(is, viewer)) {
    const known = (was.pollRequests ?? []).map(({ id }) => id);
    for (const { id, requesterId, topic } of is.pollRequests ?? []) {
      // Somebody who has just become a chair is shown what was already there.
      if (!known.includes(id) && requesterId !== viewer) add('Poll requested', topic, !isChair(was, viewer));
    }
  }

  if (is.current.topic?.userId === viewer) {
    const isSame = was.current.topic?.userId === viewer;
    for (const entry of added) if (entry.type === 'question') raise('Clarifying Question', entry, !isSame);
    for (const entry of retyped) if (entry.type === 'question') raise('Clarifying Question', entry, true);
  }
  // "It is notified once, as it is raised […]. Nobody is notified about their own." So not as a concluded meeting is
  // given another item, which shows them again to those it hid them from, along with any raised since (see `maySeePoint`).
  const knownPoints = (was.pointsOfOrder ?? []).map(({ id }) => id);
  const isShownAgain = cause === 'pointsOfOrder:visible';
  for (const point of is.pointsOfOrder ?? [])
    if (!knownPoints.includes(point.id) && point.userId !== viewer && !isShownAgain) raise('Point of Order', point);
  return found;
}

/**
 * When the item being discussed will have used up its estimate, if it has one
 * that takes long enough to say (see `isMoment`).
 */
export function overrunsAt(state) {
  const { durationMs } = currentItem(state) ?? {};
  return durationMs && !isMoment(durationMs) ? Date.parse(state.current.agendaItemStartTime) + durationMs : Infinity;
}

/**
 * What `viewer`, in `zone`, may be notified of at any look while the item being
 * discussed has an estimate of only a moment (see `isMoment`): that it has run
 * out. The page finds that out once its clock next moves, before or after a look.
 * "[It] fires once", so not if it did since the item started at `toldOf`.
 */
export function mayHaveRunOut(state, { notifications: { isOn, kinds }, zone }, toldOf) {
  const item = state && currentItem(state);
  if (!isOn || !kinds['Over its estimate'] || !isMoment(item?.durationMs)) return [];
  if (state.current.agendaItemStartTime === toldOf) return [];
  return [{ title: 'Over its estimate', says: formatted(item.name, zone), may: true }];
}

/** As for a page, but a notification's punctuation isn't compared either. */
const squash = (text) => squashed(text).replaceAll('’', "'");

/** Whether the notification `shown` may be the one that was `due`. */
const fits = ({ title, says, unsaid }, shown) =>
  squash(shown.title) === squash(title) &&
  squash(shown.body).includes(squash(says ?? '')) &&
  !(unsaid && squash(shown.body).includes(squash(unsaid)));

/**
 * Pair up what was `due` with what was `shown`, as a map from each to the other.
 * One that is due may fit several that were shown, as one for an entry that is
 * still being written does, and leave another with none if it took the first. So
 * whichever has a partner already gives it up if it can find another. First come
 * those due that have to be shown, and then whatever was shown that is left,
 * which parts none of the former from having a partner.
 */
function pairUp(due, shown) {
  const partners = new Map();
  /** Find `one` a partner among `others`, unless only those that it has `tried` are left. */
  const seat = (one, others, isFit, tried = new Set()) => {
    for (const other of others) {
      if (tried.has(other) || !isFit(one, other)) continue;
      tried.add(other);
      const rival = partners.get(other);
      if (rival && !seat(rival, others, isFit, tried)) continue;
      partners.set(one, other);
      partners.set(other, one);
      return true;
    }
    return false;
  };
  for (const one of due) if (!one.may) seat(one, shown, fits);
  for (const one of shown) if (!partners.has(one)) seat(one, due, (it, other) => fits(other, it));
  return partners;
}

/** How what was `shown` differs from what was `due`, as differences. */
export function unexpected(due, shown) {
  const partners = pairUp(due, shown);
  const missing = due.filter((one) => !one.may && !partners.has(one));
  const extra = shown.filter((one) => !partners.has(one));
  return [
    ...missing.map(({ title, says }) => ({ path: 'missing', expected: `${title}: ${says}`, actual: undefined })),
    ...extra.map(({ title, body }) => ({ path: 'extra', expected: undefined, actual: `${title}: ${body}` })),
  ];
}
