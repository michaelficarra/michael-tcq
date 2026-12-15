// Moves the simulation along, 1 thing at a time, and checks each against what it
// should have done.
//
// Everything that reaches the server waits at its gate. The engine waits until
// nothing is moving, lets 1 thing through, waits again, and compares the server
// before and after. So every change belongs to whatever was let through, and
// anything that `room.mjs` doesn't explain is a problem. It then checks that
// every API client has the same as the server.

import { mock } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { HTTP_RULES } from './httpRules.mjs';
import { brokenRules } from './invariants.mjs';
import { Pastime } from './pastime.mjs';
import {
  LIMITS,
  Room,
  RULES,
  connected,
  differences,
  identifyImported,
  isAwaited,
  isChair,
  maySeePoint,
} from './room.mjs';
import { CannotGoOn } from './serverProcess.mjs';

/** What anybody who asks for a meeting that isn't there, or no longer is, is told. */
export const NOT_FOUND = /not found/i;

/** How long everything may take to come to rest, and somebody over 1 step, in real time, on a busy computer. */
const STUCK_MS = 30_000;

/** How soon after the last that it asked for a server that is stopping asks for whatever else it saves, in real time. */
const ASKS_WITHIN_MS = 100;

/**
 * How long a request has to have done nothing, in real time, while something
 * else waits for a provider or for the store, to count as waiting for the same:
 * a lookup that 2 requests need is made once, and a meeting is saved once at a
 * time. An agenda may be taking as long to be read, on a thread of its own.
 */
const SHARES_AFTER_MS = { others: 1_000, agendas: 6_000 };

/** What has the server read an agenda, which changes nothing, so that somebody can choose what to add from it. */
const READS_AGENDA = /\/read-agenda(-file)?$/;

/** How many requests a browser makes at once. Any more wait in the browser until one of those is answered. */
const BROWSER_REQUESTS = 6;
const atOnce = (network) => network && Math.min(network.requests.size, BROWSER_REQUESTS);

/** The parts of a meeting that the rules leave out, as the engine checks them itself. */
const CHECKED_APART = new Set(['operational', 'users']);
const contentOf = (meeting) =>
  meeting && Object.fromEntries(Object.entries(meeting).filter(([field]) => !CHECKED_APART.has(field)));

/**
 * A meeting as every client has it. Most of `operational` is for the server's
 * own use, and who last moved the meeting on is only known to whoever was there.
 */
const forClients = ({ operational: { version }, ...meeting }) => ({ ...meeting, version });

/** `one`, an entry, a turn, or a point of order, without whether its author is connected, in case it's still being written. */
const apartFromPresence = (one) => one && { ...one, disconnected: undefined };

/**
 * Whether anybody has interacted with a meeting, by the PRD: "Opening, viewing, or
 * leaving a meeting does not count". Nor does it list deleting or restoring one.
 */
const contentBesidesPeople = (meeting) => ({
  ...contentOf(meeting),
  participantIds: undefined,
  deletedAt: undefined,
  queue: { ...meeting.queue, entries: Object.values(meeting.queue.entries).map(apartFromPresence) },
  current: { ...meeting.current, speaker: apartFromPresence(meeting.current.speaker) },
  pointsOfOrder: meeting.pointsOfOrder?.map(apartFromPresence),
});

/** What somebody should be told whose change was taken back, as it couldn't be saved. */
const NOT_SAVED = { status: 500, refused: /./ };

/** What a request should do, if it's one that does anything. */
const ruleFor = ({ method, url }) => HTTP_RULES.find((rule) => method === rule.method && rule.path.test(url));

/** How a log differs from what it should have. 1 that's missing would make every entry after it look wrong, so those are said first. */
function logDifferences(expected, actual) {
  const without = (log, ids) => log.filter(({ id }) => !ids.has(id));
  const [has, should] = [actual, expected].map((log) => new Set(log.map(({ id }) => id)));
  const missing = without(expected, has).map((entry) => ({ path: 'log.missing', expected: entry, actual: undefined }));
  const extra = without(actual, should).map((entry) => ({ path: 'log.extra', expected: undefined, actual: entry }));
  return missing.length + extra.length > 0 ? [...missing, ...extra] : differences(expected, actual, 'log');
}

const pause = () => new Promise((resolve) => setImmediate(resolve));

/** Every order of `things`, beginning with the one that they are in. Any more than 4 are only tried as they are. */
function* ordersOf(things) {
  if (things.length < 2 || things.length > 4) return yield things;
  for (const first of things) {
    for (const rest of ordersOf(things.filter((thing) => thing !== first))) yield [first, ...rest];
  }
}

/** A meeting as the engine follows it: the server's copy and log, and what Undo would put back. */
class Followed {
  meeting;
  log = [];
  undo = null;
}

export class Engine {
  /**
   * Everybody's connections, which have their `traffic`, `person`, and `sent`
   * in common, and the `connectionIds` that they have had: something sent just
   * before a connection closed can arrive after it has.
   */
  links = new Set();
  /** The meetings on the server, by ID. */
  meetings = new Map();
  /** What went wrong where nothing was waiting for it, if anything, so that whatever waits next fails with it. */
  failure;
  /** Who is on the premium list. */
  premium = new Set();
  /**
   * Who is on their way out, as `{ meetingId, link }`: the meeting and the
   * connection that they are leaving. If it's their last, whatever they have yet
   * to write should say that they are disconnected.
   */
  departures = [];

