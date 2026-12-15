// What chairs do with the agenda.

import {
  conclusionOf,
  continuationPlaces,
  endsSession,
  finishedIn,
  itemsToCome,
  looksUnfinished,
  mayCorrect,
  nextItem,
  passed,
  paused,
  placeOfNext,
  reference,
  running,
  suggestedEstimate,
  suggestedPlace,
  withNext,
} from '../room.mjs';

const itemsOf = (meeting) => meeting.agenda.filter(({ kind }) => kind === 'item');
const sessionsOf = (meeting) => meeting.agenda.filter(({ kind }) => kind === 'session');
const isPast = (meeting, { id }) => meeting.agenda.findIndex((entry) => entry.id === id) < passed(meeting);
const upcoming = (meeting) =>
  itemsOf(meeting).filter((item) => item.id !== meeting.current.agendaItemId && !isPast(meeting, item));

/** Somebody to present, as a chair names them: picked from the suggestions, or typed. */
function presenter({ random, others, person }) {
  if (others.length === 0 || random.chance(0.1))
    return { handle: random.pick(['Invited Guest', 'A. N. Other', 'Dr. Example', 'ضيف مدعو']) };
  const { provider, accountId, handle } = random.pick(others);
  // Only people with accounts at GitHub can be found by name, and only by others there.
  if (provider === 'github' && person.provider === 'github' && random.chance(0.3)) return { handle };
  return { provider, accountId };
}

const presenters = (context) => {
  const count = context.random.weighted([1, 0, 2, 3], (n) => [1, 10, 2, 1][n]);
  const chosen = Array.from({ length: count }, () => presenter(context));
  // Naming somebody twice is a mistake that the form doesn't allow.
  const nameOf = (one) => context.keyOf(one);
  return chosen.filter((one, i) => chosen.findIndex((other) => nameOf(other) === nameOf(one)) === i);
};

const after = ({ meeting, random }) =>
  meeting.agenda.length > 0 && random.chance(0.4) ? { afterId: random.pick(meeting.agenda).id } : {};

export const addItem = {
  name: 'add an agenda item',
  role: 'chair',
  timesPerMeeting: 8,
  timesBeforehand: 100,
  fuel: 2,
  choose(context) {
    const { name, duration } = context.content.item(context.random);
    const estimate = context.random.chance(0.85) ? { duration } : {};
    return { name, presenters: presenters(context), ...estimate, ...after(context) };
  },
  api: ({ link }, params) => void link.send('agenda:add', params),
};

export const addSession = {
  name: 'add a session',
  role: 'chair',
  timesPerMeeting: 1,
  timesBeforehand: 5,
  fuel: 2,
  choose: (context) => ({ ...context.content.session(context.random), ...after(context) }),
  api: ({ link }, params) => void link.send('session:add', params),
};

export const editItem = {
  name: 'edit an agenda item',
  role: 'chair',
  timesPerMeeting: 12,
  timesBeforehand: 6,
  fuel: 2,
  choose(context) {
    const { meeting, random, content } = context;
    const items = random.chance(0.8) ? itemsOf(meeting).filter((item) => !isPast(meeting, item)) : itemsOf(meeting);
    if (items.length === 0) return null;
    const { id, name, durationMs, presenterIds } = random.pick(items);
    // What a finished item took is in whole minutes in its form, where typing the same again changes nothing.
    const minutes = durationMs === undefined ? null : Math.round(durationMs / 60_000);
    const changes = {
      name() {
        const { name: other } = content.item(random);
        return { name: random.chance(0.5) || other === name ? `${name} (continued)` : other };
      },
      presenters() {
        const chosen = presenters(context);
        const isSame = chosen.map((one) => context.keyOf(one)).join() === presenterIds.join();
        return isSame ? {} : { presenters: chosen };
      },
      duration: () => ({
        duration: random.pick([null, 5, 10, 15, 30, 45, 60, 90].filter((other) => other !== minutes)),
      }),
    };
    const chosen = random.shuffle(Object.keys(changes)).slice(
      0,
      random.weighted([1, 2, 3], (n) => 4 - n),
    );
    const changed = Object.assign({}, ...chosen.map((change) => changes[change]()));
    return Object.keys(changed).length === 0 ? null : { id, ...changed };
  },
  api: ({ link }, params) => void link.send('agenda:edit', params),
};

