// What each action should do to a meeting, taken from `docs/PRD.md`.
//
// Each rule is given the meeting as it was, and changes it as the action
// should. The result must equal the meeting as the server then has it, in every
// field, so whatever a rule doesn't mention must not have changed either.
//
// Nothing here comes from `@tcq/shared` or the server: a mistake there would
// otherwise be made here too, and go unnoticed.

/** The types of queue entry, highest priority first, with their names in text. */
export const ENTRY_TYPES = {
  question: 'Clarifying Question',
  reply: 'Reply',
  topic: 'New Topic',
};
/** What each is called where there are several, as in the header of a run of them. */
export const PLURALS = {
  question: 'Clarifying Questions',
  reply: 'Replies',
  topic: 'New Topics',
};

/** What a point of order is among, where it's listed with the types of queue entry, as for a saved topic. */
export const POINT_OF_ORDER = 'point-of-order';
/** Everything that somebody can add: entries, by their types, and a point of order. */
export const ADDABLE = { ...ENTRY_TYPES, [POINT_OF_ORDER]: 'Point of Order' };

const PRIORITY = Object.keys(ENTRY_TYPES);
const priority = (type) => PRIORITY.indexOf(type);

/** The topic that an entry has until its author gives it another. */
export const DEFAULT_TOPICS = {
  question: 'Clarifying Question',
  reply: 'Reply',
  topic: 'New Topic',
};

/** The reason for a point of order until whoever raised it gives another. */
const DEFAULT_REASON = 'Point of Order';
/** What an editor for something new starts with. */
export const DEFAULT_TEXT = { ...DEFAULT_TOPICS, [POINT_OF_ORDER]: DEFAULT_REASON };

/** The limits in the PRD that people can reach here. */
export const LIMITS = {
  entries: 400,
  entriesEach: 30,
  agenda: 600,
  itemName: 2_500,
  chairs: 60,
  presenters: 15,
  pointsOfOrder: 50,
  remainingQueue: 100,
  log: 15_000,
};

/** Stands in an expected value for something that only has to pass a test. */
export class Matching {
  constructor(description, test) {
    this.description = description;
    this.test = test;
  }

  toJSON() {
    return `<${this.description}>`;
  }
}

/** A copy of `value`, to be changed. What it should match stays as it is. */
function copy(value) {
  if (Array.isArray(value)) return value.map(copy);
  if (value === null || typeof value !== 'object' || value instanceof Matching) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, copy(field)]));
}

const inAnyOrder = (list) =>
  new Matching(
    `in any order: ${list.join(', ')}`,
    (actual) => Array.isArray(actual) && [...actual].sort().join('\n') === [...list].sort().join('\n'),
  );

/**
 * Text that should read as `text` does. Saving can write it differently, as
 * markdown that looks the same: `(_ pattern)` is kept as `(\\_ pattern)`, for
 * example, as an underscore can start italics. That goes for a prologue or an
 * epilogue, and for what an import brings.
 */
