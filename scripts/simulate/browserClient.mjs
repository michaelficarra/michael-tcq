// A participant who takes part through the app itself, in a real browser.

/* global document, requestIdleCallback, requestAnimationFrame, addEventListener, reportError, CSSTransition */

import { EventEmitter } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { applyDelta, followMeeting } from '@tcq/shared';
import { notificationsOf, overrunsAt, recordNotifications } from './observe/notifications.mjs';
import { look } from './observe/page.mjs';
import { formatted } from './observe/shows.mjs';
import { PAGE_FAULTS } from './pageFaults.mjs';
import { PageNetwork, TIME_COOKIE } from './pageNetwork.mjs';
import { Reading } from './reading.mjs';
import { isChair, nextItem, unwrittenIn } from './room.mjs';
import { CannotGoOn, within } from './serverProcess.mjs';

/** Socket.IO's types of message. */
const EVENT = 2;
const ACK = 3;

/** How long, in real time, a step on a page may take before it counts as impossible, on a busy computer. */
const STEP_MS = 20_000;

/** How long a page may take to load and show what was asked for, in real time, on a busy computer. */
const LOADS = { timeout: 60_000 };

/** How long a page may take to answer a question, in real time, before it's asked again. */
const ANSWERS_WITHIN_MS = 10_000;

/** How long a page may take, in real time, to send what its owner has just done. */
const SENDS_WITHIN_MS = 1_000;

/** How many frames something may be on the move for before nobody waits any longer. */
export const STILL_WITHIN = 120;

/** Where a page keeps its real `requestAnimationFrame` and `requestIdleCallback`, as the stopped clock replaces them. */
const keepRealFrames = () => {
  const real = requestAnimationFrame.bind(globalThis);
  Object.defineProperty(globalThis, Symbol.for('simulation.nextFrame'), { value: () => new Promise(real) });
  const whenIdle = requestIdleCallback.bind(globalThis);
  Object.defineProperty(globalThis, Symbol.for('simulation.whenIdle'), { value: whenIdle });
};

/**
 * Starts a new document's clock at the time that its address was asked for.
 *
 * Playwright's own way of moving a page's clock keeps every move, and repeats
 * them all in each document that follows. That would take longer with every
 * step, and would go wrong whenever a page loads again half-way through a move.
 * So Playwright only stops the clock, and this and `runClockTo` move it.
 */
const startClock = (cookie) => {
  const [, time] = document.cookie.match(new RegExp(`${cookie}=(\\d+)`)) ?? [];
  if (time) globalThis.__pwClock.controller.setSystemTime(Number(time));
};

/**
 * Runs in a page before anything else, so that every answer it's given is read
 * to its end. The server has browsers keep no copy of the API's answers, and
 * Chromium takes a request for one to go on until the page has read it, which
 * the app has no reason to do with one that says only that nobody is signed in.
 */
const readEveryAnswer = () => {
  const { fetch } = globalThis;
  globalThis.fetch = async (...request) => {
    const response = await fetch(...request);
    // The connection may be lost before all of it has come, which is for whoever asked to deal with.
    response
      .clone()
      .arrayBuffer()
      .catch(() => {});
    return response;
  };
};

/** How much of a long wait a page goes through before it says how far it has got. Its timers may run every second. */
const AT_ONCE_MS = 60 * 60 * 1000;

/**
 * Runs in a page, to move its clock to `time`, or `atOnce` closer to it, and do
 * whatever comes due on the way. Gives the time that it is there afterwards.
 *
 * A page outside the meeting asks the server for news every few seconds. Over a
 * long wait it's treated as one that has slept, and asks only once.
 */
const runClockTo = async ({ time, atOnce }) => {
  const behind = time - Date.now();
  const { controller } = globalThis.__pwClock;
  const isInMeeting = document.querySelector('[role=tablist][aria-label="Meeting views"]') !== null;
  if (behind > 10_000 && !isInMeeting) {
    await controller.fastForward(behind).catch(reportError);
    return Date.now();
  }
  // The clock keeps what its timers throw to itself, where nobody would hear of it.
  if (behind > 0) await controller.runFor(Math.min(behind, atOnce)).catch(reportError);
  return Date.now();
};

/** Runs in a page whose computer has slept until `time`. What came due meanwhile happens now, and only once. */
const wakeAt = (time) => globalThis.__pwClock.controller.fastForward(time - Date.now()).catch(reportError);

