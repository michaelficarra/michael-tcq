// Chooses which 2 actions to set off at the same moment, by 2 people, to look
// for races. Weights would make most pairs of rare actions never meet, so the
// choice here is even: every pair that is possible at the moment is as likely as
// another, and those that this meeting hasn't seen yet go first.

import { agenda, imports, meeting, points, polls, queue, views } from './actions/index.mjs';

/** The pairs that are known to be delicate. Each is tried before any other that is possible. */
const KNOWN = [
  [queue.nextSpeaker, queue.nextSpeaker],
  [queue.nextSpeaker, queue.editOwn],
  [queue.nextSpeaker, queue.deleteOwn],
  [queue.nextSpeaker, queue.deferOwn],
  [queue.nextSpeaker, queue.support],
  [queue.nextSpeaker, queue.newTopic],
  [queue.nextSpeaker, queue.moveAny],
  [queue.undoNextSpeaker, queue.newTopic],
  [queue.nextSpeaker, points.raisePoint],
  [queue.nextSpeaker, agenda.nextAgendaItem],
  [agenda.nextAgendaItem, agenda.nextAgendaItem],
  [agenda.nextAgendaItem, queue.newTopic],
  [agenda.nextAgendaItem, queue.reply],
  [agenda.nextAgendaItem, queue.support],
  [agenda.nextAgendaItem, polls.vote],
  [agenda.nextAgendaItem, polls.requestPoll],
  [agenda.nextAgendaItem, polls.stopPoll],
  [agenda.nextAgendaItem, polls.startPoll],
  [agenda.nextAgendaItem, points.raisePoint],
  [agenda.nextAgendaItem, agenda.editConclusion],
  [agenda.editConclusion, agenda.editConclusion],
  [meeting.removeChair, agenda.editConclusion],
  [points.raisePoint, points.raisePoint],
  [points.dealWithPoint, points.dealWithPoint],
  [points.dealWithPoint, points.editPoint],
  [points.dealWithPoint, points.supportPoint],
  [points.dealWithPoint, points.withdrawPoint],
  [points.editPoint, points.supportPoint],
  [agenda.nextAgendaItem, agenda.editItem],
  [agenda.nextAgendaItem, agenda.deleteItem],
  [agenda.nextAgendaItem, agenda.deleteSession],
  [agenda.nextAgendaItem, agenda.moveEntry],
  [agenda.nextAgendaItem, agenda.editSavedQueue],
  [agenda.editSavedQueue, agenda.editSavedQueue],
  [agenda.editSavedQueue, agenda.deleteItem],
  [queue.undoNextSpeaker, queue.nextSpeaker],
  [queue.undoNextSpeaker, agenda.nextAgendaItem],
  [queue.undoNextSpeaker, queue.undoNextSpeaker],
  [queue.newTopic, queue.newTopic],
  [queue.closeQueue, queue.postStatement],
  [queue.moveAny, queue.moveAny],
  [queue.moveAny, queue.deleteOwn],
  [queue.editAny, queue.editOwn],
  [queue.editOwn, queue.support],
  [agenda.moveEntry, agenda.moveEntry],
  [agenda.moveEntry, agenda.deleteItem],
  [agenda.editItem, agenda.editItem],
  [agenda.addItem, agenda.deleteItem],
  [agenda.writePrologue, agenda.writePrologue],
  [meeting.rename, meeting.rename],
  [polls.stopPoll, polls.vote],
  [polls.stopPoll, polls.requestPoll],
  [polls.startPoll, polls.startPoll],
  [polls.startPoll, polls.requestPoll],
  [polls.startPoll, polls.approveRequest],
  [polls.approveRequest, polls.requestPoll],
  [polls.approveRequest, polls.withdrawRequest],
  [polls.approveRequest, polls.dismissRequest],
  [meeting.removeChair, meeting.removeChair],
  [meeting.removeChair, meeting.addChair],
  [meeting.removeChair, agenda.nextAgendaItem],
  [meeting.removeChair, queue.nextSpeaker],
  [imports.importFromUrl, meeting.removeChair],
  [imports.importFromFile, imports.importFromUrl],
  [imports.importFromUrl, imports.importFromUrl],
  [imports.importFromUrl, agenda.nextAgendaItem],
  [imports.importFromUrl, agenda.editItem],
  [imports.importFromUrl, agenda.moveEntry],
  [imports.importFromUrl, agenda.deleteItem],
  [views.reloadPage, queue.nextSpeaker],
  [views.reloadPage, agenda.nextAgendaItem],
];

/** What a crowd may do at once, as when a topic is raised, a poll starts, or the sound fails. */
const CROWDS = new Set([
  queue.newTopic,
  queue.postStatement,
  queue.support,
  polls.vote,
  queue.reply,
  points.raisePoint,
  points.supportPoint,
]);

/** What somebody fills something in for, so that others can change what it's about before they are done. */
const FORMS = new Set([
  agenda.addItem,
  agenda.addSession,
  agenda.editItem,
  agenda.editSession,
  agenda.moveEntry,
  agenda.writePrologue,
  agenda.writeEpilogue,
  agenda.nextAgendaItem,
  imports.importFromUrl,
  meeting.rename,
  meeting.addChair,
  polls.startPoll,
  polls.requestPoll,
  polls.approveRequest,
  queue.newTopic,
  queue.reply,
  queue.question,
  points.raisePoint,
  points.editPoint,
  agenda.editConclusion,
  agenda.editSavedQueue,
  queue.editOwn,
  queue.editAny,
  queue.deleteOwn,
  queue.deleteAny,
  queue.deferOwn,
  queue.moveAny,
  queue.restoreQueue,
]);