export const editSession = {
  name: 'edit a session',
  role: 'chair',
  timesPerMeeting: 1,
  timesBeforehand: 1,
  fuel: 2,
  choose({ meeting, random }) {
    const sessions = sessionsOf(meeting);
    if (sessions.length === 0) return null;
    const { id, name, capacity } = random.pick(sessions);
    return random.chance(0.5)
      ? { id, capacity: random.pick([60, 90, 120, 180, 210].filter((other) => other !== capacity)) }
      : { id, name: `${name} (moved)` };
  },
  api: ({ link }, params) => void link.send('session:edit', params),
};

/** The chance that whoever moves an item has an end of its session in mind. */
const TO_AN_END = 0.3;

/** The chance that whoever moves an item still to come, during the meeting, wants it to come next, as for a presenter who has to leave early. */
const AS_NEXT = 0.3;

export const moveEntry = {
  name: 'move an agenda item or session',
  role: 'chair',
  formRoute: 'with Move to…',
  timesPerMeeting: 10,
  timesBeforehand: 6,
  fuel: 2,
  choose({ meeting, random }) {
    if (meeting.agenda.length < 2) return null;
    const places = [null, ...meeting.agenda.map((entry) => entry.id)];
    const from = random.int(1, meeting.agenda.length);
    const id = places[from];
    places.splice(from - 1, 2);
    // Often, it's the top or the bottom of its session that somebody wants it at.
    const isSession = (one) => meeting.agenda.some((entry) => entry.id === one && entry.kind === 'session');
    const start = places.slice(0, from).findLastIndex(isSession);
    const next = places.findIndex((one, i) => i >= from && isSession(one));
    const ends = [places[Math.max(0, start)], places.at(start === -1 || next === -1 ? -1 : next - 1)];
    const fit = ends.filter((one) => one !== places[from - 1]);
    const afterId = random.pick(!isSession(id) && fit.length > 0 && random.chance(TO_AN_END) ? fit : places);
    // The place is chosen for being the next, rather than for itself, which says which item was current then.
    const toBeNext = placeOfNext(meeting, id);
    if (toBeNext !== undefined && random.chance(AS_NEXT)) {
      return { id, afterId: toBeNext, currentAgendaItemId: meeting.current.agendaItemId ?? null };
    }
    return { id, afterId };
  },
  api: ({ link }, params) => void link.send('agenda:reorder', params),
};

export const deleteItem = {
  name: 'delete an agenda item',
  role: 'chair',
  timesPerMeeting: 2,
  timesBeforehand: 2,
  fuel: 2,
  choose({ meeting, random }) {
    const items = upcoming(meeting);
    // Nobody deletes the last thing that there is to discuss.
    return items.length < 2 ? null : { id: random.pick(items).id };
  },
  api: ({ link }, params) => void link.send('agenda:delete', params),
};

export const deleteSession = {
  name: 'delete a session',
  role: 'chair',
  timesPerMeeting: 0.3,
  timesBeforehand: 0.5,
  fuel: 2,
  choose({ meeting, random }) {
    const sessions = sessionsOf(meeting);
    return sessions.length === 0 ? null : { id: random.pick(sessions).id };
  },
  api: ({ link }, params) => void link.send('session:delete', params),
};

