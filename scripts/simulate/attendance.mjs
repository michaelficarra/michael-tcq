// Who is in the meeting: people arrive, leave, come back, and lose their
// connections, and sometimes everybody does at once.

import { signInAgain } from './actions/meeting.mjs';
import { ApiLink } from './apiClient.mjs';
import { BrowserLink, WAYS_IN } from './browserClient.mjs';
import { NOT_FOUND } from './engine.mjs';
import { CannotGoOn } from './serverProcess.mjs';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/**
 * The longest that a page may take to connect again once it can. The app waits
 * longer after each failure, up to half a minute.
 */
const RECOVERS_MS = 40 * SECOND;

/** How many connections somebody may have open at once, unless they are an admin, by the PRD's **Limits**. */
const MOST_CONNECTIONS = 20;

/** How often an admin tries to restore a meeting before something must be wrong. */
const MOST_RESTORES = 10;

/** The longest that a page may take to reload once it has said that it will. */
const RELOADS_MS = 15 * SECOND;

export class Attendance {
  /** The version of the server that each page was last expected to reload for. */
  #reloadsFor = new WeakMap();

  /**
   * `options` are the `server`, the `engine`, the `browser` and the `pages` that
   * look at its pages, if any, the `people`, `report`, which takes a problem,
   * and `record`, which takes what happened for the action log.
   * `meetingId` follows once there is a meeting.
   */
  constructor(options) {
    Object.assign(this, options);
  }

  /** Those who are connected. */
  get present() {
    return this.people.filter(({ links }) => links[0]?.connected);
  }

