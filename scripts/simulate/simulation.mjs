// A whole simulated meeting, from its preparation to its conclusion.

import { mock } from 'node:test';
import {
  ACTIONS,
  admins,
  agenda,
  forbidden,
  imports,
  isFor,
  meeting,
  polls,
  queue,
  views,
  writing,
} from './actions/index.mjs';
import { AgendaSite } from './agendaSite.mjs';
import { ActionLog, Names, idsIn, makeFolder } from './actionLog.mjs';
import { ApiSession } from './apiClient.mjs';
import { Hands, NotOffered } from './actions/hands.mjs';
import { setDeleted } from './actions/homeRoutes.mjs';
import { isRelative, mayRepeat } from './actions/routes.mjs';
import { Attendance, EVENTS, REDEPLOY } from './attendance.mjs';
import { Draw, habitsOf } from './draw.mjs';
import { Engine } from './engine.mjs';
import { isDeliberate } from './httpRules.mjs';
import { KnownPeople, makeAccounts } from './people/cast.mjs';
import { Content, MOMENT } from './people/content.mjs';
import { ISOLATED } from './pageNetwork.mjs';
import { defaultNotifications } from './observe/notifications.mjs';
import { readTyped } from './observe/page.mjs';
import { PageObserver, pictureOf } from './observe/pages.mjs';
import { PAGE_FAULTS } from './pageFaults.mjs';
import { hasUnknownName } from './replay.mjs';
import { Races } from './races.mjs';
import { WINDOWS } from './actions/views.mjs';
import { Pastime } from './pastime.mjs';
import { Random } from './random.mjs';
import { concluded, differences, isChair, keyOf, mayMove, nextItem, onOneLine, paused, running } from './room.mjs';
import { CannotGoOn, ServerProcess } from './serverProcess.mjs';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** When a day's discussion starts, and when it stops for lunch, starts again, and ends, in hours. */
const DAY = { start: 10, lunch: 12, resume: 13, end: 17 };

/**
 * How long after those times everybody is ready. Nobody is back on the stroke
 * of the hour, and a page's timers are between 2 ticks for that 1 millisecond.
 */
const READY_AFTER = 2_350;

/** The year of every meeting, which is well in the future, as browsers would otherwise take their cookies to have expired. */
const YEAR = 2035;

/**
 * Days, by month from 0, on which a meeting starts just before the clocks change
 * in a zone that some people are in: New York's that night, and Lord Howe
 * Island's in the middle of that afternoon.
 */
const CLOCKS_CHANGE = [
  [2, 10],
  [2, 31],
  [9, 6],
  [10, 3],
];

/** How long it is before somebody does something else: the median, and the 90th percentile. */
const PACE = [30 * SECOND, 160 * SECOND];

/** How long somebody stays signed in before signing in again, as a session lasts for 7 days. */
const SIGNED_IN_FOR = 6 * 24 * HOUR;

/** How long the agenda may get before the chairs tidy up what is finished, as it may not have more than 600 entries. */
const LONG_AGENDA = 500;

/** The chance that somebody's system asks for more contrast. */
const NEEDS_CONTRAST = 0.2;

/** The chance that a chair calls the next speaker before the last one has finished, and takes it back. */
const TOO_EARLY = 0.03;

/** The chance that a chair whose meeting has nobody left to call tries to call somebody even so, and then takes back the last call. */
const CALLS_NOBODY = 0.2;

/** The chance that the chairs conclude the meeting when the agenda runs out, rather than add to it. */
const CONCLUDES = 0.6;

/** The chance, at each step, that somebody goes back to what is open on their page for them to write. */
const WRITES_ON = 0.4;

/**
 * How long a pause between sessions lasts, the median and the 90th percentile,
 * and the chance that it lasts until after lunch or the night, whichever is next.
 */
const BREAK = [4 * MINUTE, 20 * MINUTE];
const ENDS_HALF_DAY = 0.25;

/** How many times the chairs try to bring a meeting to its end, which takes 1 step for each pause on the way. */
const TRIES_TO_CONCLUDE = 10;

/** The chance that the chairs stop a poll before they move on, rather than let it run. */
const STOPS_POLL = 0.8;

/** The chance, each time that it's up to the chairs, that a concluded meeting turns out to have more to discuss. */
const RESUMES = 0.4;

/**
 * What there is in a meeting, as somebody sees it, that could keep them from
 * doing what they chose to, given its `params`. If none of it has changed since,
 * nothing that anybody else did is a reason for it not to work.
 */
function concerning(state, { key }, { id, nextItemId, continuation, afterId = continuation?.afterId ?? nextItemId }) {
  const { queue, agenda, current, poll, pollRequests = [], pointsOfOrder = [] } = state;
  const all = [...Object.values(queue.entries), ...agenda, ...pollRequests, ...pointsOfOrder];
  return {
    isChair: isChair(state, key),
    chairs: state.chairIds,
    title: state.title,
    sections: [state.prologue, state.epilogue],
    current: [current.agendaItemId, current.speaker?.id, current.topic?.speakerId],
    next: nextItem(state)?.id,
    pause: current.paused,
    isQueueClosed: queue.closed,
    poll: poll?.startTime,
    requests: pollRequests.map((request) => request.id),
    points: pointsOfOrder.map((point) => point.id),
    subjects: [id, afterId, nextItemId].map((one) => all.find((other) => other.id === one)),
    // Where everything is matters only to whoever moves something.
    order: afterId === undefined ? undefined : [queue.orderedIds, agenda.map((entry) => entry.id)],
  };
}

/**
 * What kind of difference something is, so that the same thing going wrong again
 * isn't taken for something new: where it is, in whichever meeting, and, as what
 * had the keyboard focus may be anything, what kind of control that was.
 */
function kindOf({ path, expected, actual }) {
  const isAbsent = (value) => value === undefined || value === null;
  const way = isAbsent(expected) ? 'too much' : isAbsent(actual) ? 'missing' : 'wrong';
  const inEntry = /in [0-9a-f-]{36}$/.test(String(expected)) ? 'something in an entry' : undefined;
  const focus = path === 'focus' ? (inEntry ?? String(expected).replace(/(?<=“[^”:]*): [^”]*/, '')) : '';
  // A meeting's ID has "3 or 4" words.
  const where = path.replace(/^[a-z]+(-[a-z]+){2,3}(?=\.)/, '');
  return [where, way, focus].join(' ').replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\b\d+\b/g, '*');
}

/** The chance that somebody changes what somebody else is half-way through changing. */
const MEDDLES = 0.7;

/** The chance that a chair calls whoever is next while they are still writing their entry. */
const CALLS_WRITER = 0.6;

/** The chance that their turn is then cut short by mistake, and that is undone. */
const CUTS_SHORT = 0.7;

/** The chance that a race over something with a form is run while it's filled in, rather than both acting at once. */
const MID_FORM = 0.6;

/** The chance that whoever acts next is one of those who use a browser, beyond that of anybody else. */
const KEENNESS = 0.4;

/** How many steps into the discussion the 2nd person is given an item to present and made a chair, if they aren't one. */
const PROMOTED_AFTER = [15, 80];

/** The chance that what happens next is a race between 2 people. */
const RACES = 0.2;

/** The chance that a crowd all do the same thing next, while somebody else does another. */
const CROWDS = 0.06;

/** The chance that each thing the store is asked to do fails. */
const FAILS = { save: 0.05, appendLog: 0.02 };

/**
 * The chance that adding to the log can fail in a meeting at all. Nobody can say
 * what pages should make of a log with a part missing, so most meetings keep theirs.
 */
const MAY_LOSE_LOG = 0.25;

/** The chance that something outside the server takes long to answer it. */
const SLOW = 0.15;

/** The chance that the store slows down before a redeploy, as when both have the same cause, and for how long. */
const SLOWS_FIRST = 0.5;
const SLOWS_FOR = 5 * MINUTE;

/** The chance that a page which has fallen behind catches up 1 change at a time. */
const STEPS = 0.5;

/** The chance, at each step, that somebody's screen falls behind. */
const LAGS = 0.05;

/**
 * The chance, after each step that somebody takes in a browser, that they are
 * interrupted, which happens once at most. It's likeliest with something typed
 * or chosen that they haven't sent, as that's what somebody else's change could lose.
 */
const INTERRUPTED = { filledIn: 0.4, otherwise: 0.06 };

/** The chance that somebody who is interrupted with something typed looks at another tab in the meantime. */
const GLANCES_AWAY = 0.4;

/** The chance that they are somewhere else on the page for as long as they are interrupted. */
const STAYS_AWAY = 0.4;

/** The chance that they vote, or +1 something, before they carry on. */
const ACTS_ASIDE = 0.4;

/** How many things that are no longer in the meeting somebody might still try to use. */
const MOST_GONE = 500;

/** Ctrl+C ends the meeting as it should end, for which the browser is still needed. */
const OWN_SIGNALS = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

/** What counts those who were interrupted, and found that what they were doing no longer applied. */
const OVERTAKEN = 'overtaken while interrupted';

/** What counts those who looked at another tab with something typed. */
const GLANCED = 'they had looked at another tab';
const ACTED_ASIDE = 'they had voted or given a +1';

/** What counts the changes that a page was looked at between. */
const STEPPED = 'caught up 1 change at a time';

/** Whether `id` is an entry in the queue or on the agenda, or a point of order. */
const isListed = ({ queue: { entries }, agenda: rows, pointsOfOrder = [] }, id) =>
  id in entries || [...rows, ...pointsOfOrder].some((one) => one.id === id);

/** Whether what is to be moved is already where it is to go, as it is once somebody else has moved it there. */
function isInPlace({ agenda, queue: { orderedIds, entries } }, { id, afterId, type }) {
  const isQueued = Object.hasOwn(entries, id);
  const ids = isQueued ? orderedIds : agenda.map((row) => row.id);
  const at = ids.indexOf(id);
  return at !== -1 && (ids[at - 1] ?? null) === afterId && (!isQueued || entries[id].type === type);
}

/**
 * Whether the item or session that is to be given a name, or a length, has it
 * already, as it does once another chair has given it the same. Saving its form
 * then changes nothing, so the page has nothing to send.
 */
function saysSo({ agenda }, { id, name, capacity, duration, presenters }) {
  const entry = agenda.find((one) => one.id === id);
  if (!entry || presenters || (name ?? capacity ?? duration) === undefined) return false;
  const minutes = entry.durationMs === undefined ? null : Math.round(entry.durationMs / 60_000);
  return [
    [name, entry.name],
    [capacity, entry.capacity],
    [duration, minutes],
  ].every(([wanted, its]) => wanted === undefined || wanted === its);
}