export const writeUnsupported = {
  name: 'write what a conclusion can’t hold, and think better of it',
  role: 'chair',
  timesPerMeeting: 2,
  fuel: 2,
  choose: ({ meeting, random, content }) =>
    running(meeting)
      ? { currentAgendaItemId: meeting.current.agendaItemId, conclusion: content.unsupported(random) }
      : null,
  api: ({ link }, params) => void link.send('meeting:nextAgendaItem', params),
};

export const editConclusion = {
  name: 'correct a conclusion in the Log',
  timesPerMeeting: 10,
  fuel: 2,
  // Chairs correct any, and presenters those of their own items.
  choose({ meeting, person, random, content, seenLog, isLogBroken }) {
    if (isLogBroken()) return null;
    const log = seenLog();
    const finished = finishedIn(log).filter(({ started }) => mayCorrect(meeting, person.key, started));
    if (finished.length === 0) return null;
    // It's the one that was just written in a hurry that is likeliest to need it.
    const { id: finishedId } = random.chance(0.5) ? finished.at(-1) : random.pick(finished);
    const { text, latestId } = conclusionOf(log, finishedId);
    // "Saving an empty conclusion removes it, and saving it unchanged does nothing."
    const way = random.weighted(
      ['correct', 'remove', 'keep'],
      (one) => ({ correct: 6, remove: text ? 1 : 0, keep: 1 })[one],
    );
    const conclusion = { correct: content.correction(random, text), remove: '', keep: text ?? '' }[way];
    return { finishedId, latestId, conclusion };
  },
  api: ({ link }, params) => void link.send('conclusion:edit', params),
};

/** Writing the prologue or epilogue, changing it, or clearing it. */
const writeSection = (section, event) => ({
  name: `write the ${section}`,
  role: 'chair',
  timesPerMeeting: 1,
  timesBeforehand: 1,
  fuel: 2,
  choose: ({ meeting, random, content }) => ({
    [section]: meeting[section] && random.chance(0.2) ? '' : content[section](random),
  }),
  api: ({ link }, params) => void link.send(event, params),
});

export const writePrologue = writeSection('prologue', 'agenda:setPrologue');
export const writeEpilogue = writeSection('epilogue', 'agenda:setEpilogue');

/** Authors that a chair may name in a queue who have no account that can be found. */
const STRANGERS = ['invited-guest', 'a-n-other'];

/** An entry that a chair writes in a queue to save with an item: their own, or somebody else's. */
function savedEntry({ meeting, person, random, content }) {
  const type = random.pick(['topic', 'topic', 'reply', 'question']);
  const topic = random.chance(0.3) ? content.statement(random) : content.topic(random, type);
  const known = Object.keys(meeting.users).filter((key) => meeting.users[key].provider !== 'placeholder');
  const author = random.weighted(['own', 'known', 'stranger'], (one) => ({ own: 2, known: 4, stranger: 0.5 })[one]);
  if (author === 'stranger') return { type, topic, asUsername: random.pick(STRANGERS) };
  // "An entry without an author is the chair's own", unless what it says ends as an author would.
  if (author === 'own' && !topic.endsWith(')')) return { type, topic };
  return { type, topic, asUsername: reference(meeting, author === 'own' ? person.key : random.pick(known)) };
}