/**
 * Runs in a page before anything else, so that what it leaves to chance is up to
 * `seed`, by Mulberry32. Each place in the page's code that asks has numbers of
 * its own, as how often some of them ask is up to the computer: Socket.IO draws
 * one for every poll, and others for how long to wait before connecting again.
 */
const seedChance = (seed) => {
  const states = new Map();
  Math.random = () => {
    const place = new Error().stack.split('\n')[2];
    const state = ((states.get(place) ?? seed) + 0x6d2b79f5) | 0;
    states.set(place, state);
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** How long a page waits, in real time, to hear that its network has turned away a WebSocket (see `PageNetwork`). */
const FAILS_WITHIN_MS = 1_000;

/**
 * Runs in a page, until it has run whatever was waiting for its turn. Each turn
 * may lead to another, and React spreads a long piece of work over many.
 */
const takeTurns = async (failsWithin) => {
  const whenIdle = globalThis[Symbol.for('simulation.whenIdle')];
  const nextFrame = globalThis[Symbol.for('simulation.nextFrame')];
  const failing = globalThis[Symbol.for('simulation.failingSockets')];
  if (failing?.size > 0) {
    // Only the times of real frames move on while the page's clock is stopped.
    const since = await nextFrame();
    for (let now = since; failing.size > 0 && now - since < failsWithin;) now = await nextFrame();
  }
  for (let turn = 0; turn < 2; turn++) {
    const { port1, port2 } = new MessageChannel();
    await new Promise((resolve) => {
      port1.onmessage = resolve;
      // Nothing else would keep it until the message arrives.
      globalThis[Symbol.for('simulation.port')] = port1;
      port2.postMessage(null);
    });
    await new Promise((resolve) => {
      whenIdle(resolve, { timeout: 1000 });
      // Chromium doesn't always notice that a page is idle if it has nothing to draw.
      nextFrame();
    });
  }
};

/**
 * Has a page keep a diary of the last things to happen on it that nothing else
 * records, which can say why something closed or lost the focus.
 */
const keepDiary = () => {
  const diary = [];
  Object.defineProperty(globalThis, Symbol.for('simulation.diary'), { value: diary });
  const nameOf = ({ ariaLabel, id, className, textContent, nodeName }) =>
    `${nodeName?.toLowerCase()} ${(ariaLabel || id || textContent || String(className ?? '')).trim().slice(0, 50)}`;
  const note = (what) => {
    diary.push(`${new Date().toISOString().slice(11, 23)} ${what}`);
    if (diary.length > 30) diary.shift();
  };
  const options = { capture: true, passive: true };
  const rangeOf = ({ scrollHeight, clientHeight }) => scrollHeight - clientHeight;
  const noteScroll = ({ target }) =>
    note(`${nameOf(target)} scrolled to ${Math.round(target.scrollTop)} of ${rangeOf(target)}`);
  addEventListener('scroll', noteScroll, options);
  addEventListener('resize', () => note('the window was resized'), options);
  addEventListener('focusin', ({ target }) => note(`${nameOf(target)} got the focus`), options);
  addEventListener('focusout', ({ target }) => note(`${nameOf(target)} lost the focus`), options);
  addEventListener('pointerdown', ({ target }) => note(`${nameOf(target)} was pressed`), options);
  addEventListener('keydown', ({ key }) => note(`${key} was pressed`), options);
  addEventListener('toggle', ({ target, newState }) => note(`${nameOf(target)} became ${newState}`), options);
  addEventListener('close', ({ target }) => note(`${nameOf(target)} closed`), options);
};

/**
 * Runs in the page, until 2 frames in a row find nothing on the move. Scrolling
 * and transitions take real time, even while the page's clock is stopped, and
 * the page hears of any scrolling with the next real frame.
 */
export const untilStill = async (frames) => {
  let last;
  for (let i = 0; i < frames; i++) {
    await globalThis[Symbol.for('simulation.nextFrame')]();
    const moving = document.getAnimations().filter((animation) => animation instanceof CSSTransition).length;
    const now = [...document.querySelectorAll('*')].reduce((sum, { scrollTop }) => sum + scrollTop, 0);
    if (moving === 0 && now === last) return;
    last = now;
  }
};

/** What a notification that one's entry is first in the queue says. */
const UP_NEXT = 'You’re up next';
const ITEM_NEXT = 'Your agenda item is next';

/** How long the server may take to settle where a page has moved an entry to. */
const MOVES_FOR_MS = 1_000;

/** What each provider's button on the login page says. */
const SIGNS_IN = {
  github: /GitHub/,
  google: /Google/,
  microsoft: /Microsoft/,
  discord: /Discord/,
  orcid: /ORCID/,
};

/** Type `text` into the field for joining a meeting, and join it. */
async function join(page, text) {
  await page.getByLabel('Meeting link or ID').fill(text);
  await page.getByRole('button', { name: 'Join', exact: true }).click();
}

/** The ways back into a meeting, given how to open a page of the app, and the meeting's ID and title. */
export const WAYS_IN = {
  'by its link': (open, id) => open(`/meeting/${id}`),
  'by its link in capitals': (open, id) => open(`/meeting/${id.toUpperCase()}`),
  'by its ID on the home page': async (open, id) => join(await open('/'), id),
  'by its ID in capitals': async (open, id) => join(await open('/'), ` ${id.toUpperCase()} `),
  'by pasting a link to it': async (open, id) =>
    join(await open('/'), `https://example.com/meeting/${id}?from=elsewhere#log`),
  'from the list on the home page': async (open, id, title) => {
    const page = await open('/');
    await page.getByRole('listitem').getByRole('link', { name: title, exact: true }).first().click();
  },
  'by a mistyped link, put right': async (open, id) => {
    const page = await open(`/meeting/${id}s`);
    await page.getByRole('heading', { name: `There’s no meeting called “${id}s”` }).waitFor(LOADS);
    await join(page, id);
  },
};

/**
 * One browser, with a page open on the meeting. To the rest of the simulation
 * it is a connection like an API client's: it has the meeting as the page has
 * been sent it, and what the page has sent.
 */
export class BrowserLink {
  sent = [];
  refusals = [];
  /** Its log is checked by what the page shows. */
  hasLog = false;
  state = null;
  connected = false;
  /** What the page has complained of in its console, or thrown. */
  complaints = [];

  /** Given the meeting as the page had it and as it has it now, at each change, for whoever has to keep up with them. */
  onChange;
  /** What the page should have notified its owner of since somebody last looked, as `notificationsOf` gives it. */
  due = [];
  /** When the item had started whose estimate of a moment the page last said had run out (see `mayHaveRunOut`). */
  toldRunOut;

  /**
   * The IDs of the entries and points of order that were added in this tab, and
   * left to be written. "The editor opens only in the window that the entry was
   * added in", and "refreshing the page opens the editor again".
   */
  #addedHere = new Set();
  /** Those that the page's owner has started to write, as far as the page has heard, oldest first. */
  composed = [];
  /** Called with whatever the page sends, as it does. */
  onSend;

  /** The meeting as the page had it when it last sent something. */
  sentFrom;

  /** When something last changed that makes chairs' buttons pause for a moment. */
  pausedAt = 0;
  /** The same for the buttons on points of order. */
  pointsPausedAt = 0;
  /** When the page was first sent the poll that is running, if one is. */
  pollSince = 0;
  /**
   * The last poll as it was when it closed, with the time that it did, until
   * another starts or the page is sent the meeting afresh, when "both can find it
   * in the log".
   */
  closedPoll = null;
  /** When the page last moved an entry of the queue. */
  #movedAt = 0;

  #options;
  #onAnswer;
  /** Whether the pages' clocks are on the move. */
  #isPassingTime = false;
  #isAsleep = false;
  #follower;
  /** Whether the page has its owner for an admin, as they were when it loaded. */
  isAdmin;
  /** Whether its owner has closed the agenda beside the queue, which is open whenever a page loads. */
  hasClosedAgenda = false;
  /** What its owner is choosing from, as a `Reading`, once an agenda has been read that they want to import. */
  reading;
  /** The ID of the entry of the log whose conclusion its owner is correcting, while they are. */
  correcting;
  /** Which version of TCQ the page is from. */
  #loadedVersion;
  #socket = new EventEmitter();
  #awaiting = new Map();

  constructor(options) {
    this.#options = options;
    this.person = options.person;
    this.meetingId = options.meetingId;
    this.caller = options.person.key;
    this.network = new PageNetwork(options.server, this.caller, {
      onSent: (message) => this.#onSent(message),
      onReceived: (message) => this.#onReceived(message),
      onClosed: () => {
        this.connected = false;
        this.#follower?.reset();
        this.#awaiting.clear();
        this.#onAnswer?.();
      },
      onAsked: ({ url }) => {
        if (url.endsWith('/import-agenda') && this.reading) this.reading.sentWith = this.state.agenda;
      },
      onAnswered: ({ url }, answer) => this.#followImport(url, answer),
    });
    this.#follow();
  }

  get traffic() {
    return this.network.traffic;
  }

  get connectionIds() {
    return this.network.connectionIds;
  }

  get isOpening() {
    return this.network.isOpening;
  }

  /** Every request that could change something, oldest first. */
  get requests() {
    return this.network.asked;
  }

  /** Changes whenever the page does anything that the rest of the simulation can see. */
  get activity() {
    return `${this.network.requestCount}/${this.sent.length}/${[...this.traffic.values()].join()}`;
  }

  /** Whether the page has yet to be sent the meeting. */
  get isJoining() {
    return !this.connected;
  }

  /** Whether the page was loaded before the server was last deployed, and has been told so. */
  get isOutdated() {
    return this.connected && this.#loadedVersion !== this.#options.server.version;
  }

  /**
   * The ID of the last entry of the log that the page has been sent, or null if it
   * has been sent none, where entries after it are held from the page.
   */
  get logEndsAt() {
    const next = this.network.heldMessages.find(({ type, data }) => type === EVENT && data[0] === 'log:appended');
    return next?.data[1].afterId;
  }

  get behindBy() {
    return this.network.behindBy;
  }

  /** The meeting as its owner sees it, which is as the page has it. */
  get seen() {
    return this.state;
  }

  /** Have nothing that the server sends reach the page until `catchUp`. */
  lag() {
    this.network.hold();
  }

  catchUp() {
    this.network.release();
  }

  /** Keep up with the dialog that asks what to add from an agenda, by what the page is told of it. */
  #followImport(url, { status, body }) {
    const mayImport = this.state && isChair(this.state, this.person.key);
    if (/\/read-agenda(-file)?$/.test(url) && status === 200 && mayImport) this.reading = new Reading(body.entries);
    if (!url.endsWith('/import-agenda') || !this.reading) return;
    if (status === 200) this.reading = undefined;
    else this.reading.sentWith = undefined;
  }

  /** Keep up with the meeting by what has reached the page. */
  #follow() {
    const socket = {
      on: (event, listener) => this.#socket.on(event, listener),
      off: (event, listener) => this.#socket.off(event, listener),
      // The page asks for itself, so this has nothing to ask for.
      emit: () => {},
    };
    this.#follower = followMeeting(socket, (update) => {
      const before = this.state;
      this.state = update.type === 'state' ? update.meeting : applyDelta(this.state, update);
      if (!isChair(this.state, this.person.key)) this.reading = undefined;
      this.onChange?.(before, this.state);
      for (const { id } of this.writing) if (!this.composed.includes(id)) this.composed.push(id);
      this.#notify(before, update.type === 'state' || this.#isBehind, update.type);
      const pauses = ({ queue, current, pollRequests }) =>
        JSON.stringify([queue.orderedIds[0], current.speaker, current.paused?.since, pollRequests]);
      if (before && pauses(before) !== pauses(this.state)) this.pausedAt = Date.now();
      // What moves them is "also […] its reason" being "written or reworded, if that takes more or fewer lines".
      const points = ({ pointsOfOrder = [] }) => JSON.stringify(pointsOfOrder.map(({ id, reason }) => [id, reason]));
      if (before && points(before) !== points(this.state)) this.pointsPausedAt = Date.now();
      const { poll } = this.state;
      if (poll && (update.type === 'state' || poll.startTime !== before?.poll?.startTime)) this.pollSince = Date.now();
      if (poll || update.type === 'state') this.closedPoll = null;
      else if (before?.poll) this.closedPoll = { ...before.poll, closedAt: Date.now() };
    });
    const requests = () => this.state.pollRequests ?? [];
    const withRequests = (pollRequests, users) => {
      this.pausedAt = Date.now();
      const before = this.state;
      this.state = {
        ...this.state,
        users: { ...this.state.users, ...users },
        pollRequests: pollRequests.length > 0 ? pollRequests : undefined,
      };
      this.#notify(before, this.#isBehind);
    };
    this.#socket.on('poll:requested', ({ request, users }) => {
      const others = requests().filter(({ requesterId }) => requesterId !== request.requesterId);
      withRequests([...others, request], users);
    });
    this.#socket.on('poll:requestRemoved', ({ id }) => withRequests(requests().filter((request) => request.id !== id)));
    this.#socket.on('error', (message) => this.refusals.push(message));
    this.#socket.on('activeConnections', (count) => (this.connections = count));
  }

  /** Wait for the page to have sent `count` messages in all, or for as long as it could reasonably take. */
  async hasSent(count) {
    // However slow the page is, it has had its turn by then.
    await this.rest();
    for (const since = performance.now(); this.sent.length < count; await setTimeout(2))
      if (!this.connected || performance.now() - since > SENDS_WITHIN_MS) return;
  }

  /** Whether an answer is still to come to something that the page has sent, from the `first`th message on. */
  isAwaiting(first) {
    const isDone = ({ expectsAnswer, answers }) => !expectsAnswer || answers.length > 0;
    return this.connected && !this.sent.slice(first).every(isDone);
  }

  /**
   * Resolves as soon as no answer is still to come, as `isAwaiting` says. Being
   * even a little late would have the clock move on, as if nobody had answered.
   */
  answersFrom(first) {
    const { promise, resolve } = Promise.withResolvers();
    this.#onAnswer = () => {
      if (!this.isAwaiting(first)) resolve();
    };
    this.#onAnswer();
    return promise;
  }

  /**
   * What the page's owner is writing here, as the page has been sent it: entries,
   * for which they may be called meanwhile, or a point of order.
   */
  get writing() {
    return unwrittenIn(this.state, this.person.key).filter(({ id }) => this.#addedHere.has(id));
  }

  isWriting = (id) => this.writing.some((one) => one.id === id);

  /** Whether the page gets several changes at once, of which it may only show the last. */
  get #isBehind() {
    return this.network.holding || this.network.isCatchingUp;
  }

  /** What the meeting was before the changes that the page may be taking in as 1, or undefined while it keeps up. */
  #keptUpTo;

  /**
   * Expect the page to notify its owner of whatever has changed since `before`.
   * It `may` not, where it takes in several changes at once or starts afresh. It
   * may then say instead what they come to: that the meeting has started, say,
   * with the item that is current by now. The change is `cause`, the event that
   * the page has just been sent, if it is one.
   */
  #notify(before, may, cause) {
    this.#keptUpTo = may ? (this.#keptUpTo ?? before) : undefined;
    const { isOn, kinds } = this.person.notifications;
    if (!isOn || !before) return;
    const since = (then, by) =>
      notificationsOf(then, this.state, this.person.key, this.person.zone, by).filter(({ title }) => kinds[title]);
    const found = since(before, cause);
    // What the server has first in the queue may never have been so on a page that has just moved an entry.
    const isMoving = Date.now() - this.#movedAt < MOVES_FOR_MS;
    this.due.push(...found.map((one) => ({ ...one, may: one.may || may || (isMoving && one.title === UP_NEXT) })));
    if (this.#keptUpTo === undefined || this.#keptUpTo === before) return;
    const isDue = (one) =>
      this.due.some(({ title, says, about }) => title === one.title && says === one.says && about === one.about);
    const inAll = since(this.#keptUpTo).filter((one) => !isDue(one));
    this.due.push(...inAll.map((one) => ({ ...one, may: true })));
  }

  /**
   * A page moves an entry before it has heard that it may, and puts it back if
   * not. So it may say that its owner is next for an entry that is first for
   * only that long, or that is first again afterwards.
   */
  #onMove({ id }) {
    this.pausedAt = this.#movedAt = Date.now();
    const { isOn, kinds } = this.person.notifications;
    if (!isOn || !kinds[UP_NEXT]) return;
    const { orderedIds, entries } = this.state.queue;
    // Whichever of these ends up first: the one that moves, the one that was first, or the one that then is.
    for (const one of new Set([id, orderedIds[0], orderedIds.find((other) => other !== id)])) {
      if (entries[one]?.userId !== this.person.key) continue;
      this.due.push({ title: UP_NEXT, says: formatted(entries[one].topic, this.person.zone), may: true });
    }
  }

  /** The same for an agenda item, which may be next for only as long as it takes the server to refuse the move. */
  #onMoveInAgenda({ id }) {
    const { isOn, kinds } = this.person.notifications;
    if (!isOn || !kinds[ITEM_NEXT]) return;
    const { agenda } = this.state;
    const others = { ...this.state, agenda: agenda.filter((entry) => entry.id !== id) };
    // Whichever ends up next: the one that moves, the one that was next, or the one that then is.
    const ends = [agenda.find((entry) => entry.id === id), nextItem(this.state), nextItem(others)];
    for (const item of new Set(ends)) {
      if (!item?.presenterIds?.includes(this.person.key)) continue;
      this.due.push({ title: ITEM_NEXT, says: formatted(item.name, this.person.zone), may: true });
    }
  }

  #onSent({ type, data, id }) {
    if (type !== EVENT) return;
    const [event, payload] = data;
    // Whether it's about the entry of whoever is speaking, as far as the page knows.
    const isInCard = payload?.id !== undefined && payload.id === this.state?.current.speaker?.id;
    const message = { event, payload, isInCard, answers: [], expectsAnswer: id !== undefined };
    this.sent.push(message);
    this.sentFrom = this.state;
    this.onSend?.(message);
    if (event === 'queue:reorder') this.#onMove(payload);
    if (event === 'agenda:reorder') this.#onMoveInAgenda(payload);
    // "Rapid repeated presses of Done or Withdraw are ignored", even if the server refuses the 1st, and so nothing changes.
    if (event === 'pointOfOrder:remove') this.pointsPausedAt = Date.now();
    if (id !== undefined) this.#awaiting.set(id, message);
    this.onceSent?.();
    this.onceSent = undefined;
  }

  #onReceived({ type, data, id }) {
    if (type === ACK) {
      const message = this.#awaiting.get(id);
      message?.answers.push(data[0]);
      // The answer comes ahead of what was added.
      const { entryId, pointOfOrderId } = data[0] ?? {};
      for (const added of [entryId, pointOfOrderId]) if (added !== undefined) this.#addedHere.add(added);
      this.#onAnswer?.();
    }
    if (type !== EVENT) return;
    const [event, payload] = data;
    if (event === 'state') {
      this.connected = true;
      if (this.#loadedVersion === undefined) {
        this.#loadedVersion = this.#options.server.version;
        this.isAdmin = this.person.admin === true;
      }
    }
    this.#socket.emit(event, payload);
  }

  /** Open the meeting's link, sign in, and wait for the meeting to appear. */
  async open() {
    const { browser, window, webSockets, fault, seed } = this.#options;
    this.context = await browser.newContext({
      viewport: window,
      timezoneId: this.person.zone,
      locale: 'en-GB',
      // Whether their system asks for more contrast, which draws some things differently.
      contrast: this.person.needsContrast ? 'more' : 'no-preference',
      // The clipboard is the browser's own, as it has no screen, and not the computer's.
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    this.context.setDefaultTimeout(STEP_MS);
    this.context.setDefaultNavigationTimeout(LOADS.timeout);
    await this.network.attach(this.context, { webSockets });
    await this.context.addInitScript(keepRealFrames);
    await this.context.addInitScript(keepDiary);
    await this.context.addInitScript(readEveryAnswer);
    await this.context.addInitScript(seedChance, seed);
    await this.context.addInitScript(recordNotifications);
    if (fault) await this.context.addInitScript(PAGE_FAULTS[fault]);
    // The clock can only be stopped at a time that is still to come.
    await this.context.clock.install({ time: Date.now() - 1000 });
    await this.context.clock.pauseAt(Date.now());
    await this.context.addInitScript(startClock, TIME_COOKIE);
    await this.#openPage(`/meeting/${this.meetingId}`);
    await this.signIn();
  }

  /** Sign in from the login page, and wait for the meeting to appear. */
  async signIn() {
    await this.signInAs(this.person, this.page);
    await this.untilInMeeting();
  }

  /** Have `person` sign in from the login page that `page` shows. This is over once it has set off to do so. */
  async signInAs(person, page) {
    this.network.account = person;
    this.signedInAs = person;
    const link = page.getByRole('link', { name: SIGNS_IN[person.provider] });
    // The page may still be waiting for the server to say who one can sign in with.
    await link.waitFor(LOADS);
    await this.#setOff(() =>
      // The click mustn't wait for what it loads, which can't arrive until this is over.
      Promise.all([page.waitForRequest((request) => request.isNavigationRequest()), link.click({ noWaitAfter: true })]),
    );
  }

  /** Have a page load something by `go`, with nothing else going on until it has asked for it. */
  async #setOff(go) {
    this.network.isSettingOff = true;
    try {
      await go();
    } finally {
      this.network.isSettingOff = false;
    }
  }

  /** Leave the meeting for the home page, in the same tab. */
  async goHome() {
    this.connected = false;
    this.lookedAt = undefined;
    await this.#setOff(() => this.page.goto(`${this.network.origin}/`));
    await this.page.getByRole('button', { name: 'Create meeting' }).waitFor(LOADS);
    await this.idle(this.page);
  }

  /** Open the meeting's link after logging out, and wait until the login page has found the meeting. */
  async openLoggedOut() {
    this.lookedAt = undefined;
    await this.#setOff(() => this.page.goto(`${this.network.origin}/meeting/${this.meetingId}`));
    await this.page.getByText('Sign in to join').waitFor(LOADS);
    await this.idle(this.page);
  }

  /**
   * Wait for the page to have the meeting, at its link, and to have connected to it.
   * Where WebSockets are blocked, that takes a 2nd attempt, about 1 s later.
   */
  async untilInMeeting() {
    await this.page.getByRole('tablist', { name: 'Meeting views' }).waitFor(LOADS);
    for (const since = performance.now(); !this.connected; await setTimeout(5))
      if (performance.now() - since > LOADS.timeout) throw new CannotGoOn(`${this.person.name}’s page didn’t connect`);
    const { pathname } = new URL(this.page.url());
    if (pathname !== `/meeting/${this.meetingId}`) this.complaints.push(`has the meeting at ${pathname}`);
  }

  /** Open a page of the app in a new tab, in place of any that there was. */
  async #openPage(path) {
    this.page = await this.context.newPage();
    this.#addedHere.clear();
    // As they left it, which may not be how it was at first.
    await this.page.setViewportSize(this.person.window);
    // Moving about within a page doesn't load it again.
    this.page.on('domcontentloaded', () => {
      // A page from before a deploy loads the new version by itself, with nothing kept.
      const isUpdating = this.#loadedVersion !== undefined && this.#loadedVersion !== this.#options.server.version;
      if (isUpdating) this.lookedAt = undefined;
      this.#loadedVersion = undefined;
      this.hasClosedAgenda = false;
      this.reading = undefined;
      this.correcting = undefined;
      // The document before this one may have gone before it could notify anybody.
      for (const one of this.due) one.may = true;
    });
    this.#listenTo(this.page);
    await this.#setOff(() => this.page.goto(`${this.network.origin}${path}`));
  }

  /** Hear what a page complains of. */
  #listenTo(page) {
    page.on('pageerror', (error) => this.complaints.push(`threw ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') this.complaints.push(`logged ${message.text()}`);
    });
  }

  /** Open `path` in another tab, and give its page. */
  async openTab(path) {
    const tab = await this.context.newPage();
    this.#listenTo(tab);
    await tab.setViewportSize(this.person.window);
    await this.#setOff(() => tab.goto(`${this.network.origin}${path}`));
    return tab;
  }

  /** Whether the page says that there is no such meeting. */
  isLost() {
    return this.page.getByRole('heading', { name: `There’s no meeting called “${this.meetingId}”` }).isVisible();
  }

  /** Wait until everything that the pages have asked for is here, and they have taken it in. */
  async idle(page) {
    do {
      await setTimeout(5);
      await this.rest();
    } while ([...this.network.requests].some((request) => request.frame().page() === page));
  }

  /** Come back, still signed in, after `close`. */
  async reopen(way = 'by its link') {
    await WAYS_IN[way]((path) => this.#openPage(path).then(() => this.page), this.meetingId, this.#options.titleOf());
    await this.untilInMeeting();
  }

  /**
   * Lose the network, with the page still open, until `reconnect`. If the
   * computer `isAsleep` meanwhile, the page hears nothing of it, and its clock
   * stands still.
   */
  async loseConnection({ isAsleep = false } = {}) {
    this.connected = false;
    this.#isAsleep = isAsleep;
    await this.network.cut({ unseen: isAsleep });
  }

  /** Wait until the page says that it has lost its connection. */
  async knowsIsOffline() {
    const status = this.page.locator('[role=status]').filter({ hasText: /^\s*Disconnected\s*$/ });
    for (const since = performance.now(); performance.now() - since < ANSWERS_WITHIN_MS; await setTimeout(2)) {
      await this.rest();
      if (await status.first().isVisible()) return;
    }
    throw new Error('the page never said that it was disconnected');
  }

  /** Get the network back, and wake up. It's for the page to notice, and to connect again. */
  async reconnect() {
    if (this.#isAsleep) {
      this.#isAsleep = false;
      await this.#inEveryPage((page) => this.#ask(page, wakeAt, Date.now()));
    }
    await this.network.reconnect();
  }

  /** Read what the page shows, once whatever is on the move on it has stopped. */
  async look() {
    await within(this.page.evaluate(untilStill, STILL_WITHIN), `Waiting for ${this.person.name}’s page to be still`);
    const options = this.state?.poll?.options.map(({ label }) => label);
    return within(look(this.page, options), `Reading ${this.person.name}’s page`);
  }

  /** What has happened on the page, for a report. Unlike a look, this uses up nothing that the next look compares. */
  readDiary() {
    return this.page.evaluate(() => globalThis[Symbol.for('simulation.diary')]);
  }

  /** Load the page again. If what they were doing left them outside the meeting, they sign in to it afresh. */
  async reload() {
    this.connected = false;
    const isOutside = !new URL(this.page.url()).pathname.startsWith('/meeting/');
    if (!isOutside) {
      await this.#setOff(() => this.page.reload());
      return this.untilInMeeting();
    }
    await this.#setOff(() => this.page.goto(`${this.network.origin}/auth/logout`));
    await this.openLoggedOut();
    await this.signIn();
  }

  /** Go to the home page, and then Back. */
  async goHomeAndBack() {
    this.connected = false;
    await this.#setOff(() => this.page.goto(`${this.network.origin}/`));
    await this.#setOff(() => this.page.goBack());
    await this.untilInMeeting();
  }

  /** Let time pass on the page as well, running everything that comes due. */
  async passTime(time, passed) {
    const { isOn, kinds } = this.person.notifications;
    const overrun = this.state && overrunsAt(this.state);
    if (isOn && kinds['Over its estimate'] && overrun > time - passed && overrun <= time) {
      // A page that was behind, or was loading, at the time may have missed it.
      this.due.push({ title: 'Over its estimate', may: this.behindBy > 0 || !this.connected });
    }
    if (this.#isAsleep) return;
    this.#isPassingTime = true;
    try {
      // One that has been loaded since this was asked of it is later than `time`, as it should be.
      for (const at of await this.#inEveryPage((page) => this.#runClock(page, time)))
        if (at > Date.now()) throw new Error(`A page’s clock is ${at - Date.now()} ms ahead`);
    } finally {
      this.#isPassingTime = false;
    }
  }

  /** Wait until no page has anything left to do for now. */
  async rest() {
    if (this.#isAsleep) return;
    // Time may have passed while a page was on its way, which it set off before.
    if (!this.#isPassingTime) await this.#inEveryPage((page) => this.#runClock(page, Date.now()));
    await this.#inEveryPage((page) => this.#ask(page, takeTurns, FAILS_WITHIN_MS));
  }

  /** Do something in every page, and give the answers of those that were there to give one. */
  async #inEveryPage(act) {
    const answers = await Promise.all((this.context?.pages() ?? []).map(act));
    return answers.filter((answer) => answer !== undefined);
  }

  /**
   * Move the clock in `page` to `time`, and give the time that it is there, or
   * nothing if the page is on its way elsewhere. A night takes a busy page a
   * while, so it goes a part at a time, each with as long to answer as anything
   * else that is asked of it.
   */
  async #runClock(page, time) {
    for (let last; ;) {
      const at = await this.#ask(page, runClockTo, { time, atOnce: AT_ONCE_MS });
      if (at === undefined || at >= time || at === last) return at;
      last = at;
    }
  }

  /**
   * Run `ask` in `page`, and give its answer, or nothing if the page is on its way
   * elsewhere. It can't answer until it's there, which may depend on something
   * that is waiting at the server's gate. Nothing that is asked does any harm if
   * it's asked twice, so a page that doesn't answer is asked again.
   */
  async #ask(page, ask, argument, asksLeft = 3) {
    const isLeaving = () => this.network.isLeaving(page);
    if (isLeaving()) return undefined;
    const askedAt = performance.now();
    const answer = page.evaluate(ask, argument).then(
      (value) => ({ value }),
      // It went elsewhere in the meantime, or was closed.
      () => ({}),
    );
    for (;;) {
      const given = await Promise.race([answer, setTimeout(5)]);
      if (given) return given.value;
      // It may also have set off while this waited, as between the redirects of signing in.
      if (isLeaving()) return undefined;
      if (performance.now() - askedAt < ANSWERS_WITHIN_MS) continue;
      if (asksLeft > 1) return this.#ask(page, ask, argument, asksLeft - 1);
      throw new CannotGoOn(`${this.person.name}’s page has stopped answering`);
    }
  }

  /** Close the tab, as somebody does who is leaving. Their browser stays signed in. */
  async close() {
    this.connected = false;
    await this.page?.close();
  }
}