export const reading = (text) =>
  text && new Matching(text, (actual) => actual === text || actual?.replace(/\\([!-/:-@[-`{-~])/g, '$1') === text);

/** Where a line has the character that would make it a heading, an item of a list, or a quote. */
const BLOCK_MARKER = /^(?=#{1,6} |[-+*] |>)|(?<=^\d{1,9})(?=[.)] )/;

/** What is typed in a field of 1 line, where line breaks "become spaces". */
export const onOneLine = (typed) => typed.replace(/[\r\n]+/g, ' ');

/** Whether what was `typed` is what there `is` already, which may itself be known only by how it should read. */
const isUnchanged = (typed, is) =>
  is instanceof Matching
    ? typed instanceof Matching && typed.description === is.description
    : differences(typed, is).length === 0;

/**
 * Text in a field of 1 line, which is kept as it was typed, with 2 exceptions.
 * Tags have to be escaped to show. So does whatever marks the line as something
 * that such a field can't hold, "so the field's editor shows a backslash before it".
 */
const asTyped = (text) => (text?.includes('<') ? reading(text) : text?.replace(BLOCK_MARKER, '\\'));

/** `name` with `prefix` before it, whether or not it's known to the character. */
const prefixed = (prefix, name) =>
  name instanceof Matching
    ? new Matching(
        `${prefix}${name.description}`,
        (text) => text?.startsWith(prefix) && name.test(text.slice(prefix.length)),
      )
    : `${prefix}${name}`;

/** How `expected` and `actual` differ, as a list of the paths that do, with both values. */
export function differences(expected, actual, path = '') {
  if (Object.is(expected, actual)) return [];
  if (expected instanceof Matching) return expected.test(actual) ? [] : [{ path, expected, actual }];
  const comparable = (value) => typeof value === 'object' && value !== null;
  if (!comparable(expected) || !comparable(actual) || Array.isArray(expected) !== Array.isArray(actual)) {
    return [{ path, expected, actual }];
  }
  // A field that is absent is the same as one that is `undefined`, which doesn't survive being sent.
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...keys].flatMap((key) => differences(expected[key], actual[key], path ? `${path}.${key}` : key));
}

// --- What a rule can say came of an action ---

/** It should be refused, with a reason that matches `reason`, and change nothing. */
const refused = (reason) => ({ refused: reason });
/** It should succeed. */
const DONE = {};
/** It should succeed without changing anything, as what it asks for is already so. */
const NOTHING = { unchanged: true };
/** It should be turned down without a reason, and whoever sent it brought up to date. */
const DECLINED = { declined: true };

// --- Parts of a meeting ---

export const keyOf = ({ provider, accountId }) => `${provider}:${accountId}`;
const items = (meeting) => meeting.agenda.filter(({ kind }) => kind === 'item');
export const started = (meeting) => meeting.current.startedAt !== undefined;
export const running = (meeting) => meeting.current.agendaItemId !== undefined;
/** Whether a session has ended, or a concluded meeting has been given another item, and a chair has yet to resume it. */
export const paused = (meeting) => meeting.current.paused !== undefined;
export const concluded = (meeting) => started(meeting) && !running(meeting) && !paused(meeting);
export const isChair = (meeting, key) => meeting.chairIds.includes(key);
/**
 * Whether `key` may move the entry `id` anywhere in the queue: others than
 * chairs may move only their own, down, or up past their own.
 */
export function mayMove(meeting, key, id) {
  const { orderedIds, entries } = meeting.queue;
  const place = orderedIds.indexOf(id);
  if (place === -1) return false;
  if (isChair(meeting, key)) return orderedIds.length > 1;
  const isOwn = (other) => entries[other]?.userId === key;
  return isOwn(id) && (place < orderedIds.length - 1 || isOwn(orderedIds[place - 1]));
}

/**
 * Every place where `key` may move the entry `id` to, in order, as it's offered
 * in a list: "At the top of [type]" for each group, and "After [position], “[topic]”"
 * for each other entry. Each is the `type` that the entry would have there, and
 * the ID of what it would be `after`, in its group, or undefined at the top.
 */
export function placesFor(meeting, key, id) {
  const { orderedIds, entries } = meeting.queue;
  const by = { key, chair: isChair(meeting, key) };
  const places = orderedIds.flatMap((other, i) => {
    const { type } = entries[other];
    const top = entries[orderedIds[i - 1]]?.type === type ? [] : [{ type }];
    return other === id ? top : [...top, { type, after: other }];
  });
  return places.filter((place) => {
    const move = { id, ...landing(meeting, id, place) };
    return !RULES['queue:reorder']({ meeting: copy(meeting) }, move, by).refused;
  });
}

/** Where the entry `id` ends up if it's moved to `place`, one of those that `placesFor` gives: after which other, and as what. */
export function landing({ queue: { orderedIds, entries } }, id, { type, after }) {
  if (after !== undefined) return { afterId: after, type: entries[after].type };
  const first = orderedIds.findIndex((other) => entries[other].type === type);
  // It may come from ahead of the group itself, or be the 1st in it.
  const ahead = orderedIds.slice(0, first).filter((other) => other !== id);
  return { afterId: ahead.at(-1) ?? null, type };
}

/** The item being discussed, if there is one. */
export const currentItem = ({ agenda, current }) => agenda.find(({ id }) => id === current.agendaItemId);

/**
 * How many of the agenda's entries are behind the meeting: those before the
 * current item, or, while it's paused, above the line that "shows everyone where
 * it stopped". That's none before it starts, and all once it has concluded.
 */
export function passed(meeting) {
  const { agenda, current } = meeting;
  const placeOf = (entryId) => agenda.findIndex(({ id }) => id === entryId);
  if (running(meeting)) return placeOf(current.agendaItemId);
  if (paused(meeting)) return placeOf(current.paused.afterId) + 1;
  return concluded(meeting) ? agenda.length : 0;
}

/** "Every item still to come", in order: those that the meeting has neither gone past nor come to. */
export const itemsToCome = (meeting) =>
  meeting.agenda
    .slice(passed(meeting))
    .filter(({ kind, id }) => kind === 'item' && id !== meeting.current.agendaItemId);

/** The item that comes next, if any: "whichever item […] comes first after the place where it stopped" during a pause. */
export const nextItem = (meeting) => itemsToCome(meeting)[0];

/**
 * The entry that the item `id` would go after to come next, or null for the
 * start, as **Move to…** offers it: the current item, or, during a pause,
 * whatever is "just before the item that the meeting would resume with".
 * Undefined if it can't come next, or does already.
 */
export function placeOfNext(meeting, id) {
  if (!itemsToCome(meeting).some((item) => item.id === id)) return undefined;
  const before = (at) => meeting.agenda[at - 1]?.id ?? null;
  const place = (one) => meeting.agenda.findIndex((entry) => entry.id === one);
  let next;
  if (running(meeting)) next = meeting.current.agendaItemId;
  else if (paused(meeting)) next = before(place(nextItem(meeting).id));
  return next === before(place(id)) ? undefined : next;
}

/**
 * The meeting as it is once a chair has chosen the item `id`, if any, to come
 * next: it moves "to directly after the one ending, wherever it was", and "The
 * rest of the agenda keeps its order".
 */
export function withNext(meeting, id) {
  if (id === undefined) return meeting;
  const agenda = meeting.agenda.filter((entry) => entry.id !== id);
  const at = agenda.findIndex((entry) => entry.id === meeting.current.agendaItemId);
  agenda.splice(at + 1, 0, ...meeting.agenda.filter((entry) => entry.id === id));
  return { ...meeting, agenda };
}

/** The session that an entry of the agenda is in, or that it heads, if any. */
export const sessionOf = ({ agenda }, entryId) =>
  agenda.slice(0, agenda.findIndex(({ id }) => id === entryId) + 1).findLast(({ kind }) => kind === 'session');

/**
 * Whether moving on from the current item pauses the meeting, as it does "for
 * the last item of a session, when the item that comes next is in a later one".
 * "Items above the first session aren't in one".
 */
export function endsSession(meeting) {
  const [session, next] = [sessionOf(meeting, meeting.current.agendaItemId), nextItem(meeting)];
  return session !== undefined && next !== undefined && sessionOf(meeting, next.id) !== session;
}

/**
 * Whether the meeting is done with a session whose run is the `length` entries
 * from the `index`th on, itself included: "A session is over once the meeting
 * has moved past its run, or has concluded."
 */
export const isSessionOver = (meeting, index, length) => index + length <= passed(meeting);

/**
 * The entry `id` is about to leave its place on the agenda. "Moving or deleting
 * the item that the meeting stopped after doesn't move that place", which is
 * then after whatever was above it.
 */
function leavePlace({ agenda, current }, id) {
  if (current.paused?.afterId !== id) return;
  current.paused.afterId = agenda[agenda.findIndex((entry) => entry.id === id) - 1]?.id ?? null;
}

/** Where in the queue an entry of `type` goes: behind all of its own priority or higher. */
function placeOf(meeting, type) {
  const { orderedIds, entries } = meeting.queue;
  const behind = orderedIds.findIndex((id) => priority(entries[id].type) > priority(type));
  return behind === -1 ? orderedIds.length : behind;
}

/** Why no agenda item is current, if none is. */
function notRunning(meeting) {
  if (!started(meeting)) return /hasn’t started/;
  if (paused(meeting)) return /is paused/;
  return running(meeting) ? null : /has concluded/;
}

/** Why somebody can't join the queue, or ask for a poll, if they can't. */
const queueBlock = (meeting, by) =>
  notRunning(meeting) ?? (meeting.queue.closed && !by.chair ? /queue is closed/i : null);

/** Why the queue has no room for `adding` more entries, by `by` if it's for themselves. */
function queueFull(meeting, adding, by) {
  if (meeting.queue.orderedIds.length + adding > LIMITS.entries) return /queue.*(full|at most|limit)|at most \d+/i;
  if (by && !by.chair) {
    const theirs = Object.values(meeting.queue.entries).filter(({ userId }) => userId === by.key).length;
    if (theirs + adding > LIMITS.entriesEach) return /at most|limit|already have/i;
  }
  return null;
}

/** What a page calls somebody. */
export function nameOf(meeting, key) {
  const { name, handle, accountId } = meeting.users[key];
  return name?.trim() || handle || accountId;
}

/** A person as text refers to them, so that Restore queue can find them again. */
export function reference(meeting, key) {
  const { provider, handle } = meeting.users[key];
  return (provider === 'github' || provider === 'placeholder') && handle ? handle : key;
}

/** An entry as a line of text, as Copy queue and the log give it. */
export const entryAsText = (meeting, { type, topic, eom, userId }) =>
  `${ENTRY_TYPES[type]}: ${topic}${eom ? ' (EOM)' : ''} (${reference(meeting, userId)})`;

/** What a line that `entryAsText` wrote says, as Restore queue sends it back, or undefined for a line that isn't an entry. */
export function entryFromText(line) {
  const [, label, topic, asUsername] = /^([^:]+): (.*) \(([^()]+)\)$/.exec(line) ?? [];
  const type = Object.keys(ENTRY_TYPES).find((one) => ENTRY_TYPES[one] === label);
  return type && { type, topic, asUsername };
}

const queueAsText = (meeting) => meeting.queue.orderedIds.map((id) => entryAsText(meeting, meeting.queue.entries[id]));

/** What the log says was left in the queue when an item ended. */
function remainingQueue(meeting) {
  const lines = queueAsText(meeting);
  if (lines.length === 0) return undefined;
  if (lines.length <= LIMITS.remainingQueue) return lines.join('\n');
  const [shown, more] = [lines.slice(0, LIMITS.remainingQueue), lines.length - LIMITS.remainingQueue];
  return new Matching(
    `${shown.length} entries, and that there are ${more} more`,
    (text) => text.startsWith(shown.join('\n')) && text.split('\n').length === shown.length + 1 && text.includes(more),
  );
}

// --- Whose turn it is ---

/** An entry's content as it goes with a turn: its topic, and its +1s if it is EOM. */
const spoken = ({ userId, topic, eom, supporters }, now) => ({ userId, topic, eom, supporters, startTime: now });

/** Give an entry, or a turn that one became, another topic. Its +1s agreed with the old one. */
function reword(one, { topic, eom }) {
  if (!isUnchanged(topic, one.topic) || !eom) delete one.supporters;
  Object.assign(one, { topic, eom });
}

/**
 * Edit an entry that has been called, whose turn it now is. Its topic "takes its
 * place everywhere, as if it had been saved before the entry was called", which
 * includes the entry that Undo would put back.
 */
function editTurn(room, written) {
  const { current } = room.meeting;
  const { speaker, topic, topicSpeakers } = current;
  room.undo = copy(room.undo);
  const returning = room.undo?.entry?.id === speaker.id ? room.undo.entry : undefined;
  stopWaiting(speaker);
  if (returning) stopWaiting(returning);
  for (const one of [speaker, topic?.speakerId === speaker.id ? topic : undefined, topicSpeakers.at(-1), returning])
    if (one) reword(one, written);
}

/** Nobody waits any longer for `one` to be written, whether an entry or a point of order. */
function stopWaiting(one) {
  delete one.pending;
  delete one.disconnected;
}

/**
 * What `key` has yet to write: entries that are in the queue, one that has been
 * called, or one whose turn is over, which Undo would give back, and their
 * point of order.
 */
const unwrittenBy = ({ meeting, undo }, key) =>
  [
    ...Object.values(meeting.queue.entries),
    meeting.current.speaker,
    undo?.speaker,
    undo?.entry,
    ...(meeting.pointsOfOrder ?? []),
  ].filter((one) => one?.pending && one.userId === key);

/**
 * The meeting, and what Undo would put back, once `key` has lost their last
 * connection to it, or has one again. Whatever they have yet to write keeps its
 * place, and "for as long as they have no connection to the meeting, from this
 * window or any other, the typing indicator […] is followed by the word
 * “Disconnected”".
 */
export function connected({ meeting, undo }, key, isConnected) {
  const after = { meeting: copy(meeting), undo: copy(undo) };
  for (const one of unwrittenBy(after, key)) {
    if (isConnected) delete one.disconnected;
    else one.disconnected = true;
  }
  return after;
}

/**
 * What `key` has yet to write, as anybody can see: entries in the queue, the
 * turn of whoever is speaking, or a point of order. Each has its `type`.
 */
export const unwrittenIn = (meeting, key) =>
  unwrittenBy({ meeting }, key).map((one) => ({ type: POINT_OF_ORDER, ...one }));

/** Whether somebody has yet to write something that isn't said to be waiting for them to connect again. */
export const isAwaited = (meeting, key) => unwrittenBy({ meeting }, key).some(({ disconnected }) => !disconnected);

/** The turn of whoever is speaking now is over. */
function endTurn(room) {
  const turn = room.meeting.current.topicSpeakers.at(-1);
  if (turn && turn.duration === undefined) turn.duration = Date.parse(room.now) - Date.parse(turn.startTime);
}

/** Put the topic under discussion in the log, with all the turns it drew, and clear it. */
function logTopic(room, by) {
  endTurn(room);
  const speakers = room.meeting.current.topicSpeakers;
  room.meeting.current.topicSpeakers = [];
  if (speakers.length === 0) return;
  const [{ startTime, topic }] = speakers;
  room.log({
    type: 'topic-discussed',
    timestamp: startTime,
    chairId: by.key,
    topicName: topic,
    speakers,
    duration: Date.parse(room.now) - Date.parse(startTime),
  });
}

/** Replace the queue with one of the `saved` entries, if there are any, which is open. */
function startQueue(room, saved = []) {
  // Whatever was new in the old queue has gone with it, so the next new entry is the 1st of these.
  room.given.queue.clear();
  const queued = saved.map((entry) => ({ id: room.newId('queue'), ...entry }));
  room.meeting.queue = {
    entries: Object.fromEntries(queued.map((entry) => [entry.id, entry])),
    orderedIds: queued.map(({ id }) => id),
    closed: false,
  };
}

function startItem(room, item, by) {
  const { meeting, now } = room;
  const [first] = item.presenterIds;
  const topic = prefixed('Introducing: ', item.name);
  const introduction = first && { userId: first, topic, type: 'topic', startTime: now };
  meeting.current = {
    agendaItemId: item.id,
    agendaItemStartTime: now,
    startedAt: meeting.current.startedAt ?? now,
    speaker: introduction && { ...introduction, source: 'agenda', id: room.anyId() },
    topicSpeakers: introduction ? [{ ...introduction }] : [],
  };
  // "When the item becomes current, however that comes about, its saved queue becomes the queue: the same entries in
  // the same order, each by its own author, with their +1s". "The saved copy is then gone".
  startQueue(room, item.savedQueue);
  delete item.savedQueue;
  room.undo = null;
  room.log({
    type: 'agenda-item-started',
    timestamp: now,
    chairId: by.key,
    itemId: item.id,
    itemName: item.name,
    itemPresenterIds: item.presenterIds,
  });
}

/** What is left of the queue, as it's saved with an item. "An entry whose topic is still being written is saved with the topic it has so far." */
const savedQueueOf = ({ queue: { orderedIds, entries } }) =>
  orderedIds.length === 0
    ? undefined
    : orderedIds.map((id) => {
        const { type, topic, userId, eom, supporters } = entries[id];
        return { type, topic, userId, eom, supporters };
      });

/** What the name of an item's continuation starts with. */
const CONTINUATION = 'Continuation: ';

/**
 * What the continuation of an item called `name` is called: "“Continuation: ”
 * followed by the item's name, unless the name starts that way already".
 */
export const continued = (name) =>
  (name instanceof Matching ? name.description : name).startsWith(CONTINUATION) ? name : prefixed(CONTINUATION, name);

/**
 * Whether **Add continuation…** is offered by `now`: "when at most 1 minute of its
 * estimate is left or it has run over, or when anyone is still in the queue".
 */
export function looksUnfinished(meeting, now) {
  const { durationMs } = currentItem(meeting);
  return meeting.queue.orderedIds.length > 0 || (durationMs !== undefined && timeLeft(meeting, now) <= 60_000);
}

const timeLeft = (meeting, now) =>
  (currentItem(meeting).durationMs ?? 0) - (now - Date.parse(meeting.current.agendaItemStartTime));

/** The estimate, in minutes, that is suggested for a continuation: "the time that the item has left, or 15 minutes if that is longer". */
export const suggestedEstimate = (meeting, now) => Math.max(15, Math.round(timeLeft(meeting, now) / 60_000));

/**
 * The places on the agenda that a chair is offered for a continuation of the
 * current item: the end of each session "from the item's own one on", or, "on an
 * agenda without sessions", the end of the agenda. Each is the `session`, if
 * any, and the entry that the continuation goes after. "Places where the item
 * would start again as soon as it ends are left out". "If the chair has chosen a
 * different item to come next, the list shows the sessions as they will be once
 * it has moved", which is how `withNext` gives the meeting.
 */
export function continuationPlaces(meeting) {
  const { agenda, current } = meeting;
  const own = sessionOf(meeting, current.agendaItemId);
  const later = agenda.slice(agenda.findIndex(({ id }) => id === current.agendaItemId));
  const sessions = [...(own ? [own] : []), ...later.filter(({ kind }) => kind === 'session')];
  const endOf = (session) => agenda.findLast(({ id }) => sessionOf(meeting, id) === session).id;
  const places = sessions.map((session) => ({ session, afterId: endOf(session) }));
  if (!agenda.some(({ kind }) => kind === 'session')) places.push({ session: undefined, afterId: agenda.at(-1).id });
  return places.filter(({ afterId }) => {
    const after = withContinuation(meeting, afterId);
    return nextItem(after).id !== CONTINUING || endsSession(after);
  });
}

/** Stands for the continuation of an item until it has an ID. */
const CONTINUING = 'its continuation';

/** The meeting as it would be with a continuation of the current item just after the entry `afterId`, for what would then come next. */
export function withContinuation(meeting, afterId) {
  const agenda = [...meeting.agenda];
  const { name, presenterIds } = currentItem(meeting);
  agenda.splice(placeAfter(meeting, afterId), 0, {
    kind: 'item',
    id: CONTINUING,
    name: continued(name),
    presenterIds,
  });
  return { ...meeting, agenda };
}

/** The one of those `places` that is suggested: "the next session […], or the item's own if there is no later one". */
export const suggestedPlace = (meeting, places) =>
  places.find(({ session }) => session !== sessionOf(meeting, meeting.current.agendaItemId)) ?? places[0];

/** Whether 2 entries say the same, of which `written` may only be known by what it should read as. */
const isSameEntry = (written, saved) =>
  ['type', 'userId', 'topic', 'eom'].every((field) => differences(written[field], saved[field]).length === 0);

/**
 * "A chair continues a concluded meeting by adding or importing an item after
 * all the others. That doesn't start the item. Instead, the meeting is paused,
 * for everyone, as if it had paused rather than concluded when its last item
 * ended". This is for once `item` has its place on the agenda.
 */
function pauseIfConcluded({ meeting, wholeLog }, item) {
  if (!concluded(meeting) || items(meeting).at(-1) !== item) return;
  const { timestamp } = wholeLog.findLast(({ type }) => type === 'agenda-item-finished');
  meeting.current.paused = { afterId: items(meeting).at(-2)?.id ?? null, since: timestamp };
}

// --- Changes to the agenda that have more than 1 way in ---

const minutes = (count) => (count > 0 ? Math.round(count * 60_000) : undefined);

/** Where a new entry goes, given what it should go after, or -1 if that is gone. */
function placeAfter(meeting, afterId) {
  if (afterId === undefined) return meeting.agenda.length;
  if (afterId === null) return 0;
  const after = meeting.agenda.findIndex(({ id }) => id === afterId);
  return after === -1 ? -1 : after + 1;
}

function addToAgenda(room, entry, afterId) {
  const place = placeAfter(room.meeting, afterId);
  if (place === -1) return refused(/just deleted the entry above it/i);
  room.meeting.agenda.splice(place, 0, entry);
  return DONE;
}

const CHAIRS_ONLY = refused(/only chairs/i);
/** What somebody wrote to save is turned down with, if what it was for has gone. */
const ITEM_GONE = /just deleted the item/i;
const ENTRY_GONE = /no longer in the queue/i;
const POINT_GONE = /no longer up/i;
/** The same for what is being deleted. */
const DELETED = /another chair already has/i;
/** The same for what is being moved, or the place that it was to go to. */
const AGENDA_CHANGED = /agenda just changed/i;
const QUEUE_CHANGED = /queue just changed/i;

/** A rule that applies only to chairs: everybody else is refused. */
const forChairs = (rule) => (room, payload, by) => (by.chair ? rule(room, payload, by) : CHAIRS_ONLY);
/** The same for what admins may do as well. */
const forChairsAndAdmins = (rule) => (room, payload, by) =>
  by.chair || by.admin ? rule(room, payload, by) : refused(/only chairs or admins/i);

const move = (list, from, to) => list.splice(to, 0, ...list.splice(from, 1));

/** The rule for setting the prologue or epilogue, where empty text removes it. */
const setSection = (section) =>
  forChairs(({ meeting }, payload) => {
    const text = payload[section]?.trim();
    if (text) meeting[section] = reading(text);
    else delete meeting[section];
    return DONE;
  });

function makePoll(room, { topic, options, multiSelect }, by, requesterId) {
  room.meeting.poll = {
    options: options.map(({ emoji, label }) => ({ id: room.anyId(), emoji, label })),
    reactions: [],
    startTime: room.now,
    startChairId: by.key,
    topic: asTyped(topic) || undefined,
    multiSelect: multiSelect ?? true,
    requesterId,
  };
}

/** End the poll that is running, if there is one, with its results in the log. */
function endPoll(room, by) {
  const { poll } = room.meeting;
  if (!poll) return;
  const count = ({ id }) => poll.reactions.filter(({ optionId }) => optionId === id).length;
  room.log({
    type: 'poll-ran',
    timestamp: poll.startTime,
    startChairId: poll.startChairId,
    endChairId: by.key,
    requesterId: poll.requesterId,
    topic: poll.topic,
    duration: Date.parse(room.now) - Date.parse(poll.startTime),
    totalVoters: new Set(poll.reactions.map(({ userId }) => userId)).size,
    multiSelect: poll.multiSelect,
    results: poll.options
      .map((option) => ({ emoji: option.emoji, label: option.label, count: count(option) }))
      .sort((a, b) => b.count - a.count),
  });
  delete room.meeting.poll;
}

/**
 * The conclusion of the item that the entry `finishedId` of `log` ended, if it
 * has one: its `text` as it stands, the `latestId` of the entry that has it, and
 * the entry that says how the item `started`. The `itemId` says which item on
 * the agenda shows it, unless that has finished again since, as "the agenda
 * shows the latest".
 */
export function conclusionOf(log, finishedId) {
  let found;
  let started;
  for (const { id, type, ...entry } of log) {
    if (type === 'agenda-item-started') started = entry;
    if (type === 'conclusion-edited' && entry.finishedId === finishedId) {
      found = { ...found, text: entry.conclusion, latestId: id };
    }
    if (type !== 'agenda-item-finished') continue;
    if (id === finishedId) found = { text: entry.conclusion, latestId: id, started, itemId: started?.itemId };
    else if (found && found.itemId === started?.itemId) found.itemId = undefined;
    started = undefined;
  }
  return found;
}

/** The time that each item was current, for those that have ended in `log`: the `id` of the entry that says so, and the one that says how it `started`. */
export function finishedIn(log) {
  let started;
  return log.flatMap((entry) => {
    if (entry.type === 'agenda-item-started') started = entry;
    return entry.type === 'agenda-item-finished' ? [{ id: entry.id, started }] : [];
  });
}

/**
 * Whether `key` may correct a conclusion, given how its item `started`: "by any
 * chair or by the item's presenters", who are "all those the agenda lists for it
 * now", or, "If the item has since been deleted from the agenda, […] those it had
 * when it started."
 */
export function mayCorrect(meeting, key, started) {
  const item = items(meeting).find(({ id }) => id === started?.itemId);
  return isChair(meeting, key) || (item?.presenterIds ?? started?.itemPresenterIds ?? []).includes(key);
}

/** The point of order called `id`, if it's still up. */
const pointCalled = ({ pointsOfOrder = [] }, id) => pointsOfOrder.find((point) => point.id === id);

/**
 * Whether `key` may see `point`: "Once the meeting has concluded, […] only the
 * chairs and whoever raised a point of order see it". Until then, everyone does.
 */
export const maySeePoint = (meeting, { userId }, key) => !concluded(meeting) || userId === key || isChair(meeting, key);

/** Take down the point of order called `id`. */
function takeDown(meeting, id) {
  meeting.pointsOfOrder = meeting.pointsOfOrder.filter((point) => point.id !== id);
  if (meeting.pointsOfOrder.length === 0) delete meeting.pointsOfOrder;
}

/** Give `one`, an entry or a point of order, the +1 of `key`, or take it back. Says whether that changed anything. */
function setSupport(one, key, supported) {
  const { supporters = [] } = one;
  if (supported === supporters.includes(key)) return false;
  one.supporters = supported ? [...supporters, key] : supporters.filter((other) => other !== key);
  if (one.supporters.length === 0) delete one.supporters;
  return true;
}

/** What each message that a client can send should do. `room` is a `Room`, and `by` who sent it. */
export const RULES = {
  // --- The meeting ---

  'meeting:setTitle': forChairs(({ meeting }, { title }) => {
    meeting.title = title.trim() || meeting.id;
    return DONE;
  }),

  'meeting:addChair': forChairsAndAdmins((room, { user }, by) => {
    const key = room.person(user, by);
    if (key === null) return refused(/couldn’t find that user/i);
    if (isChair(room.meeting, key)) return NOTHING;
    if (room.meeting.chairIds.length >= LIMITS.chairs) return refused(/at most/i);
    room.meeting.chairIds.push(key);
    return DONE;
  }),

  'meeting:removeChair': forChairsAndAdmins(({ meeting }, account, by) => {
    const key = keyOf(account);
    if (key === by.key && !by.admin) return refused(/can’t remove yourself/i);
    if (!isChair(meeting, key)) return NOTHING;
    meeting.chairIds = meeting.chairIds.filter((id) => id !== key);
    return DONE;
  }),

  // --- The agenda ---

  'agenda:add': forChairs((room, { name, presenters, duration, afterId }, by) => {
    if (room.meeting.agenda.length >= LIMITS.agenda) return refused(/at most/i);
    const presenterIds = presenters.map((presenter) => room.person(presenter, by));
    const item = { kind: 'item', id: room.newId('agenda', name.trim()), name: asTyped(name.trim()), presenterIds };
    item.durationMs = minutes(duration);
    const outcome = addToAgenda(room, item, afterId);
    if (outcome === DONE) pauseIfConcluded(room, item);
    return outcome;
  }),

  'agenda:edit': forChairs((room, { id, name, presenters, duration }, by) => {
    const item = items(room.meeting).find((entry) => entry.id === id);
    if (!item) return refused(ITEM_GONE);
    if (name !== undefined) item.name = asTyped(name.trim());
    if (presenters !== undefined) item.presenterIds = presenters.map((presenter) => room.person(presenter, by));
    if (duration !== undefined) item.durationMs = minutes(duration ?? 0);
    return DONE;
  }),

  'agenda:delete': forChairs(({ meeting }, { id }) => {
    if (id === meeting.current.agendaItemId) return refused(/can’t delete the current/i);
    if (!items(meeting).some((item) => item.id === id)) return refused(DELETED);
    leavePlace(meeting, id);
    meeting.agenda = meeting.agenda.filter((entry) => entry.id !== id);
    return DONE;
  }),

  'agenda:reorder': forChairs(({ meeting }, { id, afterId, currentAgendaItemId }) => {
    // A place chosen for being the next names the item that was current then: "If another chair moves it on just as
    // **Move** is pressed, the item stays where it was, and an error says that the meeting has moved on."
    if (currentAgendaItemId !== undefined && currentAgendaItemId !== (meeting.current.agendaItemId ?? null)) {
      return refused(/meeting just moved on/i);
    }
    const from = meeting.agenda.findIndex((entry) => entry.id === id);
    const rest = meeting.agenda.filter((entry) => entry.id !== id);
    const after = afterId === null ? -1 : rest.findIndex((entry) => entry.id === afterId);
    if (from === -1 || (afterId !== null && after === -1)) return refused(AGENDA_CHANGED);
    const to = after + 1;
    // "An item that the meeting has gone past stays behind that place wherever in the sessions before it a chair moves
    // it, even to the bottom of the session that has just ended."
    const isLastPassed = paused(meeting) && from < passed(meeting) && to === passed(meeting) - 1;
    if (isLastPassed) meeting.current.paused.afterId = id;
    else if (from !== to) leavePlace(meeting, id);
    move(meeting.agenda, from, to);
    return DONE;
  }),

  'agenda:setSavedQueue': forChairs((room, { id, entries }, by) => {
    const { meeting } = room;
    if (id === meeting.current.agendaItemId) return refused(/the item just started/i);
    const item = items(meeting).find((entry) => entry.id === id);
    if (!item) return refused(ITEM_GONE);
    // "Entries that stay the same keep their +1s, and any whose type, topic, or author changes loses them."
    const before = [...(item.savedQueue ?? [])];
    const saved = entries.map(({ type, topic, asUsername }) => {
      // "An entry without an author is the chair's own."
      const userId = asUsername === undefined ? by.key : room.personReferred(asUsername);
      const entry = { type, userId, ...room.readLine(topic) };
      const same = before.findIndex((other) => isSameEntry(entry, other));
      return same === -1 ? entry : before.splice(same, 1)[0];
    });
    // "They are saved in the order that the queue would put them in".
    item.savedQueue = saved.sort((one, other) => priority(one.type) - priority(other.type));
    if (saved.length === 0) delete item.savedQueue;
    return DONE;
  }),

  'agenda:setPrologue': setSection('prologue'),
  'agenda:setEpilogue': setSection('epilogue'),

  'session:add': forChairs((room, { name, capacity, afterId }) => {
    if (room.meeting.agenda.length >= LIMITS.agenda) return refused(/at most/i);
    return addToAgenda(
      room,
      { kind: 'session', id: room.newId('agenda', name.trim()), name: asTyped(name.trim()), capacity },
      afterId,
    );
  }),

  'session:edit': forChairs(({ meeting }, { id, name, capacity }) => {
    const session = meeting.agenda.find((entry) => entry.kind === 'session' && entry.id === id);
    if (!session) return refused(/just deleted the session/i);
    if (name !== undefined) session.name = asTyped(name.trim());
    if (capacity !== undefined) session.capacity = capacity;
    return DONE;
  }),

  'session:delete': forChairs(({ meeting }, { id }) => {
    if (!meeting.agenda.some((entry) => entry.kind === 'session' && entry.id === id)) return refused(DELETED);
    leavePlace(meeting, id);
    meeting.agenda = meeting.agenda.filter((entry) => entry.id !== id);
    return DONE;
  }),

  'meeting:nextAgendaItem': forChairs((room, { currentAgendaItemId, conclusion, continuation, nextItemId }, by) => {
    const { meeting, now } = room;
    // What can't be read is turned down before it matters what it's for.
    const decided = conclusion === undefined ? undefined : room.read(conclusion);
    if (decided?.isRefused) return refused(/not supported/i);
    if (currentAgendaItemId !== (meeting.current.agendaItemId ?? null)) return refused(/another chair just did/i);
    if (concluded(meeting)) return refused(/already concluded/i);
    if (!nextItem(meeting) && !running(meeting) && !paused(meeting)) return refused(/its agenda is empty/i);

    // "If the item can't come next after all, because another chair removed it just as this one confirmed, the dialog
    // says so, and the current item doesn't end."
    const isChosen = running(meeting) && nextItemId !== undefined;
    if (isChosen && !itemsToCome(meeting).some(({ id }) => id === nextItemId)) return refused(/check what comes next/i);

    // "If the continuation can't be added after all […] the dialog says why and the item doesn't end, so that its
    // queue isn't lost."
    let entry;
    if (running(meeting) && continuation) {
      const { name, presenterIds } = currentItem(meeting);
      if (meeting.agenda.length >= LIMITS.agenda) return refused(/at most/i);
      const id = room.newId('agenda', continued(name));
      entry = { kind: 'item', id, name: continued(name), presenterIds: [...presenterIds] };
      if (entry.name.length > LIMITS.itemName) return refused(/too long/i);
      // Another chair may have deleted what it was to follow, "or moved it to before the current item".
      if (meeting.agenda.findIndex(({ id }) => id === continuation.afterId) < passed(meeting)) {
        return refused(/check where it goes/i);
      }
      entry.durationMs = minutes(continuation.duration);
      entry.savedQueue = savedQueueOf(meeting);
    }

    // Both before it's clear what comes next, as either may be what does.
    if (isChosen) meeting.agenda = withNext(meeting, nextItemId).agenda;
    if (entry) addToAgenda(room, entry, continuation.afterId);
    const [next, pauses] = [nextItem(meeting), endsSession(meeting)];

    // "On confirming, any running poll closes, as with **Close poll** […] and is recorded in the log under the
    // outgoing item".
    endPoll(room, by);
    if (running(meeting)) {
      const item = items(meeting).find(({ id }) => id === meeting.current.agendaItemId);
      const since = meeting.current.agendaItemStartTime;
      logTopic(room, by);
      item.durationMs = Date.parse(now) - Date.parse(since);
      if (decided) item.conclusion = decided.topic || undefined;
      room.log({
        type: 'agenda-item-finished',
        timestamp: now,
        chairId: by.key,
        itemName: item.name,
        duration: item.durationMs,
        participantIds: inAnyOrder(room.speakersOfItem()),
        remainingQueue: remainingQueue(meeting),
        conclusion: item.conclusion,
      });
    } else if (!started(meeting)) {
      room.log({ type: 'meeting-started', timestamp: now, chairId: by.key });
    }

    delete meeting.pollRequests;
    if (next && !pauses) {
      startItem(room, next, by);
    } else {
      // "The log doesn't record the pause: it has when each item started and finished."
      const pause = pauses ? { afterId: meeting.current.agendaItemId, since: now } : undefined;
      meeting.current = { startedAt: meeting.current.startedAt, topicSpeakers: [], paused: pause };
      startQueue(room);
      room.undo = null;
    }
    return DONE;
  }),

  // "The log is a record of what happened, so it keeps every version."
  'conclusion:edit': (room, { finishedId, latestId, conclusion }, by) => {
    const { topic: text, isRefused } = room.read(conclusion);
    if (isRefused) return refused(/not supported/i);
    const current = conclusionOf(room.wholeLog, finishedId);
    if (!mayCorrect(room.meeting, by.key, current?.started)) return refused(/only chairs or the item’s presenters/i);
    if (!current) return refused(/isn’t in the log/i);
    // "Saving an empty conclusion removes it, and saving it unchanged does nothing."
    if ((text || undefined) === (current.text || undefined)) return NOTHING;
    if (latestId !== current.latestId) return refused(/somebody else just changed the conclusion/i);
    if (room.wholeLog.length >= LIMITS.log) return refused(/log is full/i);
    room.log({
      type: 'conclusion-edited',
      timestamp: room.now,
      chairId: by.key,
      finishedId,
      conclusion: text || undefined,
    });
    const item = items(room.meeting).find(({ id }) => id === current.itemId);
    if (item) item.conclusion = text || undefined;
    return DONE;
  },

  // --- The queue ---

  'queue:add': (room, { type, topic, pending, currentTopicSpeakerId }, by) => {
    const { meeting } = room;
    const block = queueBlock(meeting, by);
    if (block) return refused(block);
    if (type === 'reply') {
      if (!meeting.current.topic) return refused(/until a topic starts/i);
      if (currentTopicSpeakerId !== meeting.current.topic.speakerId) return refused(/topic just changed/i);
    }
    const full = queueFull(meeting, 1, by);
    if (full) return refused(full);
    if (!topic && !pending) return refused(/without a topic/i);

    const id = room.newId('queue');
    const written = room.readLine(topic ?? DEFAULT_TOPICS[type]);
    meeting.queue.entries[id] = { id, type, userId: by.key, ...written, pending: pending || undefined };
    meeting.queue.orderedIds.splice(placeOf(meeting, type), 0, id);
    return DONE;
  },

  'queue:edit': (room, { id, topic, type }, by) => {
    const { meeting } = room;
    const { speaker } = meeting.current;
    if (speaker?.source === 'queue' && speaker.id === id) {
      // "An entry's type can't be changed once it has been called."
      if (type !== undefined) return refused(ENTRY_GONE);
      if (speaker.userId !== by.key && !by.chair) return refused(/only edit your own/i);
      editTurn(room, room.readLine(topic));
      return DONE;
    }
    const entry = Object.hasOwn(meeting.queue.entries, id) ? meeting.queue.entries[id] : undefined;
    if (!entry) return refused(ENTRY_GONE);
    if (entry.userId !== by.key && !by.chair) return refused(/only edit your own/i);
    if (type !== undefined && !by.chair) return refused(/only chairs/i);
    if (topic !== undefined) reword(entry, room.readLine(topic));
    if (type !== undefined && type !== entry.type) {
      // It moves as little as it must: up to the end of its new group, or down to the start.
      const { orderedIds, entries } = meeting.queue;
      const rest = orderedIds.filter((other) => other !== id);
      const from = orderedIds.indexOf(id);
      const first = rest.findIndex((other) => priority(entries[other].type) >= priority(type));
      const end = rest.findIndex((other) => priority(entries[other].type) > priority(type));
      const [start, limit] = [first, end].map((index) => (index === -1 ? rest.length : index));
      move(orderedIds, from, Math.min(Math.max(from, start), limit));
      entry.type = type;
    }
    stopWaiting(entry);
    return DONE;
  },

  'queue:remove': ({ meeting }, { id }, by) => {
    const { entries, orderedIds } = meeting.queue;
    if (!Object.hasOwn(entries, id)) return refused(ENTRY_GONE);
    if (entries[id].userId !== by.key && !by.chair) return refused(/only delete your own/i);
    delete entries[id];
    orderedIds.splice(orderedIds.indexOf(id), 1);
    return DONE;
  },

  // Escape or Cancel on a new entry. "The entry is removed from the queue, unless a
  // topic they had already pressed Save on has reached the server, in which case the
  // entry keeps it." Once called, it leaves "the author the floor, with the default topic".
  'queue:abandon': (room, { id }, by) => {
    const { meeting } = room;
    room.undo = copy(room.undo);
    const { undo } = room;
    const isIt = (one) => one?.id === id && one.pending;
    const queued = Object.values(meeting.queue.entries).find(isIt);
    const unwritten = [queued, meeting.current.speaker, undo?.speaker, undo?.entry].filter(isIt);
    if (unwritten.length === 0) return NOTHING;
    if (unwritten[0].userId !== by.key) return refused(/only cancel your own/i);
    if (queued) {
      delete meeting.queue.entries[id];
      meeting.queue.orderedIds = meeting.queue.orderedIds.filter((other) => other !== id);
    }
    for (const one of unwritten) stopWaiting(one);
    return DONE;
  },

  'queue:reorder': ({ meeting }, { id, afterId, type }, by) => {
    const { entries, orderedIds } = meeting.queue;
    if (!Object.hasOwn(entries, id)) return refused(QUEUE_CHANGED);
    const rest = orderedIds.filter((other) => other !== id);
    const after = afterId === null ? -1 : rest.indexOf(afterId);
    if (afterId !== null && after === -1) return refused(QUEUE_CHANGED);
    const [from, to] = [orderedIds.indexOf(id), after + 1];

    const above = rest.slice(0, to).map((other) => priority(entries[other].type));
    const below = rest.slice(to).map((other) => priority(entries[other].type));
    const fits = above.every((p) => p <= priority(type)) && below.every((p) => p >= priority(type));
    if (!fits) return refused(QUEUE_CHANGED);
    if (!by.chair) {
      if (entries[id].userId !== by.key) return refused(/only reorder your own/i);
      const passed = rest.slice(to, from).map((other) => entries[other]);
      if (passed.some(({ userId }) => userId !== by.key)) return refused(/above your own/i);
      const raised = priority(type) < priority(entries[id].type);
      if (raised && !passed.some((other) => other.type === type)) return refused(/to the type of an entry of yours/i);
    }
    move(orderedIds, from, to);
    entries[id].type = type;
    return DONE;
  },

  'queue:support': ({ meeting }, { id, supported }, by) => {
    const entry = Object.hasOwn(meeting.queue.entries, id) ? meeting.queue.entries[id] : undefined;
    if (!entry) return refused(ENTRY_GONE);
    if (!entry.eom) return refused(/only \+1 an EOM entry/i);
    if (entry.userId === by.key) return refused(/your own/i);
    return setSupport(entry, by.key, supported) ? DONE : NOTHING;
  },

  'queue:setClosed': forChairs(({ meeting }, { closed }) => {
    meeting.queue.closed = closed;
    return DONE;
  }),

  'queue:restore': forChairs((room, { entries }, by) => {
    const { meeting } = room;
    const block = queueBlock(meeting, by);
    if (block) return refused(block);
    const full = queueFull(meeting, entries.length);
    if (full) return refused(full);
    for (const { type, topic, asUsername } of entries) {
      const userId = asUsername === undefined ? by.key : room.personReferred(asUsername);
      const id = room.newId('queue');
      meeting.queue.entries[id] = { id, type, userId, ...room.readLine(topic) };
      meeting.queue.orderedIds.splice(placeOf(meeting, type), 0, id);
    }
    return DONE;
  }),

  'queue:next': forChairs((room, { currentSpeakerEntryId }, by) => {
    const { meeting, now } = room;
    const { current, queue } = meeting;
    if (currentSpeakerEntryId !== (current.speaker?.id ?? null)) return DECLINED;
    const [id] = queue.orderedIds;
    if (!current.speaker && id === undefined) return NOTHING;

    room.undo = { speaker: current.speaker, topic: current.topic };
    endTurn(room);
    delete current.speaker;
    if (id === undefined) return DONE;

    const entry = queue.entries[id];
    room.undo.entry = copy(entry);
    queue.orderedIds.shift();
    delete queue.entries[id];
    if (entry.type === 'topic') {
      logTopic(room, by);
      current.topic = { speakerId: id, ...spoken(entry, now) };
    }
    // Whoever is called while they are still writing may finish it from there.
    const { pending, disconnected } = entry;
    current.speaker = { id, type: entry.type, source: 'queue', pending, disconnected, ...spoken(entry, now) };
    current.topicSpeakers.push({ type: entry.type, ...spoken(entry, now) });
    return DONE;
  }),

  'queue:undoNext': forChairs((room, { currentSpeakerEntryId }, by) => {
    const { meeting, now, undo } = room;
    if (currentSpeakerEntryId !== (meeting.current.speaker?.id ?? null)) return refused(/speaker has changed since/i);
    if (!undo) return refused(/nothing to undo/i);
    if (undo.entry && meeting.queue.orderedIds.length >= LIMITS.entries) return refused(/at most|full/i);

    logTopic(room, by);
    room.log({ type: 'next-speaker-undone', timestamp: now, chairId: by.key });
    if (undo.entry) {
      const entry = copy(undo.entry);
      const { orderedIds, entries } = meeting.queue;
      const front = orderedIds.findIndex((id) => priority(entries[id].type) >= priority(entry.type));
      entries[entry.id] = entry;
      orderedIds.splice(front === -1 ? orderedIds.length : front, 0, entry.id);
    }
    const { speaker, topic } = copy(undo);
    Object.assign(meeting.current, { speaker, topic });
    // Their timer reads as if it had never stopped, but the log has a new turn.
    if (speaker) meeting.current.topicSpeakers.push({ type: speaker.type, ...spoken(speaker, now) });
    room.undo = null;
    return DONE;
  }),

  // --- Points of order ---
  //
  // They are "apart from the queue: raising one, and dealing with it, leaves the queue, the
  // current speaker, their timer, and the log as they are."

  // "Anyone can raise a point of order at any time, including when they can't join the queue".
  'pointOfOrder:raise': (room, { reason }, by) => {
    const { meeting } = room;
    const written = reason === undefined ? { topic: DEFAULT_REASON } : room.read(reason);
    if (written.isRefused) return refused(/not supported/i);
    const { pointsOfOrder = [] } = meeting;
    // "Each person, chairs included, can have 1 up at a time."
    if (pointsOfOrder.some(({ userId }) => userId === by.key)) return refused(/already have a Point of Order/);
    if (pointsOfOrder.length >= LIMITS.pointsOfOrder) return refused(/at most/i);
    meeting.pointsOfOrder = [
      ...pointsOfOrder,
      {
        id: room.newId('points'),
        userId: by.key,
        // "An EOM marker in a reason […] is dropped, as nobody is called to speak to it."
        reason: written.topic,
        raisedAt: room.now,
        pending: reason === undefined ? true : undefined,
      },
    ];
    return DONE;
  },

  'pointOfOrder:edit': (room, { id, reason }, by) => {
    const { topic, isRefused } = room.read(reason);
    if (isRefused) return refused(/not supported/i);
    const point = pointCalled(room.meeting, id);
    if (!point) return refused(POINT_GONE);
    if (point.userId !== by.key) return refused(/only edit your own/i);
    if (!isUnchanged(topic, point.reason)) delete point.supporters;
    point.reason = topic;
    stopWaiting(point);
    return DONE;
  },

  // "Anyone else who sees it can +1 it", and to anybody else, it has gone.
  'pointOfOrder:support': ({ meeting }, { id, supported }, by) => {
    const point = pointCalled(meeting, id);
    if (!point || !maySeePoint(meeting, point, by.key)) return refused(POINT_GONE);
    if (point.userId === by.key) return refused(/your own/i);
    if (point.pending) return refused(/until it’s written/i);
    return setSupport(point, by.key, supported) ? DONE : NOTHING;
  },

  // "If another chair has just done so, it does nothing."
  'pointOfOrder:remove': ({ meeting }, { id }, by) => {
    const point = pointCalled(meeting, id);
    if (!point) return NOTHING;
    if (point.userId !== by.key && !by.chair) return refused(/only chairs/i);
    takeDown(meeting, id);
    return DONE;
  },

  // "Unless a reason they had already pressed Save on has reached the server, in which case it stays up with that."
  'pointOfOrder:abandon': ({ meeting }, { id }, by) => {
    const point = pointCalled(meeting, id);
    if (!point?.pending) return NOTHING;
    if (point.userId !== by.key) return refused(/only cancel your own/i);
    takeDown(meeting, id);
    return DONE;
  },

  // --- Polls ---

  // "A chair can create a poll while an agenda item is current".
  'poll:start': forChairs((room, payload, by) => {
    const block = notRunning(room.meeting);
    if (block) return refused(block);
    if (room.meeting.poll) return refused(/another is running/i);
    makePoll(room, payload, by);
    return DONE;
  }),

  'poll:stop': forChairs((room, _, by) => {
    if (!room.meeting.poll) return NOTHING;
    endPoll(room, by);
    return DONE;
  }),

  'poll:react': ({ meeting: { poll } }, { optionId, reacted }, by) => {
    if (!poll?.options.some(({ id }) => id === optionId)) return refused(/poll has closed/i);
    const theirs = ({ userId }) => userId === by.key;
    const chosen = poll.reactions.some((reaction) => theirs(reaction) && reaction.optionId === optionId);
    if (chosen === reacted) return NOTHING;
    poll.reactions = poll.reactions.filter(
      (reaction) => !(theirs(reaction) && (reaction.optionId === optionId || (reacted && !poll.multiSelect))),
    );
    if (reacted) poll.reactions.push({ optionId, userId: by.key });
    return DONE;
  },

  'poll:request': (room, { topic, options, multiSelect }, by) => {
    const { meeting } = room;
    const earlier = meeting.pollRequests?.find(({ requesterId }) => requesterId === by.key);
    const block = queueBlock(meeting, by);
    if (block && !earlier) return refused(block);
    meeting.pollRequests = [
      ...(meeting.pollRequests ?? []).filter((request) => request !== earlier),
      {
        id: room.anyId(),
        requesterId: by.key,
        topic: asTyped(topic) || undefined,
        multiSelect: multiSelect ?? true,
        options: options.map(({ emoji, label }) => ({ id: room.anyId(), emoji, label })),
        requestedAt: room.now,
      },
    ];
    return DONE;
  },

  'poll:approveRequest': forChairs((room, { id, topic, options, multiSelect }, by) => {
    const { meeting } = room;
    const request = meeting.pollRequests?.find((pending) => pending.id === id);
    // Either is true of a request that another chair has just started a poll from, and the PRD doesn't say which to give.
    if (!request) return refused(meeting.poll ? /request just changed|a poll is running/i : /request just changed/i);
    if (meeting.poll) return refused(/a poll is running/i);
    const reviewed = {
      topic: topic ?? request.topic,
      options: options ?? request.options,
      multiSelect: multiSelect ?? request.multiSelect,
    };
    makePoll(room, reviewed, by, request.requesterId);
    removeRequest(meeting, id);
    return DONE;
  }),

  'poll:dismissRequest': ({ meeting }, { id }, by) => {
    const request = meeting.pollRequests?.find((pending) => pending.id === id);
    if (!request) return refused(/request just changed/i);
    if (request.requesterId !== by.key && !by.chair) return refused(/only chairs/i);
    removeRequest(meeting, id);
    return DONE;
  },

  // --- Keeping up ---

  'state:resync': () => NOTHING,
};

/** Each session of `agenda` with its run: the items from it to the next session. */
export function runsOf(agenda) {
  const runs = new Map();
  let run;
  for (const entry of agenda) {
    if (entry.kind === 'session') runs.set(entry, (run = []));
    else run?.push(entry);
  }
  return runs;
}

/**
 * How long an item counts as by `now`, in a session's time: "The current item
 * counts as its estimate until it has run for longer, and from then on as the
 * time it has taken".
 */
export function timeTaken({ current }, { id, durationMs = 0 }, now) {
  // One that is only being added has no ID yet, and nor is there one to go by while nothing is current.
  const isCurrent = id !== undefined && id === current.agendaItemId;
  return isCurrent ? Math.max(durationMs, now - Date.parse(current.agendaItemStartTime)) : durationMs;
}

/** A name as the search that binds an imported one to an account compares it: "Case, whitespace, and diacritics don't matter". */
const simplified = (text) =>
  (text ?? '')
    .normalize('NFD')
    .replace(/[\p{Diacritic}\s]/gu, '')
    .toLowerCase();

/** Whether the letters of `typed` are all in `text`, in order. */
function isWithin(typed, text) {
  let at = 0;
  for (const letter of text) if (letter === typed[at]) at++;
  return at === typed.length;
}

/**
 * Who an imported name stands for: the only person it matches of those that
 * the importer can search, or else a name without an account. `startedWith` is
 * the meeting as it was when the import began.
 */
function importedPerson(room, name, by, startedWith) {
  const colleagues = by.provider === 'github' ? room.directory.accounts : [];
  // For the others, "what was typed must be found together, not spread through a name", and "their name, affiliation,
  // and account ID, and […] their Discord username" are all that is searched.
  const isFound = by.provider === 'github' ? isWithin : (typed, text) => text.includes(typed);
  /** Whoever alone matches, of those that `meeting` knows and of colleagues under any of what `namesOf` gives. */
  const find = (meeting, namesOf) => {
    const matches = [
      ...Object.values(meeting.users).map((user) => ({ user, names: [user.name] })),
      ...colleagues.map((user) => ({ user, names: namesOf(user) })),
    ]
      .filter(({ user }) => user.provider === by.provider)
      .filter(({ user: { handle, organisation, accountId }, names }) =>
        [handle, organisation, ...(by.provider === 'github' ? [] : [accountId]), ...names].some((text) =>
          isFound(simplified(name), simplified(text)),
        ),
      );
    const keys = new Set(matches.map(({ user }) => keyOf(user)));
    return keys.size === 1 ? [...keys][0] : `placeholder:${name.trim().toLowerCase()}`;
  };
  // The server remembers for a day who is in an organisation, under the names
  // that they had then, so it may not have heard of a new one. And somebody may
  // have come to be known, or gone by another name, while the import waited.
  const nameNow = (user) => [user.name];
  const everyName = (user) => [user.name, ...(user.formerNames ?? [])];
  const found = [room.meeting, startedWith].flatMap((meeting) => [find(meeting, nameNow), find(meeting, everyName)]);
  const timesNamed = ({ agenda }, key) => agenda.filter(({ presenterIds }) => presenterIds?.includes(key)).length;
  return found.find((key) => timesNamed(room.after, key) > timesNamed(room.meeting, key)) ?? found[0];
}

/**
 * Import `entries`, each put after everything else or, with `slots`, in the
 * first session that isn't over and still has room for it. `startedWith` is the
 * meeting as it was when the import began.
 */
export function importEntries(room, entries, by, { slots = false, startedWith = room.meeting } = {}) {
  const { meeting } = room;
  if (meeting.agenda.length + entries.length > LIMITS.agenda) return refused(/at most/i);
  // Those that fit no session go to the end, and aren't in the last one, though they follow it.
  const leftOver = new Set();
  const runs = runsOf(meeting.agenda);
  const over = new Set(
    meeting.agenda.filter((entry, i) => runs.has(entry) && isSessionOver(meeting, i, runs.get(entry).length + 1)),
  );
  /** The place for an item that takes `durationMs`: at the end of the first session with room for it, if any. */
  const roomFor = (durationMs) => {
    let session;
    let used = 0;
    for (const [i, entry] of [...meeting.agenda, undefined].entries()) {
      if (entry?.kind === 'item' && !leftOver.has(entry)) {
        used += timeTaken(meeting, entry, Date.parse(room.now));
        continue;
      }
      const hasRoom = session && !over.has(session) && Math.round((used + durationMs) / 60_000) <= session.capacity;
      if (hasRoom) return i;
      if (!entry || leftOver.has(entry)) return undefined;
      [session, used] = [entry, 0];
    }
    return undefined;
  };
  for (const { type, name, presenters = [], duration, capacity } of entries) {
    const isSession = type === 'session';
    const entry = { kind: isSession ? 'session' : 'item', id: `${IMPORTED} ${name}`, name: reading(name) };
    if (isSession) {
      entry.capacity = capacity;
      meeting.agenda.push(entry);
      continue;
    }
    entry.presenterIds = [...new Set(presenters.map((presenter) => importedPerson(room, presenter, by, startedWith)))];
    entry.durationMs = minutes(duration);
    const place = slots ? roomFor(entry.durationMs ?? 0) : undefined;
    if (place === undefined) leftOver.add(entry);
    meeting.agenda.splice(place ?? meeting.agenda.length, 0, entry);
    pauseIfConcluded(room, entry);
  }
  return DONE;
}

/** What the ID of an imported entry starts with until it's known where every entry came to be. */
const IMPORTED = 'imported:';

/**
 * Give the imported entries of `meeting` the IDs that they have in `after`,
 * which is the meeting as the server then had it. 2 chairs may import the same
 * document at the same moment, so the IDs can be told apart only by where each
 * entry came to be.
 */
export function identifyImported(meeting, after) {
  const known = new Set(meeting.agenda.map(({ id }) => id));
  for (const [i, entry] of meeting.agenda.entries()) {
    const id = after.agenda[i]?.id;
    if (entry.id.startsWith(IMPORTED) && id && !known.has(id)) entry.id = id;
  }
}

function removeRequest(meeting, id) {
  meeting.pollRequests = meeting.pollRequests.filter((request) => request.id !== id);
  if (meeting.pollRequests.length === 0) delete meeting.pollRequests;
}

/**
 * A meeting about to be acted on. Rules change its `meeting`, and add to the
 * log with `log`. `after` is the meeting as the server then had it, which is
 * looked at only for the IDs that it gave what was new.
 */
export class Room {
  added = [];

  /**
   * `known` is the meeting as it was before anything that is being explained,
   * and `given` has the IDs of the new entries of each list that have been accounted for.
   * `directory` finds people (see `people.mjs`), `content` says what topics
   * mean once written, `fullLog` is the log so far, `itemLog` is what it has
   * since the current item started, and `undo` is what Undo would put back, or null.
   */
  constructor({ before, after, known, given, now, fullLog, itemLog, undo, directory, content }) {
    this.meeting = copy(before);
    this.before = before;
    this.known = known;
    this.given = given;
    this.after = after;
    this.now = now;
    this.undo = undo;
    this.fullLog = fullLog;
    this.itemLog = itemLog;
    this.directory = directory;
    this.content = content;
  }

  log(entry) {
    this.added.push({ id: this.anyId(), ...entry });
  }

  /** The log, with what has just been added to it. */
  get wholeLog() {
    return [...this.fullLog, ...this.added];
  }

  /** Any ID that isn't empty. */
  anyId() {
    return new Matching('an ID', (id) => typeof id === 'string' && id.length > 0);
  }

  /**
   * The ID that the server gave to the next new entry of the `queue` or the `agenda`, or of the `points` of order. An
   * entry of the agenda has a `name`, which says which it is when several came at once.
   */
  newId(list, name) {
    const given = this.given[list];
    const entriesOf = {
      queue: ({ queue }) => Object.values(queue.entries),
      agenda: ({ agenda }) => agenda,
      points: ({ pointsOfOrder = [] }) => pointsOfOrder,
    }[list];
    const known = new Set(entriesOf(this.known).map(({ id }) => id));
    const added = entriesOf(this.after).filter(({ id }) => !known.has(id) && !given.has(id));
    const entry = added.find((one) => name !== undefined && one.name === name) ?? added[0];
    const id = entry?.id ?? `(new entry ${given.size + 1}, which isn't there)`;
    given.add(id);
    return id;
  }

  /** What a topic says once written: its text, and whether it's marked EOM. */
  read(typed) {
    const { topic, eom, isRefused } = this.content.read(typed);
    return { topic: asTyped(topic), eom, ...(isRefused && { isRefused }) };
  }

  /** The same for an entry's topic, which "is a single line of text, so any line breaks pasted into it become spaces." */
  readLine(typed) {
    const { topic, eom } = this.read(onOneLine(typed));
    return { topic, eom };
  }

  /** The key of somebody named as a chair or presenter, by account or by handle. */
  person(selection, by) {
    if ('accountId' in selection) return this.directory.has(keyOf(selection)) ? keyOf(selection) : null;
    return this.directory.keyByHandle(by.provider, selection.handle, this.before);
  }

  /** The key of somebody referred to in a copied queue, where a name that the meeting has without an account stays that. */
  personReferred(text) {
    if (this.directory.has(text)) return text;
    const unknown = `placeholder:${text.toLowerCase()}`;
    const isKnown = Object.values(this.before.users).some(
      ({ provider, handle }) => provider === 'github' && handle?.toLowerCase() === text.toLowerCase(),
    );
    return !isKnown && unknown in this.before.users ? unknown : this.directory.keyByHandle('github', text, this.before);
  }

  /** Everybody who has spoken on the item that is ending. */
  speakersOfItem() {
    const turns = [...this.itemLog, ...this.added].filter(({ type }) => type === 'topic-discussed');
    return [...new Set(turns.flatMap(({ speakers }) => speakers.map(({ userId }) => userId)))];
  }
}