  /** Every meeting, with how many connections it has. */
  get connected() {
    const open = (id) =>
      [...this.links].flatMap(({ meetingId, traffic }) => (meetingId === id ? [...traffic.keys()] : []));
    return [...this.meetings.values()].map(({ meeting }) => ({
      meeting,
      connections: open(meeting.id).filter((connection) => this.#joined.has(connection)).length,
    }));
  }

  /** What has been let through and hasn't finished, by its ID at the gate. */
  #handlers = new Map();
  /** When each thing that is being made to wait may go on, by its ID at the gate. */
  #waits = new Map();
  #turn = 0;
  /** Every connection that has been let into its meeting, by its ID. */
  #joined = new Set();
  /** The version of each meeting that the store last had, by ID, if the server has saved it since it started. */
  #savedVersions = new Map();
  /** When anything last changed, or somebody last did something that counts as activity. */
  #changedAt;
  #innermost;
  /** The entries that clients have of the logs that are known to be the same as the server's. */
  #agreed = new WeakSet();

  /**
   * `options` are the `server`, the `directory` and `content` that the rules
   * look things up in, `report(problem)`, and `policy`, which decides what is
   * let through next and how long things wait.
   */
  constructor(options) {
    Object.assign(this, options);
  }

  get now() {
    return Date.now();
  }

  // --- Moving along ---

  /** Whether something is being let through. */
  #isBusy = false;
  /** Whether the server had yet to answer a request when everything last came to rest. */
  #isAnswering = false;

  /** Let time pass, for everyone, until `time`. Nothing but time may change. */
  async advanceTo(time) {
    // Whatever was already on its way arrives first.
    await this.until();
    if (time <= this.now) return;
    const passed = time - this.now;
    mock.timers.setTime(time);
    await this.server.ask('time', { now: time });
    for (const link of this.links) if (link.passTime) await this.until(link.passTime(time, passed));
    await this.until();
  }

  /**
   * Have what `people` do next wait at the gate until each has something there,
   * or `isDone(person)`, so that all act without having seen what the others did.
   * Resolves once they are off.
   */
  startRace(people, isDone) {
    const { promise, resolve } = Promise.withResolvers();
    this.race = { people: new Set(people), ready: new Set(), isDone, isOn: false, resolve };
    return promise;
  }

  /** Whether something is what somebody in a race was to do, rather than a page looking something up for it. */
  #isRacing(item, person) {
    if (!this.race || this.race.isOn || !this.race.people.has(person)) return false;
    if (item.kind !== 'request') return item.kind === 'message';
    return item.method === 'GET' ? item.url.endsWith('/log') : !READS_AGENDA.test(item.url);
  }