/** The same as `isListed`, or it has been called, as whoever has its topic open for editing then goes on with it. */
const isThere = (state, id) => isListed(state, id) || state.current.speaker?.id === id;

/**
 * Whether somebody's page has an editor open for something new, which they left
 * as it was. On a phone it's in front of everything else, so they finish that
 * before they do anything more.
 */
const isWriting = ({ usesBrowser, links: [link] }) =>
  usesBrowser === true && link?.connected === true && link.writing.length > 0;

/**
 * Whether somebody who is half-way through something is still there to finish it.
 * Nobody who is signing in is connected, nor is anybody who stopped on the home page.
 */
const mayCarryOn = ({ halfway, links: [link] }) =>
  link.connected || halfway.answer !== undefined || !halfway.wasConnected;

export class Simulation {
  problems = [];
  #attempts = 0;
  #names = new Names();
  #fuelUsed = 0;
  #here = [];
  /** The stream for each thing that has waited at the gate, and how many there have been of each name. */
  #streams = new WeakMap();
  #named = new Map();
  /** The IDs of what has been in the meeting lately and no longer is, oldest first. */
  gone = [];

  constructor(options) {
    this.options = options;
    this.random = new Random(options.seed);
    /** How many times each thing has happened, by name: the actions, the ways of doing them in a browser, and the rest. */
    this.counts = { actions: new Map(), routes: new Map(), occasions: new Map() };
  }

  // --- Starting ---