  async #pass(ms) {
    await this.engine.advanceTo(this.engine.now + ms);
  }

  #notice(person, what) {
    this.report({ at: this.engine.now, noticedBy: person.name, what, differences: [] });
  }

  /**
   * Set up another meeting, with `person` in it from another tab, in which
   * nobody does anything once it's under way. So whatever changes there is a
   * mistake.
   */
  async openBystander(person, meetingId) {
    const { server, engine } = this;
    const { session } = person;
    this.bystander = new ApiLink({ server, session, meetingId, typed: meetingId, person, transports: ['websocket'] });
    engine.links.add(this.bystander);
    await engine.outlast(this.bystander.open(), () => this.bystander.isJoining);
    for (const [event, payload] of [
      ['agenda:add', { name: 'Whatever else is going on', presenters: [], duration: 30 }],
      ['agenda:add', { name: 'Nothing will come of this', presenters: [] }],
      ['meeting:nextAgendaItem', { currentAgendaItemId: null }],
      ['queue:add', { type: 'topic', topic: 'This stays where it is' }],
      ['pointOfOrder:raise', { reason: 'And so does this' }],
    ]) {
      this.bystander.send(event, payload);
      await engine.until();
    }
  }

  // --- One at a time ---

  /** Let `person` in for the 1st time, by an ID `inCapitals`, or by `polls` in place of a WebSocket, if they use the API. */
  async join(person, { inCapitals, polls } = {}) {
    this.record({ op: 'join', who: person.key, params: { inCapitals, polls } });
    const { server, browser, meetingId, engine } = this;
    const transports = polls ? ['polling'] : ['websocket'];
    const link = person.usesBrowser
      ? new BrowserLink({
          server,
          browser,
          meetingId,
          person,
          window: person.window,
          webSockets: person.webSockets,
          fault: this.pageFault,
          seed: this.random.fork(`page of ${person.key}`).seed,
          titleOf: () => engine.meetings.get(meetingId).meeting.title,
        })
      : this.#apiLink(person, { transports, inCapitals });
    person.links = [link];
    engine.links.add(link);
    await engine.outlast(link.open(), () => link.isJoining);
  }

  #apiLink(person, { transports = ['websocket'], inCapitals } = {}) {
    const { server, meetingId } = this;
    // Capitals make no difference.
    const typed = inCapitals ? meetingId.toUpperCase() : meetingId;
    return new ApiLink({ server, session: person.session, meetingId, typed, person, transports });
  }

  // Somebody who uses the API can have the meeting open in several tabs, or on
  // several devices, as `links`. The 1st is the one that they are using, and the
  // others only listen.

  /** Somebody opens the meeting in another tab as well, and uses that one from then on. */
  async openAnotherTab(person) {
    const link = this.#apiLink(person);
    person.opening = link;
    this.engine.links.add(link);
    await link.open();
    person.opening = undefined;
    // It shows them whatever they had yet to see in the one before.
    person.links[0].catchUp();
    person.links.unshift(link);
    person.sentBefore = 0;
  }

  /** Somebody uses any of their tabs from now on, unless theirs is behind. Gives a function that puts this back. */
  turnToAnyTab({ links }, random) {
    const before = [...links];
    if (links.length > 1 && !links[0].isBehind) links.unshift(...links.splice(random.int(0, links.length - 1), 1));
    return () => links.splice(0, links.length, ...before);
  }

  /** Somebody closes every tab but the one that they are using. */
  closeOtherTabs(person) {
    for (const link of person.links.splice(1)) {
      this.engine.links.delete(link);
      link.close();
    }
  }

  /**
   * Somebody opens the meeting as often as they may, and once more, which they are
   * told is too many, until they close some.
   */
  async openTooMany(person) {
    const [link] = person.links;
    // Their way in is to come until this is done.
    person.opening = { isJoining: true };
    const open = person.links.reduce((sum, { traffic }) => sum + traffic.size, 0);
    for (let i = open; i < MOST_CONNECTIONS; i++) await link.knock(this.meetingId, { stays: true });
    const reason = await link.knock();
    link.closeOthers();
    const later = await link.knock();
    person.opening = undefined;
    if (!/too many/i.test(reason ?? '')) this.#notice(person, `with 1 connection too many, they were told “${reason}”`);
    if (later !== undefined) this.#notice(person, `once they had closed some, they were told “${later}”`);
  }

  #waysToJoin() {
    return { inCapitals: this.random.chance(0.1) || undefined, polls: this.random.chance(0.1) || undefined };
  }

  /** Everybody who is due to arrive by `time` does, each at their own time. */
  async arrivals(time) {
    const due = this.people
      .filter(({ links, arrivesAt }) => links.length === 0 && arrivesAt <= time)
      .sort((a, b) => a.arrivesAt - b.arrivesAt);
    for (const person of due) {
      await this.engine.advanceTo(person.arrivesAt);
      await this.join(person, this.#waysToJoin());
    }
  }

  /** Somebody closes the meeting, to open it again after `away`. */
  async leave(person, away) {
    this.depart(person);
    person.returnsAt = this.engine.now + away;
    await person.links[0].close();
  }

  /**
   * Somebody signs in again, perhaps under another `name`, and comes straight back.
   * Somebody who has the meeting open `elsewhere`, on another device, stays signed
   * in there as they were, under the name that they had.
   */
  async signInAgain(person, name, { elsewhere } = {}) {
    if (elsewhere && person.links.length === 1) await this.openAnotherTab(person);
    const others = elsewhere ? person.links.splice(1) : [];
    this.depart(person);
    person.links.push(...others);
    const [link] = person.links;
    await link.close();
    this.rename(person, name);
    await person.session.signIn(person);
    await link.reopen();
  }

  /**
   * Somebody's network fails for as long as `away`, or their computer `isAsleep`.
   * A page stays open meanwhile, and has to recover by itself.
   */
  async loseConnection(person, away, { isAsleep } = {}) {
    this.depart(person);
    person.returnsAt = this.engine.now + away;
    const [link] = person.links;
    await (link.loseConnection ? link.loseConnection({ isAsleep }) : link.close());
  }

  /**
   * Expect everybody to see that somebody is disconnected, if they have anything
   * left to write, and what they are half-way through to be out of date. Their
   * other tabs go as well.
   */
  depart(person) {
    this.closeOtherTabs(person);
    const [link] = person.links;
    this.engine.departures.push({ meetingId: this.meetingId, link });
    if (person.halfway) person.halfway.isOutOfDate = true;
    // Whatever was held back is never coming.
    person.lagsFor = undefined;
    link.catchUp();
  }

  /** Load somebody's page again, as they do when something about it seems wrong. */
  async reload(person) {
    this.depart(person);
    await person.links[0].reload();
    person.links[0].lookedAt = undefined;
  }

  /** Those who said when they would be back, and whose networks have recovered by now, return. */
  async welcomeBack() {
    for (const person of this.people) {
      if (person.returnsAt === undefined || person.returnsAt > this.engine.now) continue;
      await this.return(person, person.usesBrowser ? this.random.pick(Object.keys(WAYS_IN)) : undefined);
    }
  }

  /** Somebody who left comes back, by one of the `WAYS_IN` if they use a browser, or their network is back. */
  async return(person, way) {
    this.record({ op: 'return', who: person.key, params: { way } });
    person.returnsAt = undefined;
    const [link] = person.links;
    if (link.network?.isCutOff) {
      await link.reconnect();
      await this.recover(person);
    } else {
      await this.engine.outlast(link.reopen(way), () => link.isJoining);
    }
  }

  /** See that somebody's page connects by itself, now that it can, and reloads if it's from before a deploy. */
  async recover(person) {
    const [link] = person.links;
    const since = this.engine.now;
    while (!link.connected && this.engine.now < since + RECOVERS_MS) {
      await this.#pass(SECOND);
      this.#expectReloads();
    }
    if (!link.connected) {
      this.#notice(person, 'the page didn’t connect again, though it could');
      await this.engine.outlast(this.reload(person), () => person.links[0].isJoining);
      return;
    }
    if (!link.isOutdated) return;

    // It says so, and leaves time to copy anything that was being typed.
    if (person.halfway) person.halfway.isOutOfDate = true;
    // Whatever the server has lost of the log is still on the page, which has been reported already.
    if (!this.engine.hasLostLog) await this.engine.until(this.pages.look(link, true));
    this.#expectReloads();
    const saidAt = this.engine.now;
    while (link.isOutdated && this.engine.now < saidAt + RELOADS_MS) {
      await this.#pass(SECOND);
      this.#expectReloads();
    }
    // Where WebSockets are blocked, the new page connects only at its 2nd attempt.
    while (!link.connected && this.engine.now < saidAt + RELOADS_MS + RECOVERS_MS) await this.#pass(SECOND);
    link.lookedAt = undefined;
    if (!link.isOutdated) return;
    this.#notice(person, 'the page didn’t reload for the new version');
    await this.engine.outlast(this.reload(person), () => person.links[0].isJoining);
  }

  /**
   * Expect every page that has connected to a newer server than it came from to
   * leave the meeting for a moment, as it reloads. Each does so in its own time,
   * while others are still finding their way back. Whatever its owner was typing
   * goes with it, so what they send from then on may be anything.
   */
  #expectReloads() {
    const { version } = this.server;
    for (const { usesBrowser, links, halfway } of this.people) {
      const [link] = links;
      if (!usesBrowser || !link?.isOutdated || this.#reloadsFor.get(link) === version) continue;
      this.#reloadsFor.set(link, version);
      if (halfway) Object.assign(halfway, { isOutOfDate: true, isOnFreshPage: true });
      this.engine.departures.push({ meetingId: this.meetingId, link });
    }
  }

  // --- Everybody at once ---

  /**
   * Every connection to the meeting is about to go, including any that somebody
   * who is signing in again has left open on another device. Gives those who are
   * here, who have to find their own way back.
   */
  departAll() {
    const here = this.present;
    for (const person of this.people) if (here.includes(person) || person.links.length > 1) this.depart(person);
    return here;
  }

  /** The network that `people` share fails for as long as `away`. */
  async failNetwork(people, away) {
    for (const person of people) await this.loseConnection(person, away);
  }

  /**
   * `admin` deletes the meeting, and restores it after `away`. Everybody is told
   * that there is no such meeting, and finds everything in its place afterwards.
   * If it's `unseen`, the others' pages have no network just then, and find out
   * as they connect again.
   */
  async deleteAndRestore(random, admin, away, { unseen }) {
    const here = this.departAll();
    const cutOff = here.filter((person) => unseen && person.usesBrowser && person !== admin);
    for (const { links } of cutOff) await links[0].loseConnection();
    const isDeleted = await this.administer(admin, true);
    if (!isDeleted) {
      // Nobody else has been disconnected.
      this.engine.departures = [];
      // Nobody can tell that they tried, as the meeting is as it was, unless something is wrong, and then nobody could go on.
      if (this.engine.meetings.get(this.meetingId).meeting.deletedAt) await this.#restore(admin);
      for (const person of cutOff) {
        await person.links[0].reconnect();
        await this.recover(person);
      }
      return;
    }
    for (const { links } of cutOff) await links[0].reconnect();
    for (const person of here) {
      if (person.usesBrowser) await this.#seeItGone(person);
      else await this.#expectRefusal(person);
    }
    await this.#pass(away);
    await this.#restore(admin);
    for (const person of random.shuffle(here)) {
      if (person.usesBrowser) await this.#findAgain(person, random);
      else await this.engine.outlast(person.links[0].reopen(), () => person.links[0].isJoining);
    }
  }

  /** Restore the meeting, trying again while `admin` is told that it didn't work, as it may not if it can't be saved. */
  async #restore(admin) {
    for (let i = 0; i < MOST_RESTORES; i++) {
      if (await this.administer(admin, false)) return;
      if (!this.engine.meetings.get(this.meetingId).meeting.deletedAt) return;
    }
    throw new CannotGoOn(`The meeting wasn’t restored in ${MOST_RESTORES} attempts`);
  }

  /** Somebody who tries to join through the API is told that there is no such meeting. */
  async #expectRefusal(person) {
    const reason = await this.engine.until(person.links[0].knock());
    if (!NOT_FOUND.test(reason ?? '')) this.#notice(person, `trying to join, they were told “${reason}”`);
  }

  /** Somebody's page finds out by itself that the meeting has gone, and says so. */
  async #seeItGone(person) {
    const [link] = person.links;
    if (person.halfway) person.halfway.isOutOfDate = true;
    link.lookedAt = undefined;
    const since = this.engine.now;
    while (!(await link.isLost())) {
      if (this.engine.now > since + RECOVERS_MS) {
        this.#notice(person, 'the page didn’t say that the meeting had gone');
        return;
      }
      await this.#pass(SECOND);
    }
  }

  /** Somebody tries the link again from the page that says there is no such meeting, or loads it again. */
  async #findAgain(person, random) {
    const [link] = person.links;
    // Whatever they had typed has gone with the meeting.
    if (person.halfway) person.halfway.isOnFreshPage = true;
    if (random.chance(0.5) && (await link.isLost())) {
      // They may have been in the middle of something in a dialog, perhaps in a field of it that takes the 1st Escape
      // for itself, as a saved topic's does to put back what it said.
      const dialogs = link.page.getByRole('dialog');
      for (let presses = 0; presses < 3 && (presses === 0 || (await dialogs.count()) > 0); presses++) {
        await link.page.keyboard.press('Escape');
        await link.rest();
      }
      await this.engine.until(link.page.getByRole('button', { name: 'Join', exact: true }).click());
      const since = this.engine.now;
      while (!link.connected && this.engine.now < since + RELOADS_MS) await this.#pass(SECOND);
      if (link.connected) return;
      this.#notice(person, '“Join” didn’t open the meeting once it had been restored');
    }
    await this.engine.outlast(link.reload(), () => link.isJoining);
  }

  /**
   * Stop the server and start it again, as a deploy does if there's a `version`
   * to change to, with other `admins` if any are given, by key. Everybody has to
   * find their own way back.
   */
  async redeploy(random, version = this.server.version, admins) {
    const here = this.departAll();
    this.server.version = version;
    if (admins) this.appoint(admins);
    await this.engine.restart(random.fork('saves'));
    await this.engine.outlast(this.bystander.reopen(), () => this.bystander.isJoining);
    for (const person of random.shuffle(here)) {
      this.#expectReloads();
      if (person.usesBrowser) await this.recover(person);
      else await this.engine.outlast(person.links[0].reopen(), () => person.links[0].isJoining);
    }
    // Their pages still have the part of the log that the server has lost, until they load again.
    if (!this.engine.hasLostLog) return;
    this.engine.hasLostLog = false;
    for (const person of this.present)
      if (person.usesBrowser) await this.engine.outlast(this.reload(person), () => person.links[0].isJoining);
  }
}