  /** Move the clock on by the least that it can. Pages catch up when it next moves on for them. */
  async #tick() {
    const time = this.now + 1;
    mock.timers.setTime(time);
    await this.server.ask('time', { now: time });
  }

  /** Wait until nothing is moving, other than what waits at the gate. */
  async settle() {
    let last;
    let rested;
    let since = performance.now();
    let sameSince = since;
    for (;;) {
      const progress = await this.server.progress();
      const held = this.server.held;
      const pages = [...this.links].filter((link) => link.rest);
      const asked = this.agendaSite?.waiting.map(({ id }) => id);
      const key = JSON.stringify([progress, [...held.keys()], asked, pages.map(({ activity }) => activity)]);
      // Everybody's requests are on the server, or waiting at its gate, or on the way between.
      const requested = progress.open.length;
      if (key !== last) sameSince = performance.now();
      const patience = SHARES_AFTER_MS[progress.running.some((what) => READS_AGENDA.test(what)) ? 'agendas' : 'others'];
      const mayShare =
        performance.now() - sameSince > patience &&
        [...held.values()].some(({ kind }) => kind === 'provider' || kind === 'store');
      const links = [...this.links];
      const moving = Object.entries({
        'requests are running': progress.running.length > (this.agendaSite?.waiting.length ?? 0) && !mayShare,
        'something is being stored': progress.storing > 0,
        'the server’s log is on its way': progress.logged !== this.server.lines.length,
        'somebody is joining': links.some(({ isOpening }) => isOpening),
        'the server has yet to hear that somebody has left': Object.keys(progress.traffic).some(
          (id) => !links.some(({ traffic }) => traffic?.has(id)),
        ),
        'requests are on their way':
          links.reduce((sum, { network, pending }) => sum + (atOnce(network) ?? pending ?? 0), 0) > requested,
        'messages are on their way': !links.every((link) => this.#hasArrived(link, progress.traffic)),
      }).flatMap(([what, isSo]) => (isSo ? [what] : []));
      if (performance.now() - since > STUCK_MS) {
        const why = moving.join(', and ') || 'things kept changing';
        throw new CannotGoOn(
          `Nothing came to rest, as ${why}: ${this.#describe(progress, pages)}. At the gate: ${this.#atGate()}`,
        );
      }
      if (key === last && moving.length === 0) {
        if (pages.length === 0 || rested === key) {
          const here = this.#whoIsHere();
          const meetings = await this.server.snapshot();
          // Somebody may have left while it was on its way, and then it's from before that.
          if (this.#whoIsHere() === here) return { progress, meetings };
        } else {
          // What has reached a page may lead it to do more. One that was loaded during the night has all of that
          // night to catch up with, however long it takes, as each part of it has a limit of its own.
          const before = performance.now();
          await Promise.all(pages.map((link) => link.rest()));
          since += performance.now() - before;
          rested = key;
        }
      }
      last = key;
      await pause();
    }
  }

  /** Everybody's connections as they are at the moment, to tell whether anybody has come or gone since. */
  #whoIsHere() {
    return JSON.stringify([...this.links].map(({ connected, traffic }) => [connected, ...(traffic?.keys() ?? [])]));
  }

  /** What waits at the gate, and for how long, for when something is stuck. */
  #atGate() {
    const items = this.#waiting().map(({ id, kind, event, url, path, operation, during }) => {
      const due = this.#waits.get(id);
      const left = due ? `${due.until - this.now} ms` : 'nobody knows how long';
      return `${kind} ${event ?? url ?? path ?? operation}${during ? `, for ${during},` : ''} in ${left}`;
    });
    return items.join('; ') || 'nothing';
  }

  #hasArrived(link, traffic) {
    return [...link.traffic].every(([id, [sent, received]]) => {
      const counts = traffic[id];
      return counts !== undefined && counts[0] === sent && counts[1] === received;
    });
  }

  #describe({ running, storing, traffic }, pages) {
    const behind = [...this.links]
      .filter((link) => !this.#hasArrived(link, traffic))
      .map((link) => `${link.person.name} has ${JSON.stringify([...link.traffic])}`);
    const asking = pages.flatMap((link) => [
      link.activity,
      ...[...link.network.requests].map((request) => request.url()),
    ]);
    return `${running.length} requests (${running.join(', ')}) and ${storing} saves are running; ${[...behind, ...asking].join('; ')}; ${JSON.stringify(traffic)}`;
  }

  /** Whether the only thing to wait for is for a page's clock to reach its next attempt to connect. */
  get isBetweenAttempts() {
    return [...this.links].some(({ network }) => network?.isBetweenAttempts);
  }

  /** Wait for `promise`, letting as much time pass as that takes, for as long as it `isToCome()`. */
  async outlast(promise, isToCome) {
    const pastime = new Pastime(this, 1);
    // This has to be waiting before any time passes.
    const waiting = Promise.resolve().then(() => pastime.waitFor(promise, isToCome));
    try {
      return await this.until(waiting);
    } finally {
      await pastime.still;
    }
  }

  /**
   * Let things through until none is left that may go, and `promise` has
   * settled, if there is one. Anything that waits for the server or for a page
   * must wait here, or the gate that it depends on would never open. While this
   * runs inside another call, that one stands by.
   */
  async until(promise) {
    const outer = this.#innermost;
    const me = (this.#innermost = {});
    let settled = promise === undefined;
    promise?.then(
      () => (settled = true),
      () => (settled = true),
    );
    try {
      let idleSince = performance.now();
      let stall;
      for (;;) {
        if (this.failure) throw this.failure;
        // Another call may still be in the middle of letting something through.
        if (this.#innermost !== me || this.#isBusy) {
          idleSince = performance.now();
          await pause();
          continue;
        }
        this.#isBusy = true;
        // What settles it may set something else off, which a look that had begun by then can have missed.
        const wasSettled = settled;
        try {
          const { progress, meetings } = await this.settle();
          this.#isAnswering = progress.open.length > 0;
          if (this.#innermost !== me) continue;
          this.#compareUnprompted(meetings);
          this.#finish(progress, meetings);
          let next = this.#next();
          const { race } = this;
          if (
            race?.isOn === false &&
            [...race.people].every((person) => race.ready.has(person) || race.isDone(person))
          ) {
            race.isOn = true;
            race.resolve();
            next = this.#next();
          }
          if (next) {
            await this.#release(next);
            idleSince = performance.now();
            continue;
          }
        } finally {
          this.#isBusy = false;
        }
        if (wasSettled) break;
        if (performance.now() - idleSince > STUCK_MS) {
          const latest = `${this.describeStall?.()}. At the gate: ${this.#atGate()}`;
          if (latest === stall) throw new CannotGoOn(`Something waited for an answer that never came: ${latest}`);
          // Somebody may have a lot to do on their page that nobody else can see.
          stall = latest;
          idleSince = performance.now();
        }
        await pause();
      }
    } finally {
      this.#innermost = outer;
    }
    return promise;
  }

  /**
   * Do something that nothing else may happen during, such as reading a page to compare it with what it has been sent.
   * It starts once nothing is moving, and what is at the gate stays there until it's done, so it can't wait for that.
   */
  async whileStill(act) {
    while (this.#isBusy) await pause();
    this.#isBusy = true;
    try {
      await this.settle();
      return await act();
    } finally {
      this.#isBusy = false;
    }
  }

  /** Whatever is at the gate and may go now, if anything. */
  #next() {
    let best;
    for (const item of this.#waiting()) {
      const wait = this.#waits.get(item.id) ?? this.#arrive(item);
      if (wait.until > this.now || wait.race?.isOn === false) continue;
      // A connection's messages are handled in the order that they were sent.
      if (!best || wait.turn < best.wait.turn || (wait.turn === best.wait.turn && item.id < best.item.id)) {
        best = { item, wait };
      }
    }
    return best?.item;
  }

  /** Everything that waits to be let through, here and at the agenda site. */
  #waiting() {
    return [...this.server.held.values(), ...(this.agendaSite?.waiting ?? [])];
  }

  #arrive(item) {
    const link = this.#linkOf(item);
    const { turns = 0, ms = 0 } = this.policy.wait(item, link?.person) ?? {};
    const race = this.#isRacing(item, link?.person) ? this.race : undefined;
    race?.ready.add(link.person);
    // Those in a race go as soon as it's on, in an order that has nothing to do with who was there first.
    const wait = { turn: race ? turns : this.#turn + turns, until: this.now + ms, race };
    this.#waits.set(item.id, wait);
    return wait;
  }

  /**
   * The earliest time at which something that is being made to wait may go on,
   * out of what may hold up somebody's answer. A save holds up only requests.
   */
  get nextWait() {
    const mayHoldUp = ({ kind, operation }) => kind !== 'store' || operation === 'loadLog' || this.#isAnswering;
    const waiting = new Set(
      this.#waiting()
        .filter(mayHoldUp)
        .map(({ id }) => id),
    );
    // Those due already are waiting for something other than time.
    const isTimed = ([id, { until }]) => waiting.has(id) && until > this.now;
    return Math.min(...[...this.#waits].filter(isTimed).map(([, { until }]) => until));
  }

  /** Whose connection something came by, or, for a request, whose session. */
  #linkOf({ connection, caller }) {
    if (connection === undefined && caller === undefined) return undefined;
    return [...this.links].find((link) =>
      connection === undefined ? link.caller === caller : link.connectionIds?.has(connection),
    );
  }

  async #release(item) {
    this.#turn++;
    // Even those who act at the same moment aren't heard within 1 ms of each other.
    // What can change nothing takes no time, as it may come just before or just
    // after what does, which the seed has no say in.
    const changesNothing =
      item.kind === 'store' || item.kind === 'answer' || (item.kind === 'request' && item.method === 'GET');
    if (this.#changedAt === this.now && !changesNothing) await this.#tick();
    this.#waits.delete(item.id);
    if (item.kind === 'agenda') item.during = this.#importOf(item);
    const owner = item.during ?? item.id;
    if (!this.#handlers.has(owner)) this.#begin(item);
    const value = this.policy.answer(item);
    if (value?.fail) for (const handler of this.#handlers.values()) handler.sawFailedSave = true;

    if (item.kind === 'connection') {
      const { meeting } = this.meetings.get(item.meetingId?.toLowerCase()) ?? {};
      if (meeting && meeting.deletedAt === undefined) this.#joined.add(item.connection);
    }

    const refusedBefore = new Map([...this.links].map((link) => [link, link.refusals?.length ?? 0]));
    this.releasing = { item, owner };
    if (item.kind === 'agenda') this.agendaSite.release(item);
    else await this.server.release([{ id: item.id, value }]);
    const { progress, meetings } = await this.settle();
    const before = this.#withoutDeparted(meetings);
    this.#hearRefusals(this.#handlers.get(owner), refusedBefore);
    const after = this.#follow(meetings, before);
    const changed = this.#hasChanged(before, after);
    const done = [...this.#handlers.values()].filter((handler) => !handler.judged && this.#isDone(handler, progress));
    // It may have changed the meeting already, though it isn't done.
    const underWay = this.#handlers.get(owner);
    const isDone = changed || (item === underWay?.item && ruleFor(item)?.doneAtOnce);
    if (isDone && done.length === 0 && underWay && !underWay.judged) done.push(underWay);
    // What failed may have been a save that something else had started, if both wait for the same one.
    const takenBack = () =>
      [underWay, ...this.#handlers.values()].find((handler) => this.#isTakenBack(handler, before, after));
    let undone;
    if (done.length > 0) {
      this.#judge(done, before, after);
    } else if (changed && (undone = takenBack())) {
      undone.outcome = NOT_SAVED;
    } else if (changed) {
      this.#problem({
        what: `the meeting changed ${underWay ? 'again, after what it was for was done' : 'by itself'}`,
        differences: this.#changes(before, after),
        handler: underWay,
      });
    }
    this.meetings = after;
    // Saving something as it was changes nothing, but it counts as activity, whose time pages go by.
    const activeAt = (meetings, id) => meetings.get(id)?.meeting?.operational.lastActivityTime;
    if (changed || [...after.keys()].some((id) => activeAt(after, id) !== activeAt(before, id)))
      this.#changedAt = this.now;
    if (changed) {
      this.onChange?.(this.#handlers.get(owner)?.person);
    }
    this.#finish(progress);
    this.#checkClients();
  }

  /**
   * Whether what `handler` did has only been undone, as its rule says that it is
   * once it can't be saved.
   */
  #isTakenBack(handler, before, after) {
    const rule = handler && ruleFor(handler);
    if (!rule?.takeBack || !handler.sawFailedSave) return false;
    const expected = new Map([...before].map(([id, followed]) => [id, { ...followed }]));
    rule.takeBack({ handler, meetings: expected });
    return this.#changes(expected, after).length === 0;
  }

  /**
   * Take in the errors that anybody has been sent since `before`, which says how
   * many each had. Only whoever sent what `handler` is for should hear of one,
   * though everybody is told when the meeting goes.
   */
  #hearRefusals(handler, before) {
    for (const [link, count] of before) {
      const heard = link.refusals?.slice(count) ?? [];
      if (heard.length === 0) continue;
      if (handler?.link === link && handler.refusals) handler.refusals.push(...heard);
      else if (handler?.kind !== 'connection' && !heard.every((reason) => NOT_FOUND.test(reason))) {
        const differences = [{ path: 'error', expected: undefined, actual: heard }];
        this.#problem({ what: 'somebody was told of an error that wasn’t theirs', differences, link });
      }
    }
  }

  /** The request that has the server read an agenda for which it asked the site for something, by its ID at the gate. */
  #importOf({ path }) {
    const isIts = ({ request }) => request?.body?.url && this.agendaSite.isFor(request.body.url, path);
    return [...this.#handlers.values()].find(isIts)?.id;
  }

  #begin(item) {
    const link = this.#linkOf(item);
    // Somebody else may be signed in on their browser for now.
    const person = link?.signedInAs ?? link?.person;
    const handler = { ...item, item, link, person, startedWith: this.meetings };
    if (item.kind === 'message' && link) {
      // The first that was sent like this one and hasn't arrived yet.
      handler.message = link.sent.find(
        (message) =>
          !message.arrived && message.event === item.event && isDeepStrictEqual(message.payload, item.payload),
      );
      if (handler.message) handler.message.arrived = true;
      // What it was refused with other than by its answer.
      handler.refusals = [];
    }
    if (item.kind === 'request') {
      handler.request = link?.requests?.find(
        (request) => !request.arrived && request.method === item.method && request.url === item.url,
      );
      if (handler.request) handler.request.arrived = true;
    }
    if (item.kind !== 'store') this.#handlers.set(item.id, handler);
  }

  /**
   * Whether something has done all it will. An answer says so best: what it
   * waits for may be a lookup that something else started, and wait under that
   * one's name.
   */
  #isDone({ id, message, link }, { open, entering }) {
    if (message?.expectsAnswer && link.connected) return message.answers.length > 0;
    return !this.#isWaiting(id) && !open.includes(id) && !entering.includes(id);
  }

  /** Whether something that a handler started is still waiting, other than a save, which is no concern of its own. */
  #isWaiting(owner) {
    return [...this.server.held.values()].some(
      (item) => item.id === owner || (item.during === owner && (item.kind !== 'store' || item.operation === 'loadLog')),
    );
  }

  /** Forget whatever has finished, having checked how it was answered. */
  #finish(progress) {
    for (const [id, handler] of this.#handlers) {
      if (!handler.judged || this.#isWaiting(id) || progress.open.includes(id)) continue;
      this.#handlers.delete(id);
      if (handler.kind === 'message') this.#checkAnswer(handler);
      if (handler.kind === 'request') this.#checkResponse(handler);
    }
  }

  // --- What the server has ---

  /** The meetings as a snapshot has them, with their logs, going on from `before`. */
  #follow(snapshots, before) {
    const after = new Map();
    for (const { meeting, log, undoable, savedVersion } of snapshots) {
      const earlier = before.get(meeting.id);
      const followed = Object.assign(new Followed(), {
        meeting,
        undoable,
        undo: earlier?.undo ?? null,
      });
      followed.log = log ? [...(earlier?.log ?? []), ...log.entries] : (earlier?.log ?? []);
      if (log && log.length !== followed.log.length) {
        this.#problem({ what: `the log has ${log.length} entries, and should have ${followed.log.length}` });
      }
      if (log) this.server.logFrom[meeting.id] = log.length;
      after.set(meeting.id, followed);
      // Nobody else would know before the server next stopped without the chance to save it again.
      const expected = this.#savedVersions.get(meeting.id);
      if (savedVersion < expected) {
        const differences = [{ path: `${meeting.id}.version`, expected, actual: savedVersion }];
        this.#problem({ what: 'an older copy of the meeting was saved over a newer one', differences });
      }
      this.#savedVersions.set(meeting.id, savedVersion);
    }
    return after;
  }

  /** Check that nothing that a log has ever said has changed since. */
  async checkLogs() {
    for (const id of this.meetings.keys()) this.server.logFrom[id] = 0;
    const { meetings } = await this.settle();
    for (const { meeting, log } of meetings) {
      const followed = this.meetings.get(meeting.id);
      if (log) this.server.logFrom[meeting.id] = log.length;
      const wrong = log ? logDifferences(followed.log, log.entries) : [];
      if (wrong.length > 0) this.#problem({ what: 'the log has changed what it said', differences: wrong });
    }
  }

  /**
   * Stop the server as a deploy does, and start it again. Whatever was waiting at
   * the gate is lost, and everything that anybody was told had happened is kept.
   */
  async restart(random) {
    this.releasing = undefined;
    this.#handlers.clear();
    this.#waits.clear();
    let last = '';
    let sameSince = performance.now();
    await this.server.restart(() => {
      const saves = [...this.server.held.values()].filter(({ kind }) => kind === 'store');
      // What was being saved already can land after what the server saves as it
      // stops, so nothing does before it has asked for all that it's going to.
      const ids = saves.map(({ id }) => id).join();
      if (ids !== last) sameSince = performance.now();
      last = ids;
      if (performance.now() - sameSince < ASKS_WITHIN_MS) return;
      // Whatever is still being saved may land in any order.
      const releases = random.shuffle(saves).map(({ id }) => ({ id, value: { fail: false } }));
      if (releases.length > 0) this.server.release(releases).catch(() => {});
    });
    const { meetings } = await this.settle();
    this.#compareUnprompted(meetings, 'the server came back with something else than it had');
    for (const [id, followed] of this.meetings) {
      // What can be undone isn't saved.
      followed.undo = null;
      // Nobody has asked for the log yet, so the server hasn't read it.
      const saved = await this.server.savedLog(id);
      const wrong = logDifferences(followed.log, saved);
      if (wrong.length > 0)
        this.#problem({ what: 'the log that was saved isn’t the one that everybody had', differences: wrong });
      // Nor can what the pages make of a log with a part missing be told from here on.
      if (wrong.length > 0) this.hasLostLog = this.isLogBroken = true;
      followed.log = saved;
      this.server.logFrom[id] = saved.length;
    }
  }

  #changes(before, after) {
    return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => [
      ...differences(contentOf(before.get(id)?.meeting), contentOf(after.get(id)?.meeting), id),
      ...differences(before.get(id)?.log.length, after.get(id)?.log.length, `${id}.log.length`),
    ]);
  }

  #hasChanged(before, after) {
    if (before.size !== after.size) return true;
    for (const [id, { meeting, log, undoable }] of after) {
      const earlier = before.get(id);
      if (!earlier || log.length !== earlier.log.length || undoable !== earlier.undoable) return true;
      if (!isDeepStrictEqual(contentOf(meeting), contentOf(earlier.meeting))) return true;
    }
    return false;
  }

  /**
   * The meetings as they were, with those who have left since said to be
   * disconnected wherever anybody waits for them to write something. The server
   * takes its time over whoever it disconnects itself, as it saves a deleted
   * meeting first, so they may not be said to be in `snapshots` for as long as
   * they are connected.
   */
  #withoutDeparted(snapshots) {
    const isStillAwaited = ({ meetingId, link }) =>
      snapshots.some(({ meeting }) => meeting.id === meetingId && isAwaited(meeting, link.person.key));
    const isLeaving = (departure) => departure.link.connected && isStillAwaited(departure);
    const gone = this.departures.filter((departure) => !isLeaving(departure));
    this.departures = this.departures.filter(isLeaving);

    // "For as long as they have no connection to the meeting, from this window or any other".
    const isElsewhere = ({ meetingId, link: { person } }) =>
      [...this.links].some((link) => link.person === person && link.meetingId === meetingId && link.connected);
    let meetings = this.meetings;
    for (const departure of gone.filter((one) => !isElsewhere(one))) {
      const { meetingId, link } = departure;
      const followed = meetings.get(meetingId);
      const { key } = link.person;
      const undone = [followed.undo?.speaker, followed.undo?.entry].some((one) => one?.pending && one.userId === key);
      if (!isAwaited(followed.meeting, key) && !undone) continue;
      meetings = new Map(meetings);
      meetings.set(meetingId, Object.assign(new Followed(), followed, connected(followed, key, false)));
    }
    return meetings;
  }

  /** Nothing may change while nothing is let through, apart from what is said of those who leave. */
  #compareUnprompted(snapshots, what = 'the meeting changed by itself') {
    const expected = this.#withoutDeparted(snapshots);
    const after = this.#follow(snapshots, expected);
    this.#checkActivity(this.meetings, after);
    if (expected === this.meetings && !this.#hasChanged(this.meetings, after)) {
      // What is for the server's own use may have.
      this.meetings = after;
      return;
    }
    for (const [id, { meeting }] of after) {
      const unexplained = differences(contentOf(expected.get(id)?.meeting), contentOf(meeting), id);
      if (unexplained.length > 0) this.#problem({ what, differences: unexplained });
    }
    this.#checkRules(this.meetings, after);
    this.meetings = after;
    this.#checkClients();
  }

  // --- Checking ---

  /** Check what holds for every meeting, whatever has been done to it, and report each rule once it starts to be broken. */
  #checkRules(before, after, handler) {
    for (const [id, { meeting }] of after) {
      const was = before.get(id);
      // Only an admin can remove the last chair.
      const mayLackChair = was?.meeting.chairIds.length === 0 || (handler?.person?.admin ?? false);
      const known = was ? brokenRules(was.meeting, { mayLackChair }).map(({ path }) => path) : [];
      const broken = brokenRules(meeting, { mayLackChair }).filter(({ path }) => !known.includes(path));
      if (broken.length > 0) this.#problem({ what: 'the meeting breaks a rule', differences: broken, handler });
    }
  }

  /**
   * Compare what some things did with what their rules say. There is more than 1
   * only if they were waiting for the same thing, and then they may have gone on
   * in any order, as long as that order explains everything.
   */
  #judge(handlers, before, after) {
    let judgement;
    for (const order of ordersOf(handlers)) {
      const { expected, unexplained, outcomes } = this.#judgeInOrder(order, before, after);
      if (!judgement || unexplained.length === 0) judgement = { expected, unexplained, outcomes };
      if (unexplained.length === 0) break;
    }
    const { expected, unexplained, outcomes } = judgement;
    for (const handler of handlers) Object.assign(handler, { judged: true, outcome: outcomes.get(handler) });
    const [handler] = handlers;
    for (const [id, { undo }] of expected) {
      const followed = after.get(id);
      if (followed) followed.undo = followed.undoable ? undo : null;
    }
    if (unexplained.length > 0) {
      const { refused, unchanged } = handler.outcome;
      const why = refused ? 'it should have been refused, and' : unchanged ? 'it should have changed nothing, and' : '';
      this.#problem({ what: `${why} the meeting isn’t as it should be`.trim(), differences: unexplained, handler });
    }
    this.#checkRules(before, after, handler);
    this.#checkActivity(before, after, handler);
  }

  /**
   * A meeting is kept for 90 days after anybody last interacted with it, so the
   * time when they did should move on with whatever changes it, and nothing else.
   */
  #checkActivity(before, after, handler) {
    for (const [id, { meeting }] of after) {
      const was = before.get(id)?.meeting;
      if (!was) continue;
      const [last, now] = [was, meeting].map(({ operational }) => operational.lastActivityTime);
      const isChanged = !isDeepStrictEqual(contentBesidesPeople(was), contentBesidesPeople(meeting));
      const changedNothing = !handler || handler.kind === 'connection' || handler.outcome.refused;
      const expected = isChanged && handler ? new Date(this.now).toISOString() : last;
      // Whether it counts that somebody did something that came to nothing isn't said.
      const isUnclear = !isChanged && !changedNothing;
      if (now === expected || (isUnclear && now === new Date(this.now).toISOString())) continue;
      const differences = [{ path: `${id}.lastActivityTime`, expected, actual: now }];
      this.#problem({ what: 'the time of the last activity is wrong', differences, handler });
    }
  }

  /** What the meetings should be if `handlers` did their jobs in this order, and what that leaves unexplained. */
  #judgeInOrder(handlers, before, after) {
    let expected = before;
    const given = { queue: new Set(), agenda: new Set(), points: new Set() };
    const outcomes = new Map();
    for (const handler of handlers) {
      const { meetings, outcome } = this.#expect(handler, expected, after, given);
      expected = meetings;
      outcomes.set(handler, outcome);
    }
    for (const [id, { meeting }] of expected) if (after.has(id)) identifyImported(meeting, after.get(id).meeting);
    const ids = new Set([...before.keys(), ...after.keys(), ...expected.keys()]);
    const unexplained = [...ids].flatMap((id) => {
      const [was, should, is] = [before, expected, after].map((meetings) => meetings.get(id));
      // A log that is full takes no more.
      const added = should?.added?.slice(0, Math.max(0, LIMITS.log - (was?.log.length ?? 0))) ?? [];
      return [
        ...differences(contentOf(should?.meeting), contentOf(is?.meeting), id),
        ...differences(added, is?.log.slice(was?.log.length ?? 0) ?? [], `${id}.log`),
        ...(should && is && should.undo !== undefined
          ? differences(should.undo !== null, is.undoable, `${id}.undoable`)
          : []),
        ...this.#checkUsers(was?.meeting, is?.meeting, handlers[0]),
      ];
    });
    return { expected, unexplained, outcomes };
  }

  /** What the meetings should be once `handler` has done its job, and the outcome that its sender should see. */
  #expect(handler, before, after, given) {
    const meetings = new Map([...before].map(([id, followed]) => [id, { ...followed, added: followed.added ?? [] }]));
    if (handler.kind === 'request') {
      const rule = ruleFor(handler);
      if (!rule) return { meetings, outcome: { unchanged: true } };
      const outcome = rule.expect({
        handler,
        meetings,
        after,
        engine: this,
        room: (id) => this.#room(id, before, after, given),
      });
      return { meetings, outcome };
    }
    const { person } = handler;
    // Whoever sent it knew that it was wrong in itself.
    if (handler.message?.expects) return { meetings, outcome: handler.message.expects };
    // Capitals make no difference to which meeting somebody asks for.
    const id = handler.kind === 'connection' ? handler.meetingId?.toLowerCase() : handler.link?.meetingId;
    const followed = before.get(id);
    if (!followed || followed.meeting.deletedAt !== undefined) return { meetings, outcome: { unchanged: true } };
    const room = this.#room(id, before, after, given);

    let outcome = {};
    if (handler.kind === 'connection') {
      // Whoever waits for them to write something sees that they are back.
      Object.assign(room, connected(room, person.key, true));
      const { participantIds } = room.meeting;
      if (!participantIds.includes(person.key)) participantIds.push(person.key);
    } else {
      const by = { ...person, chair: isChair(followed.meeting, person.key) };
      const rule = RULES[handler.event];
      if (!rule) throw new CannotGoOn(`No rule says what ${handler.event} should do`);
      try {
        outcome = rule(room, handler.payload ?? {}, by);
      } catch (error) {
        // After something has gone wrong, the meeting may be in a state that no rule was written for.
        if (!this.hasFoundAny) throw error;
        return { meetings, outcome: { unchanged: true } };
      }
    }
    // A refusal changes nothing, whatever the rule had got to.
    if (!outcome.refused)
      meetings.set(id, {
        ...followed,
        meeting: room.meeting,
        added: [...(followed.added ?? []), ...room.added],
        undo: room.undo,
      });
    return { meetings, outcome };
  }

  #room(id, before, after, given) {
    const { meeting, log, undo } = before.get(id);
    const started = log.findLastIndex(({ type }) => type === 'agenda-item-started');
    const { agendaItemStartTime: startedAt } = meeting.current;
    // The server may have lost the entry that says when the current item started.
    const isThere = !startedAt || log[started]?.timestamp === startedAt;
    return new Room({
      before: meeting,
      known: this.meetings.get(id)?.meeting ?? meeting,
      given,
      after: after.get(id)?.meeting ?? meeting,
      now: new Date(this.now).toISOString(),
      fullLog: [...log, ...(before.get(id).added ?? [])],
      itemLog: isThere ? log.slice(started + 1) : log.filter(({ timestamp }) => timestamp >= startedAt),
      undo,
      directory: this.directory,
      content: this.content,
    });
  }

  /** The people that a meeting knows should be real, named as they are, and there for a reason. */
  #checkUsers(before, after, { person, kind, meetingId, link }) {
    if (!after) return [];
    const rest = JSON.stringify(contentOf(after));
    return Object.keys({ ...before?.users, ...after.users }).flatMap((key) => {
      const path = `${after.id}.users.${key}`;
      const user = after.users[key];
      if (!user) return [{ path, expected: before.users[key], actual: undefined }];
      if (user.provider === 'placeholder') return [];
      const account = this.directory.get(key);
      if (!account) return [{ path, expected: 'somebody with an account', actual: user }];
      const added = !before?.users[key];
      if (added && key !== person?.key && !rest.includes(JSON.stringify(key))) {
        return [{ path, expected: undefined, actual: user }];
      }
      // Whoever joins does so under the name that they last signed in with there. Nobody joins a meeting that has been
      // deleted.
      const isJoining = kind === 'connection' && meetingId?.toLowerCase() === after.id && after.deletedAt === undefined;
      if (isJoining && key === person?.key) {
        return differences(link?.signedInWith ?? account.name, user.name, `${path}.name`);
      }
      // Their name may have changed since they were last looked up, but is always one that they've had.
      const names = [account.name, ...(account.formerNames ?? [])];
      return names.includes(user.name) ? [] : differences(account.name, user.name, `${path}.name`);
    });
  }

  /** Whoever sent something should hear how it went, once. */
  #checkAnswer(handler) {
    const { message, link, outcome, refusals } = handler;
    if (!message || !link.connected) return;
    const reasons = [
      ...message.answers.filter(({ ok }) => !ok).map(({ error }) => error ?? '(no reason)'),
      ...refusals,
    ];
    const accepted = message.answers.filter(({ ok }) => ok).length;
    const { refused, declined } = outcome;
    // What is sent to be answered is refused by its answer alone.
    const isAnswered = message.answers.length === (message.expectsAnswer ? 1 : 0);
    const fine = refused
      ? reasons.length === 1 && accepted === 0 && refused.test(reasons[0])
      : declined
        ? reasons.length === 1 && reasons[0] === '(no reason)'
        : reasons.length === 0;
    if (fine && isAnswered) return;
    this.#problem({
      what: 'the answer was wrong',
      differences: [
        {
          path: 'answer',
          expected: refused
            ? `1 refusal, matching ${refused}`
            : declined
              ? 'declined, with no reason'
              : message.expectsAnswer
                ? 'accepted'
                : 'no answer',
          actual: reasons.length > 0 ? reasons : message.answers,
        },
      ],
      handler,
    });
  }

  /** A request should be answered as its rule says, once its response has had time to arrive. */
  #checkResponse({ request, outcome, ...handler }) {
    if (!request || outcome.status === undefined) return;
    request.expected = outcome;
    const check = ({ status, body }) => {
      if (status === 0) return;
      const right = status === outcome.status && (!outcome.refused || outcome.refused.test(body.error));
      if (!right) {
        this.#problem({
          what: 'the response was wrong',
          differences: [{ path: 'response', expected: outcome, actual: { status, error: body?.error } }],
          handler: { ...handler, request },
        });
        return;
      }
      if (outcome.says === undefined) return;
      const { read = (all) => all, says } = outcome;
      const wrong = differences(says, read(body));
      if (wrong.length > 0) {
        this.#problem({ what: 'the response is wrong', differences: wrong, handler: { ...handler, request } });
      }
    };
    request.answered.then(check).catch((error) => (this.failure ??= error));
  }

  /** Everyone connected should have the same as the server, as they may see it. */
  #checkClients() {
    const connections = new Map(this.connected.map((one) => [one.meeting.id, one.connections]));
    for (const link of this.links) {
      const followed = this.meetings.get(link.meetingId);
      if (!link.connected || !link.state || !followed || followed.meeting.deletedAt !== undefined) continue;
      // Settling would no longer wait for them, and they would seem to be behind at random.
      if (link.traffic.size === 0) throw new CannotGoOn(`Lost track of ${link.person.name}’s connection`);
      // A page that is made to wait for what it's sent is allowed to be behind.
      if (link.behindBy > 0) continue;
      const all = differences(forClients(this.asSeenBy(link.person, followed.meeting)), forClients(link.state));
      // What was wrong already, and still is, isn't a new problem.
      const wrong = all.filter(({ path }) => !link.known?.has(path));
      link.known = new Set(all.map(({ path }) => path));
      if (wrong.length > 0)
        this.#problem({ what: 'a client has something else than the server', differences: wrong, link });
      const count = connections.get(link.meetingId);
      if (link.connections !== count && link.connections !== link.knownCount) {
        this.#problem({
          what: 'a client has the wrong number of people connected',
          differences: [{ path: 'connections', expected: count, actual: link.connections }],
          link,
        });
      }
      link.knownCount = link.connections === count ? undefined : link.connections;
      const { version } = followed.meeting.operational;
      // What ends leaves the meeting for the log, which has to come first.
      if (link.appendedAt === version && link.checkedAt !== version) {
        this.#problem({ what: 'for a moment, a client had a change but not what it added to the log', link });
      }
      link.checkedAt = version;
      link.appendedAt = undefined;
      if (!link.hasLog) continue;
      if (!link.logHasGap) {
        const entries = (log) => log.map(({ id, type }) => `${type} ${id}`);
        const wrongInLog = [
          ...differences(entries(followed.log), entries(link.log), 'log'),
          ...link.log.flatMap((entry, i) =>
            this.#agreed.has(entry) ? [] : differences(followed.log[i], entry, `log.${i}`),
          ),
        ];
        for (const entry of link.log) this.#agreed.add(entry);
        if (wrongInLog.length > 0) {
          this.#problem({ what: 'a client has another log than the server', differences: wrongInLog, link });
        }
      } else {
        this.#problem({ what: 'a client missed something that was added to the log', link });
      }
    }
  }

  /**
   * The meeting as `person` may see it: with other people's poll requests only if
   * they chair it, and so too with other people's points of order once it has
   * concluded (see `maySeePoint`).
   */
  asSeenBy(person, meeting) {
    const users = Object.fromEntries(
      Object.entries(meeting.users).map(([key, user]) => [
        key,
        this.premium.has(key) ? { ...user, isPremium: true } : user,
      ]),
    );
    const requests = (meeting.pollRequests ?? []).filter(
      ({ requesterId }) => requesterId === person.key || isChair(meeting, person.key),
    );
    const points = (meeting.pointsOfOrder ?? []).filter((point) => maySeePoint(meeting, point, person.key));
    return {
      ...meeting,
      users,
      pollRequests: requests.length > 0 ? requests : undefined,
      pointsOfOrder: points.length > 0 ? points : undefined,
    };
  }

  #problem({ handler, link, ...problem }) {
    this.hasFoundAny = true;
    const item = handler ?? this.releasing?.item;
    const during = item && {
      kind: item.kind,
      event: item.event ?? (item.method && `${item.method} ${item.url}`) ?? item.operation,
      payload: item.payload ?? item.request?.body,
      by: (handler ?? this.#linkOf(item))?.person?.name,
    };
    this.report({
      at: this.now,
      noticedBy: link?.person?.name ?? 'the server’s own copy',
      during,
      differences: [],
      ...problem,
    });
  }
}