  async start() {
    const { seed, fuel, fault, apiParticipants, browserParticipants, root } = this.options;
    const participants = apiParticipants + browserParticipants;
    this.folder = makeFolder(root, seed);
    this.log = new ActionLog(this.folder);

    const date = this.random.fork('date');
    const firstDay = Date.UTC(
      YEAR,
      ...(date.chance(0.3) ? date.pick(CLOCKS_CHANGE) : [date.int(0, 11), date.int(1, 28)]),
    );
    mock.timers.enable({ apis: ['Date'], now: firstDay + 8 * HOUR });
    this.midnight = firstDay;

    const accounts = makeAccounts(this.random.fork('accounts'), participants);
    this.directory = new KnownPeople(accounts);
    this.content = new Content();
    this.people = accounts.slice(0, participants).map((account) => ({ ...account, key: keyOf(account), links: [] }));
    // The 2nd person on, as the 1st creates the meeting before any browser is open.
    for (const person of this.people.slice(1, 1 + browserParticipants)) person.usesBrowser = true;
    this.keen = new Set(this.people.slice(1, 1 + Math.max(1, browserParticipants)));
    // A log that is replayed may have been changed to say who uses a browser.
    const { replay } = this.options;
    if (replay) {
      for (const person of this.people) {
        person.usesBrowser = replay.people.find(({ key }) => key === person.key)?.client === 'browser' || undefined;
      }
    }
    this.named = accounts.map((account) => ({ ...account, key: keyOf(account) }));
    this.names = accounts.map(({ name }) => name);
    this.log.write({
      seed,
      fuel,
      apiParticipants,
      browserParticipants,
      fault,
      commit: this.options.commit,
      startsAt: new Date().toISOString(),
      people: this.people.map(({ key, name, usesBrowser }) => ({ key, name, client: usesBrowser ? 'browser' : 'api' })),
    });

    // Most meetings have an admin or 2 in them, who may be anybody.
    const chosen = this.random.fork('admins');
    for (const person of chosen.shuffle(this.people).slice(0, chosen.int(1, 2))) person.admin = true;

    this.mayLoseLog = this.random.fork('losing the log').chance(MAY_LOSE_LOG);

    this.site = await AgendaSite.start({ keep: (name, text) => this.log.keepDocument(name, text) });
    this.server = await ServerProcess.start({
      now: () => Date.now(),
      admins: this.#admins,
      agendaHosts: this.site.hosts,
      onLine: (line) => this.#hearServer(line),
      random: this.random.fork('server'),
      fault: Object.hasOwn(PAGE_FAULTS, fault ?? '') ? undefined : fault,
    });
    this.engine = new Engine({
      server: this.server,
      agendaSite: this.site,
      directory: this.directory,
      content: this.content,
      report: (problem) => this.#report(problem),
      policy: { wait: (item, person) => this.#wait(item, person), answer: (item) => this.#answer(item) },
      onChange: (person) => this.#nameNew(person),
      describeStall: () =>
        JSON.stringify([this.doing, this.underWay?.map(({ person, steps, isDone }) => [person.name, steps, isDone])]),
    });
    if (this.people.some(({ usesBrowser }) => usesBrowser)) {
      const { chromium } = await import('playwright');
      this.browser = await chromium.launch({ ...ISOLATED, ...OWN_SIGNALS });
      this.pages = new PageObserver({
        report: (problem) => this.#report(problem),
        logOf: (meetingId) => this.engine.meetings.get(meetingId).log,
        lastActivityOf: (meetingId) => this.engine.meetings.get(meetingId).meeting.operational.lastActivityTime,
        isLogBroken: () => this.engine.isLogBroken === true,
        now: () => this.engine.now,
        reload: async (person) => {
          await this.engine.outlast(this.attendance.reload(person), () => person.links[0].isJoining);
          await this.engine.until();
        },
      });
    }
    const { server, engine, browser, pages, people } = this;
    const report = (problem) => this.#report(problem);
    this.attendance = new Attendance({
      random: this.random.fork('attendance'),
      server,
      engine,
      browser,
      pages,
      people,
      report,
      record: (line) => this.#record(line),
      pageFault: Object.hasOwn(PAGE_FAULTS, fault ?? '') ? fault : undefined,
      appoint: (keys) => {
        for (const person of people) person.admin = keys.includes(person.key) || undefined;
        server.admins = this.#admins;
      },
      administer: (person, isDeleted) => this.#administer(person, isDeleted),
      rename: (person, name) => this.#rename(person, name),
    });
    for (const person of this.people) {
      person.window = this.random.fork(`window of ${person.key}`).pick(WINDOWS);
      person.zone = this.random.fork(`zone of ${person.key}`).pick(Object.keys(MOMENT.shown));
      person.needsContrast = this.random.fork(`contrast of ${person.key}`).chance(NEEDS_CONTRAST);
      // Some networks let no WebSocket through, or lose the 1st.
      person.webSockets = this.random
        .fork(`network of ${person.key}`)
        .pick(['allow', 'allow', 'allow', 'block', 'fail']);
      person.savedTopics = [queue.DEFAULT_SAVED];
      person.notifications = defaultNotifications();
      if (person.usesBrowser) continue;
      person.session = new ApiSession(this.server, person);
      this.engine.links.add(person.session);
      await this.engine.until(person.session.signIn(person));
      person.signedInAt = this.engine.now;
    }
  }

  /** Keep what the server logs, and look into any error that the simulation didn't bring about. */
  #hearServer(line) {
    this.log.writeServerLine(line, this.doing?.n);
    if (!/"severity":"(ERROR|CRITICAL)"/.test(line)) return;
    const { severity: _, time: __, service: ___, message, ...fields } = JSON.parse(line);
    if (isDeliberate({ message, detail: JSON.stringify(fields) })) return;
    this.#report({
      at: Date.now(),
      noticedBy: 'the server’s own log',
      what: `the server logged an error: ${message}`,
      differences: [{ path: 'error', expected: undefined, actual: fields }],
    });
  }

  /** Who the admins are, as the server is told. */
  get #admins() {
    return this.people
      .filter(({ admin }) => admin)
      .map(admins.referenceTo)
      .join(',');
  }

  #answer(item) {
    if (item.kind === 'provider') return this.directory.answer(item);
    if (item.kind === 'store') return { fail: this.#doesFail(item) };
    return undefined;
  }

  /** Whether a save fails. The server has to try again, and nobody should notice. */
  #doesFail(item) {
    if (!this.isUnderWay || (item.operation === 'appendLog' && !this.mayLoseLog)) return false;
    return this.#streamFor(item).chance(FAILS[item.operation] ?? 0);
  }

  /**
   * A stream of chance for what waits at the gate, named after what it is and
   * what is being done. What arrives together can do so in either order, so
   * nothing may depend on which of them was there first.
   */
  #streamFor(item) {
    if (!this.#streams.has(item)) {
      const what = item.event ?? item.operation ?? item.path ?? item.url?.split('?')[0].replace(this.meetingId, 'it');
      const name = `${item.kind} ${what} during ${this.doing?.n}`;
      const nth = (this.#named.get(name) ?? 0) + 1;
      this.#named.set(name, nth);
      this.#streams.set(item, this.random.fork(`${name}, ${nth}`));
    }
    return this.#streams.get(item);
  }

  /** How long something waits at the gate. Whoever goes first in a race is up to the seed. */
  #wait(item, person) {
    // The agenda site, the sign-in providers, and the store take their time, and
    // now and then long enough for a good deal else to happen.
    if (item.kind === 'store' && item.operation !== 'loadLog' && this.isStoreSlow) return { ms: SLOWS_FOR };
    if (item.kind === 'agenda' || item.kind === 'provider' || item.kind === 'store') {
      const random = this.#streamFor(item);
      // Nobody else in a race can do anything until everybody is ready for it.
      const isHoldingUp = this.engine.race?.isOn === false;
      const isSlow = person === undefined && this.isUnderWay && !isHoldingUp && random.chance(SLOW);
      if (!isSlow) return { turns: 5 * random.next() };
      // TCQ gives up on a provider after 10 s, and nobody can join while a log is read.
      const isBrief = item.kind === 'provider' || item.operation === 'loadLog';
      return { ms: isBrief ? random.int(2, 9) * SECOND : random.duration(20 * SECOND, 3 * MINUTE) };
    }
    if (item.kind === 'answer') return { turns: 5 * this.#streamFor(item).next() };
    // Somebody may be heard at any point of what somebody else started, and not only before it or after it.
    return { turns: 8 * (person?.rank ?? 0) };
  }

  // --- What somebody does ---

  #context(person, random) {
    const [link] = person.links;
    return {
      person,
      link,
      random,
      meeting: link?.seen,
      content: this.content,
      directory: this.directory,
      site: this.engine.agendaSite,
      // As documents have them, whatever anybody has changed theirs to since.
      names: this.names,
      // What has been in the meeting and no longer is, and what is in it that this person may not see.
      gone: this.gone,
      everything: this.engine.meetings.get(this.meetingId)?.meeting,
      everyone: this.named,
      premium: this.engine.premium,
      log: () => this.engine.meetings.get(this.meetingId).log,
      /** The log as far as this person has been sent it, which is all that they have to go by. */
      seenLog: () => link.seenLog ?? this.#sentLog(link),
      /**
       * Whether the server has lost some of the log, which is a problem of its own. Pages from before and after
       * then disagree about where each section is, so nobody uses the Log's buttons any more.
       */
      isLogBroken: () => this.engine.isLogBroken === true,
      /** Every meeting on the server, with how many connections it has. */
      meetings: () => this.engine.connected,
      /** Compare what `person` sees outside the meeting's own page with what they should. */
      check: (what, expected, actual) => {
        const wrong = differences(expected, actual);
        if (wrong.length > 0) this.#report({ at: this.engine.now, noticedBy: person.name, what, differences: wrong });
      },
      // Whoever the app would suggest: people with the same provider, if they're
      // known to the meeting or their provider can be asked about them.
      others: this.named.filter(
        ({ key, provider }) =>
          key !== person.key &&
          provider === person.provider &&
          (provider === 'github' || link?.state?.users[key] !== undefined),
      ),
      keyOf: (one) =>
        'accountId' in one ? keyOf(one) : this.directory.keyByHandle(person.provider, one.handle, link.state),
      isNeeded: link?.state && isChair(link.state, person.key) && this.#chairs().length < 2,
      leave: (away) => this.attendance.leave(person, away),
      signInAgain: (name, how) => this.attendance.signInAgain(person, name, how),
      openAnotherTab: () => this.attendance.openAnotherTab(person),
      closeOtherTabs: () => this.attendance.closeOtherTabs(person),
      depart: async () => {
        this.attendance.depart(person);
        // Whether they come upon what has changed since mustn't depend on how fast their page is.
        await link.rest();
      },
      rename: (name) => this.#rename(person, name),
      /** `pass` lets time go by for whoever does something meanwhile, as it takes a moment to notice. */
      loseConnection: async (away, { pressing, meanwhile, pass, ...how } = {}) => {
        await this.attendance.loseConnection(person, away, how);
        if (person.usesBrowser && (pressing || meanwhile)) {
          await pass(SECOND);
          await link.knowsIsOffline();
        }
        await meanwhile?.();
        if (pressing && person.usesBrowser) await this.#pressOffline(person, pressing, random);
      },
      openTooMany: () => this.attendance.openTooMany(person),
    };
  }

  /** The log as somebody's page has been sent it. */
  #sentLog({ logEndsAt }) {
    const { log } = this.engine.meetings.get(this.meetingId);
    return logEndsAt === undefined ? log : log.slice(0, log.findIndex(({ id }) => id === logEndsAt) + 1);
  }

  /** Somebody has another name with their provider from now on, which TCQ finds out about once they sign in. */
  #rename({ key }, name) {
    const account = this.directory.get(key);
    account.formerNames = [...(account.formerNames ?? []), account.name];
    for (const one of [account, ...this.people, ...this.named]) if (one === account || one.key === key) one.name = name;
    this.people.find((person) => person.key === key).signedInAt = this.engine.now;
  }

  /** What somebody would do for `action`, or null if they can't do it now. */
  #choose(action, context) {
    try {
      return action.choose(context);
    } catch (error) {
      // After something has gone wrong, a meeting may not make sense to whoever looks at it.
      if (this.problems.length === 0) throw error;
      return null;
    }
  }

  /** Those who can do something now: whoever is here, and isn't half-way through something else, or left to write something. */
  #free(people = this.attendance.present) {
    return this.#idle(people).filter((person) => !isWriting(person));
  }

  /** The same, with those who have something left to write in front of them. */
  #idle(people = this.attendance.present) {
    return people.filter(({ halfway, lagsFor }) => !halfway && lagsFor === undefined);
  }

  /** Somebody goes back to what they had left unwritten, which has been in front of them since. */
  async #finishWriting(person) {
    await this.#round([{ person, action: writing.finishWriting }], 'they had yet to finish it');
  }

  #chairs() {
    const meeting = this.engine.meetings.get(this.meetingId)?.meeting;
    return this.attendance.present.filter(({ key }) => meeting && isChair(meeting, key));
  }

  /** Have each of `attempts`, each a person and an action, done at the same moment. */
  async #round(attempts, why) {
    const doing = attempts.flatMap(({ n = ++this.#attempts, ...attempt }) => {
      const turnBack = this.attendance.turnToAnyTab(attempt.person, this.random.fork(`tab ${n}`));
      // What is chosen isn't chosen again in a replay, so the rest has streams of its own.
      const choosing = this.#context(attempt.person, this.random.fork(`choice ${n}`));
      const chosen = attempt.params ?? this.#choose(attempt.action, choosing);
      const context = this.#context(attempt.person, this.random.fork(`attempt ${n}`));
      if (!chosen) {
        // The log doesn't have it, so it must leave everything as it was for a replay to match.
        turnBack();
        return [];
      }
      const { prepare } = attempt.action;
      // A log doesn't say how the meeting was when somebody chose what they only did after somebody else had acted.
      const startedFrom = attempt.startedFrom ?? (attempt.isAfterwards ? undefined : choosing.meeting);
      return [{ ...attempt, startedFrom, n, context, chosen, params: prepare ? prepare(context, chosen) : chosen }];
    });
    if (doing.length === 0) return false;
    const at = this.engine.now;
    // What nobody has seen come of it yet can't change what anybody does.
    const isContested = doing.length > 1;
    let off;
    if (isContested) {
      off = this.engine.startRace(
        doing.map(({ person }) => person),
        (person) => doing.find((attempt) => attempt.person === person).isDone,
      );
    }
    const pastime = this.#pastime(doing.length);
    for (const attempt of doing) {
      const { n, person, action, context } = attempt;
      attempt.isContested = isContested;
      attempt.pastime = pastime;
      context.pass = async (ms) => {
        // Whoever has sent something waits to see what becomes of it before going on.
        if (isContested && context.link.sent.length > person.sentBefore) await attempt.pastime.waitFor(off);
        await attempt.pastime.sleep(ms);
      };
      context.waitFor = (promise) => this.#awaitAnswer(attempt, promise);
      // The same, with nobody else going on meanwhile.
      context.waitHere = (promise, isToCome) => attempt.pastime.waitFor(promise, isToCome);
      // Whether what those in a race have done so far is still waiting for the rest of them.
      context.isHeldBack = () => this.engine.race?.isOn === false;
      // Leave something as it is for a while, with others going on meanwhile if they can.
      context.pause = (ms) => {
        // A replay stops only whoever stopped, and once.
        const { logged, hasStopped } = attempt;
        const mayStop = !logged || (logged.interrupted && !hasStopped);
        const isAlone = mayStop && !attempt.isContested && !attempt.isLate && !this.isWindingUp;
        return isAlone ? attempt.suspend(this.engine.now + ms) : context.pass(Math.min(ms, 2 * SECOND));
      };
      // Look at one's own page half-way through something. Others may be in the middle of something of their own.
      context.look = async ({ hasActed = true, isBack } = {}) => {
        await context.link.rest();
        await this.engine.whileStill(() => this.pages.look(context.link, hasActed, { mayReload: false, isBack }));
      };
      person.setsPreferences = action.setsPreferences;
      this.#fuelUsed += action.fuel;
      this.#count('actions', action.name);
      person.attempt = n;
      person.rank = context.random.next();
      person.sentBefore = person.links[0]?.sent.length ?? 0;
      person.saw = this.#whatIsSeen(person);
    }
    this.doing = this.#describe(doing);
    const acting = async (attempt) => {
      // The engine has to be waiting for them before they let any time pass.
      await undefined;
      try {
        await this.#perform(attempt);
      } finally {
        attempt.isDone = true;
        pastime.finish();
      }
    };
    this.underWay = doing;
    this.unwritten = { doing, at, why };
    await this.engine.until(Promise.all(doing.map(acting)));
    await pastime.still;
    this.engine.race = undefined;
    await this.#finish(doing, { at, why });
    return true;
  }

  /**
   * Somebody without a connection presses something: 1 of the poll's options, the
   * +1 of an entry, or a button. It says why they can't, and "Nothing pressed
   * meanwhile happens later", which would be something that nobody did.
   */
  async #pressOffline(person, { optionId, id, button }, random) {
    const [link] = person.links;
    const { check } = this.#context(person, random);
    const hands = new Hands({
      page: link.page,
      random,
      between: async () => {},
      pass: async () => {},
      rest: () => link.rest(),
    });
    const press = () => {
      if (button) return hands.pressUnavailable(hands.page.getByRole('button', { name: button, exact: true }), button);
      if (id) return hands.pressUnavailable(hands.supportButton(id), '👍');
      const option = link.state.poll.options.find((one) => one.id === optionId);
      const name = new RegExp(`^${RegExp.escape(option.label)}: \\d+$`);
      return hands.pressUnavailable(hands.openPoll().getByRole('button', { name }), `“${option.label}”`);
    };
    const reason = await press();
    if (reason === undefined) return;
    const action = optionId ? 'vote' : ['Point of Order', 'New Topic'].includes(button) ? 'add this' : 'do this';
    const should = `You’re disconnected. You can ${action} once the connection is back.`;
    check('a control didn’t say that they were disconnected', should, reason);
  }

  /** How time passes for `people` who are doing something at once. */
  #pastime(people) {
    return new Pastime(this.engine, people);
  }

  /** What is being done, for reports. */
  #describe(doing) {
    return {
      n: doing[0].n,
      who: doing.map(({ person }) => person.name).join(', '),
      what: doing.map(({ action }) => action.name).join(' × '),
      params:
        doing.length === 1 ? this.#names.named(doing[0].params) : doing.map(({ params }) => this.#names.named(params)),
    };
  }

  /** Let those whose interruptions are over by `time` carry on. */
  async #resume(time = this.engine.now) {
    // Somebody may be a little late to notice that they have an answer, and how
    // late is up to the computer, so this waits for whoever has one.
    for (const person of this.people) {
      if (!person.halfway?.answer) continue;
      await this.engine.until();
      if (!this.#isAsking(person)) await this.engine.until(person.halfway.answer);
    }
    for (const person of this.people) if (person.halfway?.carriesOnAt <= time) await this.#carryOn(person);
  }

  /** Somebody who was interrupted carries on from where they were. */
  async #carryOn(person) {
    const attempt = person.halfway;
    this.#record({ op: 'carry on', who: person.key, n: attempt.n });
    person.halfway = undefined;
    const sentSoFar = person.links[0].sent.slice(person.sentBefore);
    person.sentBefore = person.links[0].sent.length;
    this.doing = this.#describe([attempt]);
    this.underWay = [attempt];
    attempt.pastime = this.#pastime(1);
    // Whoever calls the next speaker does so whoever is speaking by now, as that is who they see.
    if ('currentSpeakerEntryId' in attempt.params) {
      const { speaker } = person.links[0].state.current;
      attempt.params = { ...attempt.params, currentSpeakerEntryId: speaker?.id ?? null };
      attempt.expected = this.#expectedSends(attempt);
    }
    // So does whoever replies to the topic being discussed by the time that they press Reply, unless they had already.
    const { params } = attempt;
    if (params.type === 'reply' && 'replyTo' in params && !sentSoFar.some(({ event }) => event === 'queue:add')) {
      attempt.params = { ...params, replyTo: person.links[0].state.current.topic?.speakerId ?? null };
      attempt.expected = this.#expectedSends(attempt);
    }
    // Whoever reviews a request that is revised meanwhile approves or dismisses the latest, which takes its place.
    const reviewed = attempt.startedFrom?.pollRequests?.find(({ id }) => id === attempt.params.id);
    const latest = person.links[0].state.pollRequests?.find(({ requesterId }) => requesterId === reviewed?.requesterId);
    if (latest && latest.id !== reviewed.id) {
      attempt.params = { ...attempt.params, id: latest.id };
      attempt.expected = this.#expectedSends(attempt);
    }
    await this.engine.until(this.#proceed(attempt, attempt.carryOn));
    await attempt.pastime.still;
    await this.#finish([attempt], { at: this.engine.now, why: 'carrying on after an interruption', isOutcome: true });
  }

  /** Look at what came of some attempts, and put them in the action log. */
  async #finish(doing, { at, why, isOutcome }) {
    for (const { reloads, context } of doing) {
      if (!reloads) continue;
      const { person } = context;
      const [link] = person.links;
      // What got in their way may still be in sight, which it won't be afterwards.
      await this.engine.until();
      if (link.connected && link.behindBy === 0)
        await this.engine.until(this.pages.look(link, true, { mayReload: false }));
      await this.engine.outlast(this.attendance.reload(person), () => link.isJoining);
    }
    await this.#lookAtPages(doing.map(({ person }) => person));
    this.#writeAttempts({ doing, at, why, isOutcome });
  }

  /** Put some attempts in the action log. */
  #writeAttempts({ doing, at, why, isOutcome }) {
    this.unwritten = undefined;
    for (const { n, person, action, chosen, params, route, steps, isLate, stopsHalfway, isAfterwards } of doing) {
      const meanings = this.content.meaningsIn(params);
      const [link] = person.links;
      this.log.write({
        n,
        at: this.#clockTime(at),
        now: at,
        fuelUsed: this.#fuelUsed,
        who: person.key,
        name: person.name,
        role: link?.state && isChair(link.state, person.key) ? 'chair' : 'participant',
        client: person.usesBrowser ? 'browser' : 'api',
        what: action.name,
        why,
        isOutcome,
        isLate,
        stopsHalfway,
        isAfterwards,
        route,
        steps,
        saw: person.saw,
        params: this.#names.named(params),
        // What the markers in what they wrote should come to.
        meanings: meanings.length > 0 ? meanings : undefined,
        chose: action.prepare ? this.#names.named(chosen) : undefined,
        together: doing.length > 1 ? doing.map((one) => one.n) : undefined,
        sent: link?.sent
          .slice(person.sentBefore)
          .map(({ event, payload, answers }) => this.#names.named([event, payload, ...answers])),
        interrupted: person.halfway ? true : undefined,
      });
    }
  }

  /** Put something in the action log that isn't anybody's attempt at an action. */
  #record(line) {
    this.log.write({ at: this.#clockTime(this.engine.now), now: this.engine.now, ...line });
  }

  /** The gist of the meeting as `person` has it, for the action log. */
  #whatIsSeen({ links: [link] }) {
    if (!link?.state) return undefined;
    const {
      operational: { version },
      current,
      queue,
    } = link.seen;
    return this.#names.named({
      version,
      behindBy: link.behindBy || undefined,
      item: current.agendaItemId,
      speaker: current.speaker?.id,
      queue: queue.orderedIds.map(
        (id) => `${queue.entries[id]?.type} ${this.#names.named(id)} by ${queue.entries[id]?.userId}`,
      ),
    });
  }

  /** Have everybody with a page look at it, unless it's still waiting for what it's been sent. */
  async #lookAtPages(acted) {
    for (const person of this.people) {
      const { usesBrowser, links } = person;
      const [link] = links;
      if (!usesBrowser || !link) continue;
      // Whoever stops being a chair loses the forms that only chairs have, even if they are soon one again. So does
      // whoever has a form or a menu open for an entry that is called, even if undoing that soon puts it back, and
      // whoever is moving an entry that can't be moved for a while, as when it's left alone in the queue.
      const { startedFrom, params, expected } = person.halfway ?? {};
      const { meeting } = this.engine.meetings.get(this.meetingId);
      const hasLost = (has) => startedFrom && has(startedFrom) && !has(meeting);
      const isMoving = expected?.some(([event]) => event === 'queue:reorder');
      if (
        hasLost((state) => isChair(state, person.key)) ||
        hasLost((state) => isListed(state, params.id)) ||
        (isMoving && hasLost((state) => mayMove(state, person.key, params.id)))
      )
        person.halfway.isOutOfDate = true;
      // Somebody who hasn't gone anywhere should be connected, or soon be again.
      const isAway = person.halfway || person.returnsAt !== undefined || link.network.isCutOff;
      if (!link.connected && !isAway) await this.attendance.recover(person);
      if (!link.connected || link.behindBy > 0) {
        // There's no telling later what was their own doing.
        if (acted.includes(person)) link.lookedAt = undefined;
        continue;
      }
      // What has just happened may still be on its way to the page.
      await this.engine.until();
      // The answer to what somebody asked for may be here, though they have yet to carry on.
      const hasActed = acted.includes(person) || person.halfway?.answer !== undefined;
      const wasReloaded = await this.engine.until(this.pages.look(link, hasActed));
      // What they had typed went as the page was loaded again, so what they send from here on may be anything.
      if (wasReloaded && person.halfway) Object.assign(person.halfway, { isOutOfDate: true, isOnFreshPage: true });
    }
  }

  /**
   * Do what somebody chose, by whichever means they have. Somebody with a
   * browser may be interrupted half-way, leaving whatever they have open and
   * typed as it is, while others go on. This is then done, and the rest is up to
   * `#carryOn`.
   */
  async #perform(attempt) {
    const { person, action } = attempt;
    attempt.suspend = (carriesOnAt) => {
      person.halfway = attempt;
      attempt.carriesOnAt = carriesOnAt;
      attempt.wasConnected = person.links[0].connected;
      attempt.interrupt();
      return new Promise((resolve) => (attempt.carryOn = resolve));
    };
    if (!person.usesBrowser || action.browser === 'connection') {
      return this.#proceed(attempt, () => (attempt.finished = this.#useApi(attempt)));
    }

    const random = this.random.fork(`route ${attempt.n}`);
    // A replay interrupts nobody who wasn't, as they may have used the API.
    const mayBeInterrupted =
      !this.isWindingUp && !attempt.isContested && !attempt.isLate && attempt.logged?.interrupted !== false;
    const interruptions = this.random.fork(`interruptions of ${attempt.n}`);
    const between = async (steps) => {
      if (!mayBeInterrupted || attempt.wasInterrupted || steps.length === 0) return;
      // Something typed or chosen, and not sent, is what somebody else's change could spoil.
      const isFilledIn = /^(type|choose) |“Delete…”$/.test(steps.at(-1));
      const chance = isFilledIn ? INTERRUPTED.filledIn : INTERRUPTED.otherwise;
      if (attempt.stopsHalfway ? !isFilledIn : !interruptions.chance(chance)) return;
      attempt.wasInterrupted = true;
      if (isFilledIn && interruptions.chance(GLANCES_AWAY)) await this.#glanceAway(attempt);
      const comeBack = isFilledIn && interruptions.chance(STAYS_AWAY) ? await attempt.hands.lookAway() : undefined;
      await attempt.suspend(this.engine.now + interruptions.duration(MINUTE, 10 * MINUTE));
      if (comeBack) {
        await comeBack();
        // What they left has to be as it was, or as others have made it since.
        await attempt.context.look({ isBack: true });
      }
      if (isFilledIn && interruptions.chance(ACTS_ASIDE)) await this.#actAside(attempt, interruptions);
    };
    return this.#proceed(attempt, () => (attempt.finished = this.#useBrowser(attempt, random, between)));
  }

  /** Do what somebody chose through the API. */
  async #useApi(attempt) {
    const { action, context, logged } = attempt;
    // In a replay, whoever used a browser and was interrupted stops at the same point: with something sent already, or nothing.
    const stop = async () => {
      if (attempt.hasStopped || !logged?.interrupted || logged.client !== 'browser') return;
      attempt.hasStopped = true;
      await attempt.suspend(Infinity);
    };
    if (logged?.hadSent) {
      const { pass } = context;
      context.pass = async (ms) => {
        await stop();
        await pass(ms);
      };
    } else await stop();
    // What is current may have changed meanwhile, and what they do it to with it.
    return action.api(context, attempt.params);
  }

  /** Somebody looks at another tab and comes back, to find what they had typed as it was. */
  #glanceAway(attempt) {
    return this.#keepingTyped(attempt, GLANCED, () => attempt.hands.glanceAway());
  }

  /** In the middle of writing something, somebody votes or gives a +1, as both are a single click. */
  async #actAside(attempt, random) {
    const { hands } = attempt;
    const { link } = attempt.context;
    const { key } = attempt.person;
    const before = link.sent.length;
    const hasActed = await this.#keepingTyped(attempt, ACTED_ASIDE, () => {
      const { poll, queue } = link.state;
      if (poll) return hands.voteAside(random.pick(poll.options).label);
      const others = Object.values(queue.entries).filter(({ eom, userId }) => eom && userId !== key);
      return others.length > 0 && hands.supportAside(random.pick(others).id);
    });
    if (hasActed) await link.hasSent(before + 1);
    for (const message of link.sent.slice(before)) message.isAside = true;
  }

  /**
   * Have somebody do something else by `act` half-way through what they are
   * writing, and check that all they had typed is as it was. This gives whether
   * they could, as `act` does.
   */
  async #keepingTyped({ person, action, hands }, occasion, act) {
    const { page } = person.links[0];
    const typed = await page.evaluate(readTyped);
    if (!(await act())) return false;
    this.#count('occasions', occasion);
    const wrong = differences(typed, await page.evaluate(readTyped));
    if (wrong.length === 0) return true;
    this.#report({
      at: this.engine.now,
      noticedBy: person.name,
      what: `what they had typed was gone once ${occasion}`,
      during: { event: action.name, by: person.name, payload: { steps: hands.steps } },
      differences: wrong,
      picture: await pictureOf(page),
    });
    return true;
  }

  /** Have somebody start or carry on, by `go`, until they are done or stop part-way again. */
  async #proceed(attempt, go) {
    const { promise: interrupted, resolve } = Promise.withResolvers();
    attempt.interrupt = resolve;
    go();
    await Promise.race([attempt.finished, interrupted]);
  }

  /**
   * Wait for the answer to a request. About half of the time, others go on with
   * the meeting meanwhile, and whoever asked carries on once the answer is here.
   */
  async #awaitAnswer(attempt, answer) {
    const mayStop = attempt.action.isRequest && !attempt.isContested && !attempt.hasStopped;
    if (mayStop && attempt.context.random.chance(0.5)) {
      const carriedOn = attempt.suspend(Infinity);
      attempt.answer = answer.then(() => (attempt.carriesOnAt = 0));
      await carriedOn;
      attempt.answer = undefined;
    }
    return attempt.pastime.waitFor(answer, () => this.#isAsking(attempt.person));
  }

  /** Whether something is still to come that somebody has asked the server for, once everything has come to rest. */
  #isAsking({ usesBrowser, session, opening, links: [link] }) {
    // Somebody who isn't connected is on their way in, or looking at another page.
    if (!link.connected || opening?.isJoining) return true;
    return usesBrowser ? link.network.requests.size > 0 : session.pending > 0;
  }

  /** Do what somebody chose in their browser, and check that their page sent what it should. */
  async #useBrowser(attempt, random, between) {
    const { person, action, context, params } = attempt;
    const { link } = context;
    const drawn = random.pick(Object.keys(action.browser));
    // A replay goes the same way, even if there are more to choose from by now.
    const wanted = attempt.taken ?? (attempt.stopsHalfway ? action.formRoute : undefined);
    const route = wanted in action.browser ? wanted : drawn;
    const steps = action.browser[route];
    const hands = new Hands({ page: link.page, random, between, pass: context.pass, rest: () => link.rest() });
    attempt.route = route;
    this.#count('routes', `${action.name}, ${route}`);
    attempt.hands = hands;
    attempt.steps = hands.steps;
    const before = link.sent.length;
    const requestsBefore = link.requests.length;
    attempt.expected = this.#expectedSends(attempt);
    if (attempt.isLate) link.onceSent = () => link.catchUp();
    const timesComposed = link.composed.length;
    try {
      await steps(hands, params, context);
      const sentSince = () => link.sent.slice(before).filter(({ isAside }) => !isAside);
      const asides = link.sent.length - before - sentSince().length;
      await link.hasSent(before + asides + attempt.expected.filter(([event]) => !event.includes(' ')).length);
      // Until the answer is here, a form is still open that may be about to close.
      if (link.isAwaiting(before))
        await attempt.pastime.waitFor(link.answersFrom(before), () => link.isAwaiting(before));
      await link.rest();
      // Somebody who has just been cut off leaves it as it is, for the page to deal with once it's back.
      if (!link.network.isCutOff) await this.#checkForm(attempt, sentSince());
      // Giving up on a form may send something too.
      await link.hasSent(before + asides + attempt.expected.filter(([event]) => !event.includes(' ')).length);
    } catch (error) {
      attempt.error = error;
      attempt.picture = await pictureOf(link.page);
    }
    if (attempt.isLate) {
      link.onceSent = undefined;
      link.catchUp();
      await link.rest();
    }
    // What they were after may be gone by the time that they get back to it. If
    // they found everything, though, what they did has to have come to something.
    const [was, is] = [attempt.startedFrom, link.state].map((state) => state && concerning(state, person, params));
    // What they were composing may have been deleted, or called and their turn ended.
    const hasLostEntry = link.composed.length > timesComposed && !isThere(link.state, link.composed.at(-1));
    const hasMovedOn = attempt.isOutOfDate || !was || !is || differences(was, is).length > 0 || hasLostEntry;
    const mayBeOvertaken = attempt.wasInterrupted || attempt.isContested || attempt.isLate || attempt.isAfterwards;
    const wasOvertaken = hasMovedOn && mayBeOvertaken;
    const why =
      attempt.error instanceof NotOffered ? `the page didn’t offer: ${attempt.error.message}` : attempt.error?.message;
    if (context.expected) attempt.expected = context.expected;
    else if (context.instead) {
      attempt.expected = this.#expectedSends({ ...attempt, params: { ...attempt.params, ...context.instead } });
    }
    // An entry's editor that moves into the card, or back, before its save is
    // answered sends it again, as the answer would find the 1st editor gone.
    const isFromNewPlace = (message, last) =>
      /^(queue|pointOfOrder):edit$/.test(message.event) &&
      last?.event === message.event &&
      last.isInCard !== message.isInCard &&
      differences(last.payload, message.payload).length === 0;
    const messages = link.sent.slice(before).filter(({ isAside }) => !isAside);
    const everything = [
      ...messages.flatMap((message, i) =>
        isFromNewPlace(message, messages[i - 1]) ? [] : [[message.event, message.payload]],
      ),
      ...link.requests.slice(requestsBefore).map(({ method, url, body }) => [`${method} ${url}`, body]),
    ];
    const isRepeated = (message, i) => i > 0 && differences(everything[i - 1], message).length === 0;
    const sent = everything.filter((message, i) => !mayRepeat(steps) || !isRepeated(message, i));
    const wrong = differences(this.#comparable(attempt.expected, person), this.#comparable(sent, person));
    // As anybody would, they start again from a fresh page, once what it sent has been dealt with.
    attempt.reloads = Boolean(why);
    // What was sent before anybody knew better has to be right even so.
    const isRightSoFar = !wrong.some(({ path }) => path.split('.')[0] < sent.length);
    // What they chose before somebody else acted may do nothing by now, as may keys pressed in a row that has gone.
    const isGone = params.id !== undefined && !isListed(link.state, params.id);
    // Nor does a key do anything while the button that it stands for is disabled.
    const isMoot =
      action.isPossible?.(link.state) === false || isInPlace(link.state, params) || saysSo(link.state, params);
    const gaveUp = attempt.error
      ? attempt.error instanceof NotOffered
      : sent.length === 0 && (attempt.isAfterwards || isGone || isMoot);
    // What was moved by so many places ends up elsewhere, but it has to be what they were moving.
    const [move] = attempt.expected;
    const isSameMove =
      isRelative(steps) && sent.length <= 1 && sent.every(([event, { id }]) => event === move[0] && id === move[1].id);
    const hasStartedAfresh = attempt.isOnFreshPage && (!attempt.error || gaveUp);
    if (wasOvertaken && (hasStartedAfresh || (isSameMove && !attempt.error) || (gaveUp && isRightSoFar))) {
      this.#count('occasions', OVERTAKEN);
    } else if (why || wrong.length > 0) {
      this.#report({
        at: this.engine.now,
        noticedBy: person.name,
        what: why
          ? `${action.name}, ${route}, couldn’t be done: ${why.split('\n')[0]}`
          : `${action.name}, ${route}, sent something else`,
        during: {
          event: action.name,
          by: person.name,
          payload: { params, steps: hands.steps, sent },
          error: attempt.error?.stack,
        },
        differences: wrong,
        picture: attempt.picture ?? (await pictureOf(link.page)),
        diary: await link.readDiary(),
      });
    }
  }

  /**
   * Check what became of the form that somebody sent, if it was one: it "stays
   * open, with everything in it, until the server accepts it", and if it was
   * refused, it or a message says why. Whatever is left of it is then put away.
   */
  async #checkForm({ context, hands, params, isContested }, sent) {
    const { link } = context;
    const answers = sent.flatMap((message) => message.answers);
    const refusals = answers.filter((answer) => !answer?.ok);
    const isAccepted = sent.length > 0 && refusals.length === 0 && answers.length > 0;
    // "Someone who stops being a chair loses any of these forms they have open".
    const wasChair = context.meeting !== undefined && isChair(context.meeting, context.person.key);
    const hasRequest = (state) => state?.pollRequests?.some(({ requesterId }) => requesterId === context.person.key);
    // A form that was for something that has gone went with it, as does the one for a conclusion.
    const isGone =
      (wasChair && !isChair(link.state, context.person.key)) ||
      (params.id !== undefined && !isThere(link.state, params.id)) ||
      // "If the request is removed while open, the form closes."
      (sent.some(({ event }) => event === 'poll:request') && hasRequest(context.meeting) && !hasRequest(link.state)) ||
      // Nor does the current item have a saved queue to change.
      ('entries' in params && params.id !== undefined && params.id === link.state.current.agendaItemId) ||
      ('currentAgendaItemId' in params && params.currentAgendaItemId !== (link.state.current.agendaItemId ?? null));
    if (refusals.length > 0 && hands.typed.size > 0 && !isGone) {
      const typed = [...hands.typed].map(([what, { text }]) => ({ what, text })).filter(({ text }) => text !== '');
      context.check('what they had typed was gone once it had been refused', typed, await hands.stillTyped());
      const [{ error }] = refusals;
      if (error) context.check('nothing said why it had been refused', true, await hands.canRead(error));
    }
    // "After each one, the window it was made in shows a toast […] with an Undo button", unless it changed nothing.
    const hasCalled = sent.some(({ event }) => event === 'queue:next') && answers.some((answer) => 'turnId' in answer);
    if (isAccepted && hasCalled && !isContested) {
      context.check('nothing offered to undo the call', true, await hands.canUndo());
    }
    if (isAccepted) await context.onAccepted?.();
    const closedItself = await hands.putAwayForm({ closesItself: isAccepted });
    if (!isAccepted) return hands.cancelForm();
    context.check('a form stayed open once the server had accepted it', true, closedItself);
    context.check('what they had typed was still in a field once it had been accepted', [], await hands.stillTyped());
  }

  /** What a page should send in doing `attempt`: what the API driver would. */
  #expectedSends({ action, context, params }) {
    if (action.sends) return action.sends(params, context);
    const sends = [];
    const link = { state: context.link.state, send: (...message) => sends.push(message) };
    const session = { request: (method, url, body) => sends.push([`${method} ${url}`, body]) };
    action.api({ ...context, link, person: { ...context.person, session }, waitFor: () => {} }, params);
    return sends;
  }

  /** Messages with whatever is only a matter of form made the same. */
  #comparable(messages, by) {
    const person = (one) =>
      one && typeof one === 'object' && ('handle' in one || 'accountId' in one) ? this.#keyOf(one) : one;
    return messages.map(([event, payload]) => {
      if (payload === undefined) return [event];
      const { user, presenters, currentTopicSpeakerId, conclusion, topic, ...rest } = payload;
      return [
        event,
        {
          ...rest,
          user: person(user),
          presenters: presenters?.map(person),
          // A page may say that a box is empty, or leave it out.
          conclusion: conclusion || undefined,
          topic: (topic && onOneLine(topic)) || undefined,
          // Saying that an entry is one's own is the same as not saying whose it is.
          entries: payload.entries?.map(({ asUsername, ...entry }) => ({
            ...entry,
            asUsername: asUsername === (by.provider === 'github' ? by.handle : by.key) ? undefined : asUsername,
          })),
          // Nor does anything go into a session unless the page says so.
          slotIntoSessions: payload.slotIntoSessions || undefined,
          // An entry is finished unless it says otherwise.
          pending: payload.pending || undefined,
          // Only a reply says what it replies to, and the server ignores it otherwise.
          currentTopicSpeakerId: payload.type === 'reply' ? currentTopicSpeakerId : undefined,
        },
      ];
    });
  }

  #keyOf(one) {
    return 'accountId' in one ? keyOf(one) : this.directory.keyByHandle('github', one.handle, this.#meeting());
  }

  /** Name whatever is new in the meeting after what `person` is doing, if it's anybody's. */
  #nameNew(person) {
    const followed = this.engine.meetings.get(this.meetingId);
    const ids = followed ? idsIn(followed) : [];
    for (const id of ids) this.#names.add(id, person?.attempt ?? 0);
    const here = new Set(ids);
    this.gone.push(...this.#here.filter((id) => !here.has(id)));
    this.gone.splice(0, this.gone.length - MOST_GONE);
    this.#here = ids;
  }

  #clockTime(at) {
    const day = Math.floor((at - this.midnight) / (24 * HOUR)) + 1;
    return `day ${day}, ${new Date(at).toISOString().slice(11, 23)}`;
  }

  // --- The meeting ---

  async run() {
    try {
      await this.#hold();
    } catch (error) {
      // The meeting can't go on without the server, but whatever stopped it is worth as much as anything else noticed.
      const { crashed } = this.server ?? {};
      if (crashed) {
        this.#report({
          at: this.engine.now,
          noticedBy: 'everybody',
          what: 'the server stopped by itself',
          differences: [
            { path: 'stopped with', expected: undefined, actual: crashed.stderr || `code ${crashed.code}` },
          ],
        });
      }
      throw error;
    }
  }

  async #hold() {
    await this.start();
    await this.#create();
    if (this.options.replay) {
      await this.#replay(this.options.replay.steps);
    } else {
      await this.#prepare();
      await this.#gather();
      await this.#discuss();
      await this.#windUp();
    }
    await this.engine.until();
    await this.engine.checkLogs();
    await this.#checkSaved();
  }

  /** Once everybody has left, whatever server starts next has all of the meeting. */
  async #checkSaved() {
    for (const person of this.attendance.present) this.attendance.depart(person);
    for (const link of this.engine.links) if (link.traffic?.size > 0) await link.close();
    await this.engine.until();
    await this.engine.restart(this.random.fork('the last saves'));
  }

  /** Let the meeting end as soon as whatever is happening has finished, as if the fuel had run out. */
  finish() {
    this.isFinishing = true;
  }

  /** Do what a log says, in place of choosing anything. Whatever its lines were about that is no longer there is skipped. */
  async #replay(steps) {
    const skipped = [];
    for (const { meanings = [] } of steps.flat()) this.content.learn(meanings);
    for (const step of steps) {
      if (this.isFinishing) break;
      const [{ op, now, n, who, why, phase, params }] = step;
      await this.engine.advanceTo(Math.max(this.engine.now, now));
      const person = this.people.find(({ key }) => key === who);
      const link = person?.links[0];
      this.#attempts = Math.max(this.#attempts, n ?? 0);
      if (op === 'phase') this.#enter(phase);
      else if (op === 'save') await this.#save();
      else if (op === 'join' && !link) await this.attendance.join(person, params);
      else if (op === 'return' && person?.returnsAt !== undefined) await this.attendance.return(person, params.way);
      else if (op === 'lag' && link?.connected) this.#lag(person, Infinity);
      else if (op === 'catch up' && link) await this.#catchUp(person, step[0].params);
      else if (op === 'carry on' && person?.halfway?.n === n && mayCarryOn(person)) await this.#carryOn(person);
      else if (op === 'slow store') this.#slowStore();
      else if (op === 'event' && this.#canRepeat(step[0])) await this.#repeatEvent(step[0]);
      else if (op === undefined) {
        const attempts = step.flatMap((line) => this.#attemptFrom(line) ?? []);
        for (const line of step) if (!attempts.some((attempt) => attempt.n === line.n)) skipped.push(line);
        if (attempts.length > 0) await this.#round(attempts, why);
      } else skipped.push(step[0]);
    }
    this.skipped = skipped.map(({ n, op, what, who }) => `${n === undefined ? '' : `${n}, `}${what ?? op}, by ${who}`);
  }

  #canRepeat({ what, params }) {
    const { isPossible } = EVENTS.find(({ name }) => name === what);
    return isPossible?.(this.attendance, this.#names.resolved(params)) ?? true;
  }

  async #repeatEvent({ n, what, params }) {
    const event = EVENTS.find(({ name }) => name === what);
    await this.#happen(event, this.#names.resolved(params), n);
  }

  /** The attempt that a line of a log describes, if it can still be made. */
  #attemptFrom({ n, who, what, params, chose, route, isLate, stopsHalfway, isAfterwards, client, interrupted, sent }) {
    const person = this.people.find(({ key }) => key === who);
    const action = ACTIONS.find(({ name }) => name === what);
    if (!person?.links[0]?.connected || person.halfway || !action) return null;
    // Some things only a page can do, and some it doesn't offer.
    if (person.usesBrowser ? action.browser === 'absent' : !action.api) return null;
    const resolved = this.#names.resolved(chose ?? params);
    if (hasUnknownName(resolved)) return null;
    if (person.usesBrowser && !isFor(action, person, person.links[0].seen)) return null;
    const logged = { client, interrupted: interrupted === true, hadSent: sent?.length > 0 };
    return { n, person, action, params: resolved, taken: route, isLate, stopsHalfway, isAfterwards, logged };
  }

  /** The meeting has got to `phase`, which what may go wrong depends on. */
  #enter(phase) {
    this.#record({ op: 'phase', phase });
    this.isUnderWay = phase === 'discussion';
    this.isWindingUp = phase === 'winding up';
    this.isStoreSlow = false;
  }

  /** Somebody creates the meeting, the day before. */
  async #create() {
    const [first] = this.people;
    const { body } = await this.engine.until(
      first.session.request('POST', '/api/meetings', {
        title: '',
        chairs: [{ provider: first.provider, accountId: first.accountId }],
      }),
    );
    const other = await this.engine.until(
      first.session.request('POST', '/api/meetings', {
        title: 'Another meeting',
        chairs: [{ provider: first.provider, accountId: first.accountId }],
      }),
    );
    await this.attendance.openBystander(first, other.body.id);
    this.meetingId = body.id;
    this.attendance.meetingId = body.id;
    this.#names.add(body.id, 0);
  }

  /** The chairs set the meeting up, with what they get wrong and put right. */
  async #prepare() {
    const [first] = this.people;
    await this.attendance.join(first);
    const random = this.random.fork('preparation');
    const draw = new Draw(random, ACTIONS, ({ timesBeforehand }) => timesBeforehand ?? 0);
    const size = random.pick([4, 8, 15, 30]);
    while (this.#meeting().agenda.length < size && !this.#isOver()) {
      await this.engine.advanceTo(this.engine.now + random.duration(8 * SECOND, MINUTE));
      await this.#resume();
      const chairs = this.#free(this.#chairs());
      if (chairs.length === 0) continue;
      await this.#round([{ person: random.pick(chairs), action: draw.next() }], 'preparing the meeting');
      for (const person of this.people) {
        if (person.links.length === 0 && isChair(this.#meeting(), person.key)) await this.attendance.join(person);
      }
    }
  }

  #meeting() {
    return this.engine.meetings.get(this.meetingId).meeting;
  }

  /** Most people arrive around the start, and some hours or days late. */
  async #gather() {
    const random = this.random.fork('arrivals');
    const start = this.midnight + DAY.start * HOUR + READY_AFTER;
    for (const person of this.people) {
      // Whoever has a browser is there from the start, so that it sees most of the meeting.
      person.arrivesAt =
        person.usesBrowser || random.chance(0.8)
          ? start - random.int(0, 5 * MINUTE)
          : start + random.duration(HOUR, 8 * HOUR);
    }
    await this.attendance.arrivals(start);
    // Most people with a browser who want notifications turn them on early.
    for (const person of this.people.filter(({ usesBrowser }) => usesBrowser)) {
      if (!random.chance(0.7)) continue;
      // They may still be half-way through something that they did to prepare.
      await this.#await([person]);
      await this.#round([{ person, action: views.chooseNotifications }], 'settling in');
    }
    await this.engine.advanceTo(start);
  }

  async #discuss() {
    const random = this.random.fork('discussion');
    const habits = habitsOf(this.random.fork('habits'), [...ACTIONS, ...EVENTS]);
    // Without any topics, there would be nothing to reply to, or to call anybody for.
    habits.set(queue.newTopic.name, 1);
    this.draw = new Draw(random, [...ACTIONS, ...EVENTS], ({ name, timesPerMeeting, paced }) =>
      paced ? 0 : timesPerMeeting * habits.get(name),
    );
    // What only looks can't clash with anything, nor can most of what happens on a page alone.
    this.races = new Races(
      this.random.fork('races'),
      ACTIONS.filter(
        ({ name, paced, isPageOnly, isAlone, isRaced }) =>
          (paced || habits.get(name) > 0) && (isRaced || (!isPageOnly && !isAlone)),
      ),
    );
    this.turnEnds = this.engine.now;
    this.turnsLeft = 0;
    this.stepsUntilPromoted = random.int(...PROMOTED_AFTER);
    this.#enter('discussion');
    while (!this.#isOver()) await this.#step(random);
  }

  #isOver() {
    const { fuel } = this.options;
    return this.isFinishing || (fuel > 0 && this.#fuelUsed >= fuel);
  }

  /** Whatever happens next. */
  async #step(random) {
    const drawnAt = this.engine.now + random.duration(...PACE);
    const chairsTurn = this.turnEnds <= drawnAt;
    await this.engine.advanceTo(this.#withinDay(Math.max(this.engine.now, Math.min(this.turnEnds, drawnAt))));
    await this.#background();
    await this.attendance.arrivals(this.engine.now);
    await this.attendance.welcomeBack();
    await this.#resume();

    if (!this.#isChaired()) return this.#findChair(random);
    const expiring = this.#free().find(({ signedInAt }) => signedInAt + SIGNED_IN_FOR < this.engine.now);
    if (expiring) {
      const params = { name: expiring.name };
      return this.#round([{ person: expiring, action: meeting.signInAgain, params }], 'their session is about to end');
    }
    if (this.afterSlowStore) {
      // The chairs carry on meanwhile, and each time that they move on is saved at once.
      const { steps, redeploy } = this.afterSlowStore;
      this.afterSlowStore = steps > 0 ? { steps: steps - 1, redeploy } : undefined;
      return steps > 0 ? this.#chairsStep(random) : redeploy();
    }
    const writer = this.#idle().find(isWriting);
    if (writer && random.chance(WRITES_ON)) return this.#finishWriting(writer);
    if (--this.stepsUntilPromoted <= 0 && (await this.#promote(random))) return undefined;
    if (await this.#actLate(random)) return undefined;
    if (await this.#meddle(random)) return undefined;
    if (chairsTurn) return this.#chairsStep(random);
    const isCrowd = random.chance(CROWDS);
    if (isCrowd || random.chance(RACES)) {
      const wouldDo = (person, action, stream) => this.#wouldDo(person, action, stream);
      const pick = (people) => this.#pickSomebody(people, random);
      const race = this.races.next(this.#free(), wouldDo, pick, { isCrowd });
      const isMidForm = race?.attempts.length === 2 && this.keen.has(race.form?.person) && random.chance(MID_FORM);
      if (isMidForm) return this.#raceMidForm(race);
      return race && this.#round(race.attempts, `${isCrowd ? 'crowd' : 'pair race'}: ${race.name}`);
    }
    const action = this.draw.next();
    if (action.happen) {
      const params = action.choose({ random, present: this.#free(), people: this.people });
      if (action === REDEPLOY && random.chance(SLOWS_FIRST)) {
        this.#slowStore();
        this.afterSlowStore = { steps: random.int(2, 4), redeploy: () => this.#happen(action, params) };
        return undefined;
      }
      return params && this.#happen(action, params);
    }
    // However few can do it, such as whoever asked for a poll, it happens as often as its weight says.
    const able = this.#free().filter((person) => this.#wouldDo(person, action, random));
    if (able.length === 0) return undefined;
    const person = this.#pickSomebody(able, random);
    return this.#round([{ person, action, params: this.#wouldDo(person, action, random) ?? undefined }], 'drawn');
  }

  /**
   * Pick 1 of `people`. Those who use a browser take part more than others, as
   * most can go wrong where most is shown. So does the 2nd person if nobody does.
   */
  #pickSomebody(people, random) {
    const keen = people.filter((person) => this.keen.has(person));
    return random.pick(keen.length > 0 && random.chance(KEENNESS) ? keen : people);
  }

  /**
   * 2 people act on the same thing as in any race, but 1 of them does so while the
   * other has their form filled in and has yet to send it, if they use a browser.
   */
  async #raceMidForm({ name, attempts, form }) {
    const other = attempts.find((attempt) => attempt !== form);
    const { person } = form;
    const startedFrom = other.person.links[0]?.seen;
    await this.#round([{ ...form, stopsHalfway: true }], `race with a form: ${name}`);
    const { halfway } = person;
    // This is what changes it, so nobody else need.
    if (halfway) halfway.mayBeMeddledWith = true;
    if (!this.#free().includes(other.person)) return true;
    const why = halfway ? `${person.name} is half-way through ${halfway.n}` : `race with a form: ${name}`;
    await this.#round([{ ...other, isAfterwards: true, startedFrom }], why);
    return true;
  }

  /**
   * The 2nd person, who uses a browser if anybody does, is given an item to
   * present, and then made a chair, so that 1 browser gets to see both sides.
   * Says whether anything was done.
   */
  async #promote(random) {
    const [, person] = this.people;
    const chair = this.#free(this.#chairs()).find((one) => one !== person && one.provider === person.provider);
    if (!chair || !this.#free().includes(person)) return false;
    this.stepsUntilPromoted = Infinity;
    const context = this.#context(chair, random);
    const { provider, accountId } = person;
    const item = { ...agenda.addItem.choose(context), presenters: [{ provider, accountId }] };
    await this.#round([{ person: chair, action: agenda.addItem, params: item }], 'they have something to present');
    if (isChair(this.#meeting(), person.key) || !this.#free().includes(chair)) return true;
    const params = { user: { provider, accountId } };
    await this.#round([{ person: chair, action: meeting.addChair, params }], 'they take a turn as chair');
    return true;
  }

  /** Somebody may change what somebody else has been interrupted in changing. Says whether anybody did. */
  async #meddle(random) {
    const attempt = this.people.find(({ halfway }) => halfway && !halfway.answer && !halfway.mayBeMeddledWith)?.halfway;
    if (!attempt) return false;
    // There's only 1 chance for each.
    attempt.mayBeMeddledWith = true;
    if (!random.chance(MEDDLES)) return false;
    const wouldDo = (person, action, stream) => this.#wouldDo(person, action, stream);
    const { params, person } = attempt;
    const why = `${person.name} is half-way through ${attempt.n}`;
    const [written] = (person.links[0].writing ?? []).map(({ id }) => id);
    const isNext = written !== undefined && this.#meeting().queue.orderedIds[0] === written;
    if (isNext && random.chance(CALLS_WRITER)) return this.#callWriter(random, why);
    const other = this.races.meddle({ params, written }, this.#free(), wouldDo);
    return other !== null && this.#round([other], why);
  }

  /**
   * A chair calls whoever is next, who is still writing. Their turn may be cut
   * short as well, by mistake, which is then undone. Says whether anybody called them.
   */
  async #callWriter(random, why) {
    const call = () => {
      const [chair] = random.shuffle(this.#free(this.#chairs()));
      return chair ? this.#round([{ person: chair, action: queue.nextSpeaker }], why) : false;
    };
    if (!(await call())) return false;
    if (!random.chance(CUTS_SHORT) || !(await call())) return true;
    const [chair] = random.shuffle(this.#free(this.#chairs()));
    if (chair) await this.#round([{ person: chair, action: queue.undoNextSpeaker }], why);
    return true;
  }

  /** An admin deletes the meeting, or restores it, by whichever means they have. Says whether they were told that it worked. */
  async #administer(person, isDeleted) {
    const { session, usesBrowser } = person;
    const url = `/api/admin/meetings/${this.meetingId}`;
    if (!usesBrowser) {
      const asked = isDeleted ? session.request('DELETE', url) : session.request('POST', `${url}/restore`);
      const { status } = await this.engine.outlast(asked);
      return status === 200;
    }
    const random = this.random.fork(`administering in ${this.doing.n}, ${isDeleted}`);
    const pastime = this.#pastime(1);
    const [link] = person.links;
    const hands = new Hands({
      random,
      between: () => {},
      pass: (ms) => pastime.sleep(ms),
      rest: () => link.rest(),
    });
    const acting = (async () => {
      await undefined;
      const context = {
        ...this.#context(person, random),
        waitFor: (promise) => pastime.waitFor(promise, () => this.#isAsking(person)),
      };
      await setDeleted(hands, context, isDeleted).finally(() => pastime.finish());
    })();
    await this.engine.until(acting);
    await pastime.still;
    const { status } = await link.requests.at(-1).answered;
    return status === 200;
  }

  /** Something happens to the whole room. */
  async #happen(event, params, n = ++this.#attempts) {
    this.#fuelUsed += event.fuel;
    this.#count('occasions', event.name);
    this.doing = { n, who: 'everybody', what: event.name, params };
    this.#record({ op: 'event', n, fuelUsed: this.#fuelUsed, what: event.name, params });
    await event.happen(this.attendance, params, this.random.fork(`event ${n}`), n);
    if (event === REDEPLOY) this.isStoreSlow = false;
    await this.#lookAtPages([]);
  }

  /** What `person` would do if they were to do `action` now, going by what's on their screen, or null. */
  #wouldDo(person, action, random) {
    const context = this.#context(person, random);
    if (!context.meeting || !isFor(action, person, context.meeting)) return null;
    if (person.usesBrowser ? action.browser === 'absent' : action.isPageOnly) return null;
    return this.#choose(action, context);
  }

  /**
   * Now and then, what somebody is sent takes its time, as on a bad connection or
   * a laptop that was asleep. Once a few other things have happened, they act on
   * what is still on their screen. Says whether anybody did.
   */
  async #actLate(random) {
    const behind = this.people.find(({ lagsFor }) => lagsFor !== undefined);
    if (!behind) {
      const [person] = random.shuffle(this.#free());
      if (!person || !random.chance(LAGS)) return false;
      this.#lag(person, random.int(1, 5));
      return false;
    }
    if (--behind.lagsFor > 0) return false;
    const [link] = behind.links;
    behind.lagsFor = undefined;
    if (!link.connected) return false;
    const options = random.shuffle(ACTIONS.filter(({ browser }) => browser !== 'connection')).flatMap((action) => {
      const params = this.#wouldDo(behind, action, random);
      return params ? [{ action, params }] : [];
    });
    if (options.length > 0) {
      await this.#round([{ person: behind, ...options[0], isLate: true }], 'on a screen that is behind');
    }
    await this.#catchUp(behind);
    return true;
  }

  /** Saving takes minutes from now on, until the server is redeployed. */
  #slowStore() {
    this.#record({ op: 'slow store' });
    this.isStoreSlow = true;
  }

  /** What `person` is sent stops arriving, until `steps` more things have happened. */
  #lag(person, steps) {
    this.#record({ op: 'lag', who: person.key });
    person.lagsFor = steps;
    person.links[0].lag();
  }

  /**
   * Everything that was held back from `person` arrives. A page may get it 1
   * change at a time, with a look after each, to catch what would flash past.
   */
  async #catchUp(person, { isStepped } = {}) {
    const [link] = person.links;
    const random = this.random.fork(`catching up at ${this.engine.now}, by ${person.key}`);
    isStepped ??= person.usesBrowser === true && random.chance(STEPS);
    this.#record({ op: 'catch up', who: person.key, params: isStepped ? { isStepped } : undefined });
    while (isStepped && link.connected && link.behindBy > 1) {
      link.network.step();
      await this.engine.until();
      await this.engine.until(this.pages.look(link, false, { mayReload: false }));
      this.#count('occasions', STEPPED);
    }
    person.lagsFor = undefined;
    link.catchUp();
    await this.engine.until();
  }

  /** The chairs call the next speaker as each turn ends, and move on as the discussion does. */
  async #chairsStep(random) {
    const meeting = this.#meeting();
    this.turnEnds = this.engine.now + random.duration(MINUTE, 5 * MINUTE);
    const chairs = this.#free(this.#chairs());
    if (chairs.length === 0) {
      this.turnEnds = this.engine.now + random.duration(10 * SECOND, MINUTE);
      return;
    }
    const person = this.#pickSomebody(chairs, random);
    if (meeting.agenda.length > LONG_AGENDA) {
      const params = { id: meeting.agenda.find(({ id }) => id !== meeting.current.agendaItemId).id };
      await this.#round([{ person, action: agenda.deleteItem, params }], 'the agenda has got long');
    }
    const next = queue.nextSpeaker.choose({ meeting });
    if (running(meeting) && next && this.turnsLeft > 0) {
      this.turnsLeft--;
      await this.#round([{ person, action: queue.nextSpeaker }], 'the turn ended');
      if (random.chance(TOO_EARLY)) await this.#takeBack(person, random);
      else if (!person.usesBrowser && !this.#meeting().current.speaker && random.chance(CALLS_NOBODY)) {
        await this.#round([{ person, action: forbidden.callNobody }], 'nobody is left to call');
        await this.#takeBack(person, random);
      }
      return;
    }
    // Waiting for somebody to say something costs a little time, and then they move on.
    if (running(meeting) && !next && this.turnsLeft > 3) {
      this.turnsLeft -= 3;
      return;
    }
    if (running(meeting) && meeting.poll && random.chance(STOPS_POLL)) {
      this.turnEnds = this.engine.now + 5 * SECOND;
      await this.#round([{ person, action: polls.stopPoll }], 'the discussion ended');
      return;
    }
    if (concluded(meeting)) {
      if (!random.chance(RESUMES)) return;
      const action = random.pick([agenda.addItem, imports.importFromUrl, imports.importFromFile]);
      await this.#round([{ person, action }], 'there turned out to be more to discuss');
    } else if (!nextItem(meeting) && !random.chance(CONCLUDES)) {
      await this.#round([{ person, action: agenda.addItem }], 'the agenda ran out');
    } else {
      await this.#round(
        [{ person, action: agenda.nextAgendaItem }],
        paused(meeting) ? 'the break ended' : 'the discussion ended',
      );
    }
    this.turnsLeft = random.chance(0.6) ? random.int(0, 3) : random.int(4, 30);
    // There's no break where a concluded meeting pauses because there is more to discuss.
    if (running(meeting) && paused(this.#meeting())) {
      if (random.chance(ENDS_HALF_DAY)) await this.engine.advanceTo(this.#nextHalfDay());
      this.turnEnds = this.engine.now + random.duration(...BREAK);
    }
  }

  /** When discussion next resumes after lunch or after a night. */
  #nextHalfDay() {
    const day = Math.floor((this.engine.now - this.midnight) / (24 * HOUR));
    const isMorning = this.engine.now < this.midnight + (day * 24 + DAY.lunch) * HOUR;
    return this.midnight + (isMorning ? day * 24 + DAY.resume : (day + 1) * 24 + DAY.start) * HOUR + READY_AFTER;
  }

  /** `time`, or when discussion next resumes if that is at lunch or at night. */
  #withinDay(time) {
    const day = Math.floor((time - this.midnight) / (24 * HOUR));
    const hour = (time - this.midnight) / HOUR - day * 24;
    if (hour >= DAY.lunch && hour < DAY.resume) return this.midnight + (day * 24 + DAY.resume) * HOUR + READY_AFTER;
    if (hour >= DAY.end) return this.midnight + ((day + 1) * 24 + DAY.start) * HOUR + READY_AFTER;
    return time;
  }

  /** What the server does every so often. */
  async #background() {
    if (this.engine.now < (this.savesAt ?? 0)) return;
    this.savesAt = this.engine.now + 30 * SECOND;
    await this.#save();
  }

  async #save() {
    this.#record({ op: 'save' });
    await this.server.ask('periodicWork');
    await this.engine.until();
  }

  /** Let time pass until one of `people` is here, and give whoever is. */
  async #await(people) {
    const isDue = ({ returnsAt, arrivesAt, links }) => returnsAt ?? (links.length === 0 ? arrivesAt : undefined);
    let cameAt = this.engine.now;
    for (;;) {
      const here = this.#free().find((person) => people.includes(person));
      if (here) return here;
      const busy = people.find((one) => one.halfway || one.lagsFor !== undefined || isWriting(one));
      if (busy) {
        // They are here, and only have to finish what they're doing.
        if (busy.lagsFor !== undefined) await this.#catchUp(busy);
        if (busy.halfway) await this.#carryOn(busy);
        else if (isWriting(busy)) await this.#finishWriting(busy);
        continue;
      }
      const due = people.map(isDue).filter(Boolean);
      if (due.length === 0) {
        // Whoever has just come back may have a page that is loading the latest version.
        if (this.engine.now >= cameAt + MINUTE) {
          throw new CannotGoOn(`Nobody is coming who is needed, out of ${people.length}`);
        }
        await this.engine.advanceTo(this.engine.now + SECOND);
        continue;
      }
      cameAt = Math.min(...due);
      await this.engine.advanceTo(cameAt);
      await this.attendance.arrivals(this.engine.now);
      await this.attendance.welcomeBack();
    }
  }

  /** A chair who called the next speaker too early puts it right within seconds, if they still can. */
  async #takeBack(person, random) {
    await this.engine.advanceTo(this.#withinDay(this.engine.now + random.int(2, 6) * SECOND));
    const isThere = this.#free(this.#chairs()).includes(person);
    if (isThere) await this.#round([{ person, action: queue.undoNextSpeaker }], 'called too early');
  }

  /** Whether somebody who comes to the meeting chairs it. An admin can remove every chair. */
  #isChaired() {
    return this.people.some(({ key }) => isChair(this.#meeting(), key));
  }

  /** An admin finds somebody here to chair the meeting, as nobody else can make anybody a chair. */
  async #findChair(random) {
    const person = await this.#await(this.people.filter(({ admin }) => admin));
    const { others } = this.#context(person, random);
    const here = this.attendance.present.filter(({ key }) => others.some((other) => other.key === key));
    const { provider, accountId } = random.pick([person, ...here]);
    const params = { user: { provider, accountId } };
    await this.#round([{ person, action: admins.appointAnyone, params }], 'nobody chairs the meeting');
  }

  /** A chair who is here, once there is one. */
  async #awaitChair() {
    while (!this.#isChaired()) await this.#findChair(this.random.fork('the last chair'));
    return this.#await(this.people.filter(({ key }) => isChair(this.#meeting(), key)));
  }

  /** Once the fuel is gone, let the poll end, put off the rest of the agenda, and conclude. */
  async #windUp() {
    this.#enter('winding up');
    await this.#resume(Infinity);
    const person = await this.#awaitChair();
    if (this.#meeting().poll) await this.#round([{ person, action: polls.stopPoll }], 'winding up');
    const meeting = () => this.#meeting();
    const isGoing = () => running(meeting()) || paused(meeting());
    // Whoever concludes the last session may put its last item off until one that is still to come.
    for (let tries = 0; isGoing() && tries < TRIES_TO_CONCLUDE; tries++) {
      while (nextItem(meeting())) {
        const { id } = nextItem(meeting());
        await this.#round([{ person, action: agenda.deleteItem, params: { id } }], 'winding up');
      }
      await this.#round([{ person, action: agenda.nextAgendaItem }], 'winding up');
    }
    // Pages don't offer it, unless they have missed as much as this.
    const late = this.#chairs().find(({ usesBrowser }) => !usesBrowser);
    if (!concluded(meeting()) || !late) return;
    // No item is current before a meeting starts either, so to a page that missed all of it, it has yet to.
    const params = { event: 'meeting:nextAgendaItem', payload: { currentAgendaItemId: null } };
    await this.#round([{ person: late, action: forbidden.advanceAnyway, params }], 'they missed the whole meeting');
  }

  // --- Reporting ---

  #count(kind, name) {
    this.counts[kind].set(name, (this.counts[kind].get(name) ?? 0) + 1);
  }

  #report({ picture, ...problem }) {
    const key = [problem.what, problem.during?.event, ...new Set(problem.differences.map(kindOf))].join('|');
    const known = this.problems.find((other) => other.key === key);
    if (known) {
      known.times++;
      return;
    }
    const number = this.problems.length + 1;
    const entry = {
      number,
      key,
      times: 1,
      action: this.doing,
      when: this.#clockTime(problem.at),
      fuelUsed: this.#fuelUsed,
      ...problem,
    };
    this.problems.push(entry);
    entry.folder = this.log.keepProblem(number, {
      'problem.json': entry,
      'server-log.txt': this.server.recentLines.slice(-60).join('\n'),
      ...picture,
    });
    this.options.onProblem?.(entry);
  }

  get fuelUsed() {
    return this.#fuelUsed;
  }

  async stop() {
    // Whatever stopped the simulation early was done by something that was never finished.
    if (this.unwritten) this.#writeAttempts(this.unwritten);
    for (const link of this.engine?.links ?? []) await link.close?.();
    await this.browser?.close();
    await this.server?.stop();
    this.site?.stop();
    await this.log?.close();
    mock.timers.reset();
  }
}