/** How many times somebody looks for a way to do their part to the very thing that the other is busy with. */
const TRIES = 40;

const nameOf = (a, b) => [a.name, b.name].sort().join(' × ');
const KNOWN_NAMES = new Set(KNOWN.map((pair) => nameOf(...pair)));

/** Every ID that an action is about, and whoever it is about. */
const subjects = (params) => {
  const { provider, accountId } = params.user ?? params;
  return [
    ...Object.entries({ ...params, ...params.continuation }).flatMap(([key, value]) =>
      /(^id|Id)$/.test(key) && typeof value === 'string' ? [value] : [],
    ),
    ...(provider ? [`${provider}:${accountId}`] : []),
  ];
};

/** Actions that take something away from whoever else is using it, by their names. */
const TAKES_AWAY = /^(delete|dismiss|remove|take down|withdraw)/;

export class Races {
  /** How many times each pair has been tried, by its name. */
  tried = new Map();

  constructor(random, actions) {
    this.random = random;
    this.actions = actions;
  }

  /**
   * Choose who does what at the same moment, as attempts with their `params`, or
   * null if nothing can meet. `choose(person, action, random)` gives what `person`
   * would do, or null if they can't do it now, and `pick(people)` picks somebody.
   * Where it `isCrowd`, a few people or more do 1 of the 2 actions. `form` is the
   * attempt that has something to fill in, if there is one.
   */
  next(people, choose, pick, { isCrowd = false } = {}) {
    const able = new Map();
    for (const action of this.actions) {
      const who = people.filter((person) => choose(person, action, this.random));
      if (who.length > 0) able.set(action, who);
    }

    const pairs = [...able.keys()].flatMap((a, i, actions) =>
      actions
        .slice(i)
        .filter((b) => new Set([...able.get(a), ...able.get(b)]).size > 1)
        .filter((b) => !isCrowd || CROWDS.has(a) || CROWDS.has(b))
        .map((b) => [a, b]),
    );
    if (pairs.length === 0) return null;
    const timesTried = (pair) => this.tried.get(nameOf(...pair)) ?? 0;
    const fewest = Math.min(...pairs.map(timesTried));
    const freshest = pairs.filter((pair) => timesTried(pair) === fewest);
    const known = freshest.filter((pair) => KNOWN_NAMES.has(nameOf(...pair)));
    const pair = this.random.pick(known.length > 0 ? known : freshest);
    const name = nameOf(...pair);
    this.tried.set(name, timesTried(pair) + 1);

    // Whichever has fewer people to do it goes first, so that the other is left
    // somebody, and what a crowd does goes last.
    const rank = (action) => (isCrowd && CROWDS.has(action) ? people.length : 0) + able.get(action).length;
    const [a, b] = pair.sort((one, other) => rank(one) - rank(other));
    const first = pick(able.get(a));
    const params = choose(first, a, this.random);
    const others = this.random.shuffle(able.get(b).filter((person) => person !== first));
    if (!params || others.length === 0) return null;
    const second = pick(others);
    others.sort((one, other) => (other === second) - (one === second));
    // Whoever it's done to has the most to lose by it.
    const isAbout = ({ key }) => subjects(params).includes(key);
    others.sort((one, other) => isAbout(other) - isAbout(one));
    const attempts = [{ person: first, action: a, params }];
    for (const person of others.slice(0, isCrowd ? this.random.int(2, 12) : 1)) {
      attempts.push({
        person,
        action: b,
        params: this.#aboutTheSame([...subjects(params), first.key], () => choose(person, b, this.random)),
      });
    }
    const made = attempts.filter((attempt) => attempt.params);
    return { name, attempts: made, form: made.find(({ action }) => FORMS.has(action)) };
  }

  /**
   * Choose what one of `people` does to whatever somebody is half-way through
   * doing something to, given `params`, what they are doing it with, and
   * `written`, the ID of what is new and open for them to write, if anything is. Gives
   * null if nobody can do anything to it.
   */
  meddle({ params: theirs, written }, people, choose) {
    const ids = [...subjects(theirs), ...(written ? [written] : [])];
    if (ids.length === 0) return null;
    const shuffled = this.random.shuffle(people);
    const actions = this.random.shuffle(this.actions);
    // Nothing is harder to cope with than losing what one is working on.
    if (this.random.chance(0.5)) actions.sort((a, b) => TAKES_AWAY.test(b.name) - TAKES_AWAY.test(a.name));
    for (const action of actions) {
      for (const person of shuffled) {
        const params = this.#aboutTheSame(ids, () => choose(person, action, this.random));
        if (params && subjects(params).some((id) => ids.includes(id))) return { person, action, params };
      }
    }
    return null;
  }

  /** What `choose` gives, if it can be, about 1 of `ids`, as that is where 2 actions are likeliest to clash. */
  #aboutTheSame(ids, choose) {
    let last;
    for (let i = 0; i < TRIES; i++) {
      last = choose() ?? last;
      if (last && subjects(last).some((id) => ids.includes(id))) return last;
    }
    return last;
  }
}