export const REDEPLOY = {
  name: 'the server is redeployed',
  timesPerMeeting: 1,
  fuel: 25,
  choose({ random, people }) {
    // A server that stops and starts again by itself has the version that it had, but any deploy has a new one, even
    // if only the list of admins has changed.
    const isNewVersion = random.chance(0.6);
    const admins = random
      .shuffle(people)
      .slice(0, random.int(1, 2))
      .map(({ key }) => key);
    return { isNewVersion, admins: isNewVersion && random.chance(0.5) ? admins : undefined };
  },
  happen: (attendance, { isNewVersion, admins }, random, n) =>
    attendance.redeploy(random, isNewVersion ? `simulated-${n}` : undefined, admins),
};

/** What happens to the whole room, by name, with what it's like as `choose` decides. */
export const EVENTS = [
  REDEPLOY,
  {
    name: 'an admin deletes the meeting, and restores it',
    timesPerMeeting: 0.1,
    fuel: 25,
    choose({ random, present, people }) {
      const admins = present.filter(({ admin }) => admin);
      // Whoever is signing in again would come back to no meeting, and only a page has a way on from there.
      const isAnyoneReturning = people.some(({ halfway }) => halfway?.action === signInAgain);
      if (admins.length === 0 || isAnyoneReturning) return null;
      const away = random.duration(10 * SECOND, 10 * MINUTE);
      return { admin: random.pick(admins).key, away, unseen: random.chance(0.4) };
    },
    // In a replay, the lines that brought them here may be gone.
    isPossible: ({ present }, { admin }) => present.some((person) => person.key === admin && person.admin),
    happen(attendance, { admin, away, unseen }, random) {
      const person = attendance.present.find(({ key }) => key === admin);
      return attendance.deleteAndRestore(random, person, away, { unseen });
    },
  },
  {
    name: 'the shared network fails',
    timesPerMeeting: 1,
    fuel: 25,
    choose: ({ random, present }) => ({
      people: random.shuffle(present.map(({ key }) => key)).slice(0, Math.ceil(present.length / 2)),
      away: random.duration(5 * SECOND, 2 * MINUTE),
    }),
    happen: (attendance, { people, away }) =>
      attendance.failNetwork(
        attendance.present.filter(({ key }) => people.includes(key)),
        away,
      ),
  },
];