export const editSavedQueue = {
  name: 'change the queue saved with an agenda item',
  role: 'chair',
  timesPerMeeting: 6,
  timesBeforehand: 2,
  fuel: 2,
  choose(context) {
    const { meeting, random, content } = context;
    const others = itemsOf(meeting).filter(({ id }) => id !== meeting.current.agendaItemId);
    const saved = others.filter(({ savedQueue }) => savedQueue);
    const ahead = others.filter((item) => !isPast(meeting, item));
    if (others.length === 0) return null;
    const { id, savedQueue = [] } = random.pick(
      saved.length > 0 && random.chance(0.6) ? saved : ahead.length > 0 && random.chance(0.9) ? ahead : others,
    );
    const entries = savedQueue.map((entry) => ({
      type: entry.type,
      topic: content.copied(entry),
      asUsername: reference(meeting, entry.userId),
    }));
    const add = () => {
      for (let i = random.int(1, 3); i > 0; i--) entries.splice(random.int(0, entries.length), 0, savedEntry(context));
      return entries;
    };
    // What isn't changed should stay as it was, so most of them leave most of it alone.
    const ways = {
      add,
      drop: () => entries.toSpliced(random.int(0, entries.length - 1), 1),
      reword: () => entries.with(random.int(0, entries.length - 1), savedEntry(context)),
      repeat: () => [...entries, random.pick(entries)],
      reorder: () => random.shuffle(entries),
      clear: () => [],
      keep: () => entries,
    };
    const likely = { add: 4, drop: 3, reword: 2, repeat: 0.5, reorder: 1, clear: 0.5, keep: 0.5 };
    const way = entries.length === 0 ? 'add' : random.weighted(Object.keys(ways), (one) => likely[one]);
    return { id, entries: ways[way]() };
  },
  api: ({ link }, params) => void link.send('agenda:setSavedQueue', params),
};

/** The chance that a chair puts what is left of an unfinished item off until later. */
const CONTINUES = 0.35;

/** The chance that a chair takes the agenda out of order, as "When a presenter has to leave early, or isn't there yet". */
const REORDERS = 0.15;

/** The ID of the item that a chair starts in place of what the agenda has next, if they do, out of those that the dialog lists. */
function chooseNext({ meeting, random }) {
  const items = itemsToCome(meeting);
  // At the end of a session, what is next is its end, and choosing any item prolongs it.
  const others = endsSession(meeting) ? items : items.slice(1);
  return others.length > 0 && random.chance(REORDERS) ? random.pick(others).id : undefined;
}

/** Where and for how long a chair who ends an unfinished item puts the rest of it off, if they do, as the dialog offers it. */
function chooseContinuation({ meeting, random }) {
  const now = Date.now();
  const places = continuationPlaces(meeting);
  if (places.length === 0 || !looksUnfinished(meeting, now) || !random.chance(CONTINUES)) return undefined;
  const { afterId } = random.chance(0.6) ? suggestedPlace(meeting, places) : random.pick(places);
  // "Emptying it leaves the continuation without an estimate."
  const estimates = [suggestedEstimate(meeting, now), random.pick([5, 10, 20, 45]), undefined];
  return { afterId, duration: random.weighted(estimates, (minutes) => [6, 3, 1][estimates.indexOf(minutes)]) };
}

export const nextAgendaItem = {
  name: 'move on to the next agenda item',
  role: 'chair',
  timesPerMeeting: 60,
  fuel: 5,
  // The chairs' pace decides when, and so does a pair race.
  paced: true,
  choose(context) {
    const { meeting, random, content } = context;
    // A paused meeting with nothing left to resume with can still be concluded.
    if (!running(meeting) && !paused(meeting) && !nextItem(meeting)) return null;
    if (!running(meeting)) return { currentAgendaItemId: null };
    const conclusion = random.chance(0.4) ? { conclusion: content.conclusion(random) } : {};
    const nextItemId = chooseNext(context);
    // The sessions are offered "as they will be once it has moved".
    const continuation = chooseContinuation({ ...context, meeting: withNext(meeting, nextItemId) });
    return {
      currentAgendaItemId: meeting.current.agendaItemId,
      ...conclusion,
      ...(nextItemId && { nextItemId }),
      ...(continuation && { continuation }),
    };
  },
  api: ({ link }, params) => void link.send('meeting:nextAgendaItem', params),
  // The box starts with any conclusion that the item has already.
  sends({ conclusion, ...params }, { meeting }) {
    const current = meeting.agenda.find(({ id }) => id === params.currentAgendaItemId);
    return [['meeting:nextAgendaItem', { ...params, conclusion: conclusion ?? current?.conclusion }]];
  },
};
