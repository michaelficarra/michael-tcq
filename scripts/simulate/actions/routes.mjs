// The ways to do each action in a browser: every series of steps that could
// attempt it, by name. Each is given somebody's `hands`, what they chose to do,
// and where they are (see `#context` in `simulation.mjs`).
//
// Whatever a route leads the page to send must come to the same as what the
// action's API driver would have sent, which the simulation checks.

/* global document */

import { setTimeout } from 'node:timers/promises';
import { Shows, formatted, listed, squash, titleOf } from '../observe/shows.mjs';
import {
  ADDABLE,
  DEFAULT_TEXT,
  ENTRY_TYPES,
  LIMITS,
  PLURALS,
  POINT_OF_ORDER,
  concluded,
  conclusionOf,
  continuationPlaces,
  currentItem,
  endsSession,
  entryAsText,
  isChair,
  itemsToCome,
  keyOf,
  landing,
  looksUnfinished,
  mayCorrect,
  nameOf,
  nextItem,
  onOneLine,
  paused,
  placeOfNext,
  placesFor,
  running,
  sessionOf,
  suggestedPlace,
  withNext,
} from '../room.mjs';
import { Hands, NotOffered, WRITTEN_IN } from './hands.mjs';
import { partOf } from './imports.mjs';

/** How often somebody types a name before they give up on its being suggested. */
const MOST_TYPINGS = 3;

/** What the action log calls the field that a topic, or a reason, is written in. */
const WRITING = 'the topic';

const KEYS = { topic: 'n', reply: 'r', question: 'c', [POINT_OF_ORDER]: 'p' };

// --- Writing what has been added ---

const rowOf = (hands, id) => hands.page.locator(`li[data-queue-item="${id}"]`);
const rowMenu = (hands, id) => rowOf(hands, id).getByRole('button', { name: /^Actions for: / });

/** The card, on the Queue tab, that says who is speaking. */
const turnCard = (hands) => hands.page.locator('[aria-labelledby=speaking-heading]');
/** What every tab says about the points of order: the card on the Queue tab, and lines above the others. */
const pointsOfOrder = (hands) => hands.page.getByRole('region', { name: /^Points? of Order/ });

/**
 * Where `id` is written: in its place on the page, or, on phones, in the sheet.
 * An entry's is in its row, or, once it has been called, in the card that says
 * who is speaking.
 */
function writtenIn(hands, { id, type }) {
  const places =
    type === POINT_OF_ORDER ? [pointsOfOrder(hands)] : [rowOf(hands, id).locator('visible=true'), turnCard(hands)];
  const form = (within) => within.locator('form').filter({ has: hands.page.getByLabel(WRITTEN_IN) });
  return [hands.sheet(), ...places].map(form).reduce((one, other) => one.or(other));
}

/**
 * What a phone's sheet called `title` says about what is written in it, or
 * undefined when it isn't in one: "The dialog says what is being written and,
 * where the page behind it would otherwise have to, what it belongs to".
 */
async function sheetSays(hands, title) {
  const sheet = hands.page.locator(`dialog.tcq-sheet[open][aria-label="${title}"]`);
  return (await sheet.isVisible()) ? squash(await sheet.locator('p').first().textContent()) : undefined;
}

/**
 * Check what a sheet says once `one`, a saved entry or point of order, is being
 * edited in it. For an entry, it says "Editing your entry", or, to a chair,
 * whose entry it is.
 */
async function checkSheetForEdit(hands, { link, person, check }, one) {
  await hands.appears(writtenIn(hands, one).getByLabel(WRITTEN_IN));
  const isPoint = one.type === POINT_OF_ORDER;
  const { queue, pointsOfOrder } = link.state;
  const entry = isPoint ? pointsOfOrder?.find(({ id }) => id === one.id) : queue.entries[one.id];
  // It may have gone, or been called, as they reached for it.
  if (!entry) return;
  const says = await sheetSays(hands, ADDABLE[isPoint ? POINT_OF_ORDER : entry.type]);
  if (says === undefined) return;
  const whose = entry.userId === person.key ? 'your' : `${nameOf(link.state, entry.userId)}’s`;
  const should = `Editing ${whose} ${isPoint ? 'Point of Order' : 'entry'}`;
  check('the sheet is wrong about what is being edited', squash(should), says);
}

/** Put `text` in the editor for `one`, and give its field. */
async function write(hands, one, text) {
  const field = writtenIn(hands, one).getByLabel(WRITTEN_IN);
  await hands.fill(field, text, WRITING, onOneLine(text));
  return field;
}

/** Write `text` in the editor for `one`, and finish by the button or the key. */
async function save(hands, one, text) {
  const form = writtenIn(hands, one);
  const field = await write(hands, one, text);
  if (hands.random.chance(0.5)) await hands.pressIn(field, 'Enter', WRITING);
  else await hands.clickButton('Save', form);
}

/** Give up on `one` in any of the ways that there are. */
async function cancel(hands, one) {
  const form = writtenIn(hands, one);
  const field = form.getByLabel(WRITTEN_IN);
  const way = hands.random.int(0, 2);
  if (way === 0) return hands.pressIn(field, 'Escape', WRITING);
  if (way === 1) return hands.clickButton('Cancel', form);
  await hands.fill(field, '', WRITING);
  return hands.clickButton('Save', form);
}

/** Finish writing `one`, however it `ending`s. */
const finish = (hands, { id, type, ending = 'save', topic }) =>
  ending === 'cancel'
    ? cancel(hands, { id, type })
    : save(hands, { id, type }, ending === 'keep' ? DEFAULT_TEXT[type] : topic);

/**
 * How long, in real time, a page may take to ask the server for something to
 * write, and to show it once it's there, with nothing else reaching it meanwhile.
 */
const COMPOSES_WITHIN_MS = 5_000;

/**
 * Compose an entry, or a point of order, from whichever button or key `start`
 * uses. Whether it can still be finished goes by what the page has been sent, as
 * how long it showed something that was soon gone again depends on the computer.
 */
const compose = (start) => async (hands, params, context) => {
  const { link, isHeldBack, waitHere, loseConnection, pass } = context;
  const { type, topic, ending, takes = 5_000, away } = params;
  await hands.clearTheWay();
  const before = link.composed.length;
  const sentBefore = link.sent.length;
  await start(hands, type);
  // A race waits for everybody in it to send something, or else to give up.
  await link.hasSent(sentBefore + 1);
  if (link.sent.length === sentBefore) throw new NotOffered('an editor for what they added');
  const untilComposing = async () => {
    await hands.rest();
    for (let since = performance.now(), seen; link.composed.length === before; await setTimeout(2)) {
      // While others' changes still arrive, as when a crowd adds theirs first, its own may be among those to come.
      if (isHeldBack() || link.state !== seen) since = performance.now();
      seen = link.state;
      if (performance.now() - since > COMPOSES_WITHIN_MS) throw new NotOffered('an editor for what they added');
    }
  };
  // In a race, nothing comes of it until everybody else has acted too, for which time may have to pass.
  await (isHeldBack() ? waitHere(untilComposing(), isHeldBack) : untilComposing());
  const id = link.composed[before];
  await hands.pass(takes);
  if (!link.isWriting(id)) throw new NotOffered('the editor, which went away');
  await hands.appears(writtenIn(hands, { id, type }));
  if (ending !== 'cut off') return finish(hands, { ...params, id });
  await write(hands, { id, type }, topic);
  // Nobody else gets to do anything until they are back.
  const alone = new Hands({ ...hands, between: async () => {}, pass: async () => {} });
  return loseConnection(away, { meanwhile: () => writeOffline(alone, params, context, { id, type }), pass });
};

/**
 * Check that the editor for `one` is open without a connection, with what was
 * typed in it: "The author's editor stays open, and they can carry on typing in
 * it". Whoever gives up on it then sees it close at once.
 */
async function writeOffline(hands, { topic, givesUp }, { link, check }, one) {
  if (!link.isWriting(one.id)) return;
  const form = writtenIn(hands, one);
  const field = form.getByLabel(WRITTEN_IN);
  const has = (await field.isVisible()) ? await field.inputValue() : 'no editor';
  check('what they were writing didn’t stay open as they lost their connection', onOneLine(topic), has);
  if (!givesUp) return;
  if (hands.random.chance(0.5)) await hands.clickButton('Cancel', form);
  else await hands.pressIn(field, 'Escape', WRITING);
  await hands.untilStill();
  check('an editor didn’t close once they had given up on it without a connection', false, await field.isVisible());
}

const byName = (name) => (hands) => hands.clickButton(name, hands.entryTypes());

export const enterQueue = {
  'by its button': compose((hands, type) => byName(ADDABLE[type])(hands)),
  'by its key': compose((hands, type) => hands.press(KEYS[type])),
  'by a double click': compose((hands, type) =>
    hands.doubleClick(hands.button(ADDABLE[type], hands.entryTypes()), `“${ADDABLE[type]}”`),
  ),
  'by holding its key': compose((hands, type) => hands.hold(KEYS[type])),
};

/** It's raised "without leaving the open tab", so they may be on any. */
const onAnyTab = (steps) => async (hands, params, context) => {
  if (hands.random.chance(0.6)) await hands.goTo(hands.random.pick(['Agenda', 'Queue', 'Log', 'Help']));
  return steps(hands, params, context);
};

export const raisePoint = Object.fromEntries(
  Object.entries(enterQueue).map(([name, steps]) => [name, onAnyTab(steps)]),
);

export const finishWriting = {
  async 'where it was left'(hands, params, context) {
    const { link } = context;
    const { id, type } = params;
    const isPoint = type === POINT_OF_ORDER;
    if (!isPoint) await hands.goTo('Queue');
    // Somebody who has opened the meeting again since has to ask for the editor.
    if (!link.isWriting(id)) {
      if (isPoint) await pressOnPoint(hands, context, id, 'Edit your Point of Order', 'Edit');
      else if (link.state.current.speaker?.id === id) await hands.clickButton('Edit your topic', turnCard(hands));
      else await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', 'Edit');
    }
    return finish(hands, params);
  },
};

// --- Points of order ---

/**
 * The point of order `id`, as the page lists it, which says whose it is: several
 * may give the same reason, but nobody has more than 1 up. Only that name stands
 * by itself, as those who gave it a +1 are named together, or on their pictures.
 */
function pointRow(hands, { link }, id) {
  const point = link.state.pointsOfOrder?.find((one) => one.id === id);
  if (!point) throw new NotOffered('find a point of order that is gone');
  return pointsOfOrder(hands)
    .locator('li')
    .filter({ has: hands.page.getByText(nameOf(link.state, point.userId), { exact: true }) })
    .first();
}

/**
 * Press the button of the point of order `id` that is called `name`. "Everyone
 * sees every point of order on whichever tab they have open", but the other tabs
 * have only the first few and the viewer's own.
 */
async function pressOnPoint(hands, context, id, name, what) {
  if (hands.random.chance(0.6)) await hands.goTo('Queue');
  else await hands.clearTheWay();
  const button = () => pointRow(hands, context, id).getByRole('button', { name });
  if (!(await button().isVisible())) await hands.goTo('Queue');
  await hands.click(button(), `“${what}” on a point of order`);
}

export const editPoint = {
  async 'from its button'(hands, { id, reason }, context) {
    await pressOnPoint(hands, context, id, 'Edit your Point of Order', 'Edit');
    await checkSheetForEdit(hands, context, { id, type: POINT_OF_ORDER });
    await save(hands, { id, type: POINT_OF_ORDER }, reason);
  },
};

export const takeDownPoint = {
  async 'by its button'(hands, { id }, context) {
    const verb = isChair(context.link.state, context.person.key) ? 'Done' : 'Withdraw';
    await pressOnPoint(hands, context, id, new RegExp(`^${verb} .* Point of Order$`), verb);
  },
};

export const supportPoint = {
  async 'by its button'(hands, { id }, context) {
    await pressOnPoint(hands, context, id, /^\+1 Point of Order: /, '👍');
  },
};

// --- The queue ---

export const composeStatement = {
  'in the editor': compose((hands, type) => byName(ADDABLE[type])(hands)),
};

export const postSaved = {
  async 'from Saved'(hands, { says, topic, type }, { person }) {
    await hands.clearTheWay();
    // Those that differ only in their priority, or in how they mark EOM, go by the same name.
    const alike = person.savedTopics.filter((one) => one.says === says);
    const nth = Math.max(
      0,
      alike.findIndex((one) => one.text === topic && one.type === type),
    );
    await hands.pickFromMenu(hands.button('Saved topics', hands.entryTypes()), '“Saved”', says, nth);
  },
};

export const supportEntry = {
  async 'by its button'(hands, { id }) {
    await hands.goTo('Queue');
    await hands.click(rowOf(hands, id).getByRole('button', { name: /^\+1 entry/ }), '👍');
  },
};

export const editEntry = {
  async 'from its menu'(hands, { id, topic }, context) {
    await hands.goTo('Queue');
    await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', 'Edit');
    await checkSheetForEdit(hands, context, { id });
    await save(hands, { id }, topic);
  },
};

export const retypeEntry = {
  async 'from its menu'(hands, { id, type }) {
    await hands.goTo('Queue');
    await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', ENTRY_TYPES[type]);
  },
};

/** The chance that somebody who is asked whether to delete an entry says no, and then goes back and does. */
const HESITATES = 0.15;

export const deleteEntry = {
  async 'from its menu'(hands, { id }, { link, person, check }) {
    await hands.goTo('Queue');
    const dialog = hands.dialog('Delete queue entry');
    const open = async () => {
      await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', 'Delete…');
      await hands.appears(dialog);
      const entry = link.state.queue.entries[id];
      if (!entry) throw new NotOffered('be asked about an entry that is gone');
      // Whether it's put as it should be is checked by whoever looks at the page.
      const isTheirs = entry.userId === person.key;
      const about = entry.pending && !isTheirs ? 'is still writing' : `“${formatted(entry.topic, person.zone)}”`;
      const asks = await dialog.locator('p').textContent();
      check(
        'they were asked about another entry than the one they chose to delete',
        true,
        squash(asks).includes(squash(about)),
      );
    };
    await open();
    if (hands.random.chance(HESITATES)) {
      await hands.clickButton('Cancel', dialog);
      await open();
    }
    await hands.clickButton('Delete', dialog);
  },
};

/** Every place where an entry stops as the arrow keys move it, from the top: both sides of each header. */
function stops({ queue: { orderedIds, entries } }, id) {
  const others = orderedIds.filter((other) => other !== id);
  const own = { afterId: others[orderedIds.indexOf(id) - 1] ?? null, type: entries[id].type };
  return [null, ...others].flatMap((afterId, i) => {
    const isOwn = own.afterId === afterId && own.type;
    const types = [entries[afterId]?.type, isOwn, entries[others[i]]?.type].filter(Boolean);
    return [...new Set(types)].map((type) => ({ afterId, type }));
  });
}

/** How many places somebody would move something by with the arrow keys, at most. */
const MOST_PRESSES = 8;

const handleOf = (row) => row.getByRole('button', { name: /^Drag to reorder/ });

/**
 * The row that something dragged to behind `afterId` is dropped on, and whether
 * on its lower edge, given its neighbours in order. People aim past whatever it
 * has to pass.
 */
function dropOn(ids, id, afterId) {
  const others = ids.filter((other) => other !== id);
  const isDown = ids.indexOf(afterId) > ids.indexOf(id);
  return { target: isDown ? afterId : others[others.indexOf(afterId) + 1], below: isDown };
}

/** Whether `one` and `other` are the same place for an entry of the queue, as `placesFor` gives them. */
const isSamePlace = (one, other) => one.after === other.after && (one.after !== undefined || one.type === other.type);

/**
 * Choose `place` in the dialog for moving the entry `id`, and press **Move**. If
 * that place goes in the meantime, the page has "the nearest position before it
 * that remains" chosen instead, "or the first if none does".
 */
async function moveTo(hands, context, id, place) {
  const { link, person, check } = context;
  const placesNow = (state) => placesFor(state, person.key, id);
  const dialog = hands.page.getByRole('dialog').filter({ has: hands.page.getByLabel('Position') });
  const position = dialog.getByLabel('Position');
  await hands.appears(position);
  const labelOf = ({ type, after }) => {
    if (after === undefined) return `At the top of ${PLURALS[type]}`;
    const { orderedIds, entries } = link.state.queue;
    return `After ${orderedIds.indexOf(after) + 1}, “${listed(titleOf(entries[after], person.zone))}”`;
  };
  let chosen;
  // What they meant to put it after may have gone while the menu was open.
  if (!placesNow(link.state).some((one) => isSamePlace(one, place)))
    throw new NotOffered('choose a place that is gone');
  await hands.choose(position, labelOf(place), 'Position', async () => {
    const places = placesNow(link.state);
    const offered = await position.locator('option').allTextContents();
    check('the places offered for the entry are wrong', places.map(labelOf).map(squash), offered.map(squash));
    const index = places.findIndex((one) => isSamePlace(one, place));
    if (index === -1) throw new NotOffered('choose a place that is gone');
    await position.selectOption({ index });
    chosen = place;
  });
  link.onChange = (was, is) => {
    if (!(id in is.queue.entries)) return;
    const [before, now] = [was, is].map(placesNow);
    const remains = (one) => now.some((other) => isSamePlace(one, other));
    if (remains(chosen) || now.length === 0) return;
    const at = before.findIndex((one) => isSamePlace(one, chosen));
    chosen = before.slice(0, at).findLast(remains) ?? now[0];
  };
  const before = link.sent.length;
  try {
    await hands.clickButton('Move', dialog);
    await hands.rest();
  } finally {
    link.onChange = undefined;
  }
  const state = link.sent.length > before ? link.sentFrom : link.state;
  if (!(id in state.queue.entries)) return;
  const lands = landing(state, id, chosen);
  const { orderedIds, entries } = state.queue;
  const isThereAlready =
    entries[id].type === lands.type && (orderedIds[orderedIds.indexOf(id) - 1] ?? null) === lands.afterId;
  // Moving something to where it is comes to nothing.
  if (isThereAlready) context.expected = [];
  else context.instead = lands;
}

/** The place, as `placesFor` gives it, that is after `afterId`, as `type`. */
const placeAfter = ({ queue: { entries } }, { afterId, type }) =>
  entries[afterId]?.type === type ? { type, after: afterId } : { type };

export const moveEntry = {
  async 'with Move to…'(hands, params, context) {
    const { id } = params;
    const { link } = context;
    await hands.goTo('Queue');
    const place = placeAfter(link.state, params);
    await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', 'Move to…');
    await moveTo(hands, context, id, place);
  },
  async 'to an end of its group'(hands, params, context) {
    const { id, afterId, type } = params;
    const { link } = context;
    const groupOf = ({ queue: { orderedIds, entries } }) => orderedIds.filter((other) => entries[other].type === type);
    const isWithin = link.state.queue.entries[id]?.type === type;
    const isLast = isWithin && groupOf(link.state).at(-1) === afterId;
    const isFirst = isWithin && !isLast && landing(link.state, id, { type }).afterId === afterId;
    if (!isLast && !isFirst) return moveEntry['with Move to…'](hands, params, context);
    await hands.goTo('Queue');
    const before = link.sent.length;
    const end = isLast ? 'bottom' : 'top';
    await hands.pickFromMenu(rowMenu(hands, id), 'the entry’s ⋯', `To the ${end} of ${PLURALS[type]}`);
    await link.hasSent(before + 1);
    if (link.sent.length === before) return;
    // Others may have come or gone at that end since.
    const last = groupOf(link.sentFrom).findLast((other) => other !== id);
    context.instead = isLast ? { afterId: last } : landing(link.sentFrom, id, { type });
  },
  async 'with the mouse'(hands, params, context) {
    const { id, afterId, type } = params;
    const { orderedIds, entries } = context.link.state.queue;
    await hands.goTo('Queue');
    const { target, below } = dropOn(orderedIds, id, afterId);
    // Between groups, where exactly it's dropped decides its type, which takes a finer hand.
    const isPlain = target !== undefined && entries[target].type === type;
    const row = rowOf(hands, id);
    if (!isPlain || !(await hands.canSee(row, rowOf(hands, target), handleOf(row)))) {
      return moveEntry['by the keyboard'](hands, params, context);
    }
    return hands.drag(handleOf(row), rowOf(hands, target), below ? 'bottom' : 'top', 'the entry');
  },
  async 'by the keyboard'(hands, params, context) {
    const { id, afterId, type } = params;
    const { link } = context;
    await hands.goTo('Queue');
    // Phones have no handles.
    const isThere = id in link.state.queue.entries;
    if (isThere && !(await handleOf(rowOf(hands, id)).isVisible())) {
      return moveEntry['with Move to…'](hands, params, context);
    }
    const { queue } = link.state;
    const places = stops(link.state, id);
    const at = (place) => places.findIndex((stop) => stop.afterId === place.afterId && stop.type === place.type);
    const others = queue.orderedIds.filter((other) => other !== id);
    const own = { afterId: others[queue.orderedIds.indexOf(id) - 1] ?? null, type: queue.entries[id].type };
    const by = at({ afterId, type }) - at(own);
    const handle = rowOf(hands, id).getByRole('button', { name: /^Drag to reorder/ });
    await hands.moveByKeys(handle, by, 'the entry’s handle');
  },
};

const queueMenu = (hands) => hands.dock().getByRole('button', { name: /^(Queue|Queue: .*|Chair actions.*)$/ });

export const toggleQueue = {
  async 'from the Queue menu'(hands, { closed }) {
    await hands.clearTheWay();
    await hands.pickFromMenu(queueMenu(hands), 'the Queue menu', closed ? 'Close queue' : 'Open queue');
  },
};

/** Check that the queue is what somebody has just copied. */
async function checkCopiedQueue(hands, { link, check }) {
  const { orderedIds, entries } = link.state.queue;
  const linesOf = (ids) => ids.map((id) => entryAsText(link.state, entries[id]));
  const copied = (await hands.clipboard()).split('\n');
  // Whether what somebody is still composing is copied isn't said.
  const isWhole = copied.length === orderedIds.length;
  const written = orderedIds.filter((id) => isWhole || !entries[id].pending);
  check('what was copied isn’t the queue', linesOf(written), copied);
}

export const restoreQueue = {
  async 'from the Queue menu'(hands, { ids }, context) {
    const { link } = context;
    await hands.clearTheWay();
    const text = ids.map((id) => entryAsText(link.state, link.state.queue.entries[id])).join('\n');
    await hands.pickFromMenu(queueMenu(hands), 'the Queue menu', 'Copy queue');
    await checkCopiedQueue(hands, context);
    await hands.pickFromMenu(queueMenu(hands), 'the Queue menu', 'Restore queue…');
    await hands.fill(hands.page.locator('textarea'), text, 'the box');
    await hands.clickButton('Restore queue');
  },
};

/**
 * A way to end a turn, or to undo that, by `press`, which is for whichever turn
 * the page has as it's pressed. That may not be the one that they set out to end
 * or to undo, as when another chair has moved the meeting on since.
 */
const forTurnShown = (press) =>
  async function (hands, _, context) {
    const { link } = context;
    const before = link.sent.length;
    await press(hands);
    await link.hasSent(before + 1);
    if (link.sent.length === before) return;
    context.instead = { currentSpeakerEntryId: link.sentFrom.current.speaker?.id ?? null };
  };

export const callNext = {
  'by its button': forTurnShown(async (hands) => {
    await hands.clearTheWay();
    await hands.pressInDock('Next speaker');
  }),
  'by a double click': forTurnShown(async (hands) => {
    await hands.clearTheWay();
    const button = hands.button('Next speaker', hands.dock());
    if (!(await button.isVisible())) return hands.pressInDock('Next speaker');
    return hands.doubleClick(button, '“Next speaker”');
  }),
  'by holding its key': forTurnShown(async (hands) => {
    await hands.clearTheWay();
    await hands.pass(2_100);
    await hands.hold('s');
  }),
  'by its key': forTurnShown(async (hands) => {
    await hands.clearTheWay();
    // It does nothing while the button is held.
    await hands.pass(2_100);
    await hands.press('s');
  }),
};

async function pressUndoKey(hands) {
  await hands.clearTheWay();
  await hands.press('u');
}

export const undoNext = {
  'by its key': forTurnShown(pressUndoKey),
  'from the message': forTurnShown(async (hands) => {
    const undo = hands.page.locator('[popover=manual]').getByRole('button', { name: 'Undo', exact: true });
    // It's there for some seconds, and only for whoever called the speaker.
    if (!(await undo.isVisible())) return pressUndoKey(hands);
    return hands.click(undo, '“Undo” in the message');
  }),
};

// --- Polls ---

/**
 * Whether a route counts places from where things were as it began, so that it
 * ends up elsewhere if they have moved since.
 */
export const isRelative = (steps) =>
  [moveEntry, placeEntry].some((action) => [action['with the mouse'], action['by the keyboard']].includes(steps));

/** Whether a route may send the same thing twice in a row, where that comes to the same as once. */
export const mayRepeat = (steps) => steps === voteInPoll['by a double click'];

/** Have the poll open, whether or not it has been hidden. */
export async function openPoll(hands) {
  const poll = hands.openPoll();
  if (!(await poll.isVisible())) await hands.clickButton('Vote', hands.page.getByRole('region', { name: 'Poll' }));
  return poll;
}

/** The button for the option `optionId` in the poll, which may have ended just before they reach for it. */
async function pollOption(hands, { optionId }, { link }) {
  const option = link.state.poll?.options.find(({ id }) => id === optionId);
  if (!option) throw new NotOffered('the poll, which had ended');
  const poll = await openPoll(hands);
  const button = poll.getByRole('button', { name: new RegExp(`^${RegExp.escape(option.label)}: \\d+$`) });
  return { button, what: `“${option.label}”` };
}

export const voteInPoll = {
  async 'in the poll'(hands, params, context) {
    const { button, what } = await pollOption(hands, params, context);
    await hands.click(button, what);
  },
  async 'by a double click'(hands, params, context) {
    const { button, what } = await pollOption(hands, params, context);
    await hands.doubleClick(button, what);
  },
};

/** The options that the form starts with, by their emoji. */
const DEFAULT_OPTIONS = ['❤️', '👍', '😐', '👎', '🚫', '🤔', '😕'];

/** Fill in the form for a poll, in `dialog`, which has the options in `has`. */
async function fillPoll(hands, dialog, { topic, options, multiSelect }, has = DEFAULT_OPTIONS) {
  await hands.fill(dialog.getByLabel('Poll topic'), topic, 'the poll’s topic');
  const wanted = options.map(({ emoji }) => emoji);
  for (let i = has.length - 1; i >= 0; i--) {
    if (!wanted.includes(has[i])) {
      await hands.click(dialog.getByRole('button', { name: 'Remove option' }).nth(i), `“Remove option” for ${has[i]}`);
    }
  }
  for (const [i, { label }] of options.entries()) {
    await hands.fill(dialog.getByLabel('Option label').nth(i), label, `option ${i + 1}`);
  }
  const multiple = dialog.getByRole('checkbox');
  if ((await multiple.isChecked()) !== multiSelect) await hands.click(multiple, 'the box for several answers');
}

/**
 * Open the form for a poll. The page fetches it the 1st time, and then holds it
 * back for up to 0.3 s, which is too short for anything else to happen in.
 */
async function openPollForm(hands, open) {
  await hands.clearTheWay();
  await open();
  await hands.pass(400);
}

export const createPoll = {
  async 'from the dock'(hands, params) {
    await openPollForm(hands, () => hands.pressInDock('Create poll'));
    const dialog = hands.page.getByRole('dialog').filter({ has: hands.page.getByLabel('Poll topic') });
    await fillPoll(hands, dialog, params);
    await hands.clickButton('Create poll', dialog);
  },
};

export const endPoll = {
  async 'in the poll'(hands) {
    await hands.clickButton('Close poll', await openPoll(hands));
  },
};

const requests = (hands) => hands.page.getByRole('region', { name: 'Poll requests' });
const requestForm = (hands) => hands.page.getByRole('dialog').filter({ has: hands.page.getByLabel('Poll topic') });

export const askForPoll = {
  async 'by its button, or by editing the last one'(hands, params, { link, person }) {
    const own = link.state.pollRequests?.find(({ requesterId }) => requesterId === person.key);
    if (own) {
      await hands.goTo('Queue');
      await hands.clickButton('Edit', requests(hands));
      await fillPoll(
        hands,
        requestForm(hands),
        params,
        own.options.map(({ emoji }) => emoji),
      );
      return hands.clickButton('Update request', requestForm(hands));
    }
    await openPollForm(hands, () => hands.clickButton('Request poll', hands.entryTypes()));
    await fillPoll(hands, requestForm(hands), params);
    return hands.clickButton('Request poll', requestForm(hands));
  },
};

/** The poll request `id`, and where it is in the list, unless it has been withdrawn or dealt with on the way there. */
function requestIn(link, id, is = (request) => request.id === id) {
  const listed = link.state.pollRequests ?? [];
  const index = listed.findIndex(is);
  if (index === -1) throw new NotOffered('find a poll request that is gone');
  return { index, request: listed[index] };
}

/**
 * A request's own buttons, as the page lists the requests in order. They're
 * found by whose request it is once somebody goes to press one, as others may
 * have changed the list by then, and the requester revised the request.
 */
const requestButton = (hands, link, id, name) => {
  const { requesterId } = requestIn(link, id).request;
  return () =>
    requests(hands)
      .getByRole('button', { name, exact: true })
      .nth(requestIn(link, id, (request) => request.requesterId === requesterId).index);
};

export const withdraw = {
  async 'from the list'(hands, { id }, { link }) {
    await hands.goTo('Queue');
    await hands.click(requestButton(hands, link, id, 'Withdraw'), '“Withdraw”');
  },
  async 'from its form'(hands, { id }, { link }) {
    await hands.goTo('Queue');
    await hands.click(requestButton(hands, link, id, 'Edit'), '“Edit”');
    await hands.clickButton('Withdraw request', requestForm(hands));
  },
};

export const dismiss = {
  async 'from the list'(hands, { id }, { link }) {
    await hands.goTo('Queue');
    await hands.click(requestButton(hands, link, id, 'Dismiss'), '“Dismiss”');
  },
  async 'from the review'(hands, { id }, { link }) {
    await hands.goTo('Queue');
    await hands.click(requestButton(hands, link, id, 'Review'), '“Review”');
    await hands.clickButton('Dismiss request', requestForm(hands));
  },
};

export const approve = {
  async 'from the review'(hands, params, context) {
    const { link } = context;
    await hands.goTo('Queue');
    const { requesterId } = requestIn(link, params.id).request;
    const latest = () => link.state.pollRequests?.find((request) => request.requesterId === requesterId);
    await hands.click(requestButton(hands, link, params.id, 'Review'), '“Review”');
    // The form holds the request as it is when it opens, which its requester may have revised while the chair was away.
    const shown = latest();
    if (!shown) throw new NotOffered('find a poll request that is gone');
    await fillPoll(
      hands,
      requestForm(hands),
      params,
      shown.options.map(({ emoji }) => emoji),
    );
    // What the chair made of it then goes to whatever the request has become, as the page approves the latest.
    context.instead = { id: latest()?.id ?? shown.id };
    await hands.clickButton('Approve and create poll', requestForm(hands));
  },
};

// --- The agenda ---

const agendaTab = (hands) => hands.page.getByRole('tabpanel', { name: 'Agenda' });

/**
 * Runs in the page, and marks the rows of the agenda with the `ids` of their
 * entries, which the page doesn't give. A row stays the same element for as long
 * as its entry is there, so it can still be told apart once others come and go.
 */
function markRows(ids) {
  // As `page.mjs` has it: neither a mark across the list, nor a form for something new.
  const isMark = (row) => row.ariaLabel === 'Over capacity' || row.querySelector(':scope > span > time') !== null;
  const forNew = ':is([aria-label="Add agenda item"], [aria-label="Add session"])';
  const isEntry = (row) => !row.hidden && !isMark(row) && !row.querySelector(forNew);
  const rows = [...document.querySelectorAll('ol[aria-label="Agenda items"] > li')].filter(isEntry);
  for (const [i, row] of rows.entries()) row.dataset.simulatedId = ids[i];
}

/** The row of an entry of the agenda, which goes when the entry does. */
async function agendaRow(hands, link, id) {
  const ids = link.state.agenda.map((entry) => entry.id);
  if (!ids.includes(id)) throw new NotOffered('find a row that is gone');
  await hands.page.evaluate(markRows, ids);
  return agendaTab(hands).locator(`li[data-simulated-id="${id}"]`);
}

async function pickFromRow(hands, link, id, item) {
  await hands.goTo('Agenda');
  await hands.pickFromMenu(
    (await agendaRow(hands, link, id)).getByRole('button', { name: /^Actions for / }),
    'the row’s ⋯',
    item,
  );
}

/** What somebody types to name `presenter`: a handle, or the name of somebody to pick from the suggestions. */
async function namePerson(hands, input, presenter, { directory, link, waitFor, check }) {
  const key = keyOf(presenter);
  const account = directory.get(key);
  // Somebody with no handle is known by the name that the meeting has for them, which may change as they type it.
  const nameNow = () => (account.handle ? account.name : (link.state.users[key]?.name ?? account.name));
  let name;
  const type = async () => {
    name = account && nameNow();
    await hands.fill(input, account ? (account.handle ?? name) : presenter.handle, 'the name');
    // The suggestions are asked for a moment after the typing stops.
    await hands.pass(300);
    // Whoever means to pick one waits for them, as the server may have to ask the provider.
    if (account) await waitFor(link.idle(hands.page));
  };
  await type();
  if (account) {
    const option = () => hands.page.getByRole('option').filter({ hasText: name }).first();
    // They have gone if somebody looked elsewhere meanwhile, or the name has changed, and then they type it again. With
    // the same still in the field, the page wouldn't ask again.
    for (let tries = 1; tries < MOST_TYPINGS && !(await option().isVisible()); tries++) {
      await hands.fill(input, '', 'the name');
      await type();
    }
    const isSuggested = await option().isVisible();
    // Whoever the meeting knows comes first, as long as they haven't changed their name since.
    if (link.state.users[key]?.name === name) check('somebody the meeting knows wasn’t suggested', true, isSuggested);
    if (isSuggested) return hands.click(option(), `the suggestion “${name}”`);
  }
  return hands.pressIn(input, 'Enter', 'the name');
}

async function fillItem(hands, form, { name, presenters, duration }, context, labels) {
  if (name !== undefined) await hands.fill(form.getByLabel(labels.name), name, 'the item’s name');
  if (presenters !== undefined) {
    const chips = form.getByRole('button', { name: /^Remove / });
    while ((await chips.count()) > 0) await hands.click(chips.first(), '“Remove” on a presenter');
    for (const presenter of presenters) await namePerson(hands, form.getByLabel(labels.presenters), presenter, context);
    // Each name has become a chip beside the field, which it has left empty.
    hands.typed.delete('the name');
    const count = await chips.count();
    if (count > 0)
      hands.typed.set('the presenters', { control: chips.nth(count - 1), text: `${count}`, isText: false });
  }
  if (duration !== undefined) {
    const minutes = duration === null ? '' : String(duration);
    await hands.fill(form.getByLabel(labels.duration), minutes, 'the estimate');
  }
}

const NEW_ITEM = { name: /^Agenda item name$/i, presenters: /^Presenters$/i, duration: 'Estimate' };
const OLD_ITEM = {
  name: 'Agenda item name',
  presenters: /^Presenters$/i,
  duration: /^(Duration|Estimate) in minutes$/,
};

/**
 * Do `act` in a form that puts something after the entry `afterId`. If that
 * entry goes meanwhile, the page puts it after the nearest before it that
 * remains, passing over `movedId`, the entry that the form is moving.
 */
async function followingPlace(context, { afterId, movedId }, act) {
  const { link } = context;
  let after = afterId;
  link.onChange = (was, is) => {
    const remains = (entry) => is.agenda.some((other) => other.id === entry.id);
    const at = was.agenda.findIndex((entry) => entry.id === after);
    if (at === -1 || remains(was.agenda[at])) return;
    after = was.agenda.slice(0, at).findLast((entry) => entry.id !== movedId && remains(entry))?.id ?? null;
    context.instead = { afterId: after };
  };
  try {
    return await act();
  } finally {
    link.onChange = undefined;
  }
}

async function openForm(hands, link, kind, afterId) {
  if (afterId !== undefined) return pickFromRow(hands, link, afterId, `Add ${kind} below`);
  await hands.goTo('Agenda');
  if (kind === 'item') return hands.clickButton('Add item', agendaTab(hands));
  if (link.state.agenda.length === 0) return hands.clickButton('Add session', agendaTab(hands));
  return hands.pickFromMenu(hands.button('More ways to add', agendaTab(hands)), 'the ▾ menu', 'Add session');
}

/**
 * The form for something new, once it has opened, which phones have in a sheet
 * that says "the entry that a new agenda item or session will go below".
 */
async function newForm(hands, { link, person, check }, kind, afterId) {
  const title = kind === 'item' ? 'Add agenda item' : 'Add session';
  const sheet = hands.page.locator(`dialog.tcq-sheet[open][aria-label="${title}"]`);
  // In its place, it's a form with a name of its own.
  const form = sheet.locator('form').or(agendaTab(hands).locator(`form[aria-label="${title}" i]`));
  await hands.appears(form);
  const above = link.state.agenda.find(({ id }) => id === afterId);
  const says = above && (await sheetSays(hands, title));
  if (says !== undefined) {
    const note = squash(`Below “${formatted(above.name, person.zone)}”`);
    check('the sheet says that something new will go below something else', note, says);
  }
  return form;
}

/** The chance that somebody taps a button twice, as if it were an icon on a computer. */
const TAPS_TWICE = 0.2;

/** Press **Add**. "A second tap on **Add** while the dialog closes doesn't add a second entry". */
async function add(hands, form) {
  const isInSheet = await hands.page.locator('dialog.tcq-sheet[open]').isVisible();
  if (isInSheet && hands.random.chance(TAPS_TWICE)) {
    return hands.doubleClick(hands.button('Add', form), '“Add”');
  }
  return hands.clickButton('Add', form);
}

export const createItem = {
  async 'in the form'(hands, params, context) {
    await openForm(hands, context.link, 'item', params.afterId);
    await followingPlace(context, params, async () => {
      const form = await newForm(hands, context, 'item', params.afterId);
      await fillItem(hands, form, params, context, NEW_ITEM);
      await add(hands, form);
    });
  },
};

export const createSession = {
  async 'in the form'(hands, params, context) {
    const { name, capacity, afterId } = params;
    await openForm(hands, context.link, 'session', afterId);
    await followingPlace(context, params, async () => {
      const form = await newForm(hands, context, 'session', afterId);
      await hands.fill(form.getByPlaceholder('Session name'), name, 'the session’s name');
      await hands.fill(form.getByLabel('Capacity'), String(capacity), 'its capacity');
      await add(hands, form);
    });
  },
};

export const changeItem = {
  async 'from its menu'(hands, { id, ...changes }, context) {
    const { link } = context;
    await pickFromRow(hands, link, id, 'Edit');
    // Only what changes is sent, and another chair may already have given it the same estimate.
    const { durationMs } = link.state.agenda.find((entry) => entry.id === id) ?? {};
    const estimate = durationMs === undefined ? null : durationMs / 60_000;
    if (changes.duration === estimate) context.instead = { duration: undefined };
    const form = hands.editor('Edit agenda item', await agendaRow(hands, link, id));
    await fillItem(hands, form, changes, context, OLD_ITEM);
    await hands.clickButton('Save', form);
  },
};

export const changeSession = {
  async 'from its menu'(hands, { id, name, capacity }, { link }) {
    await pickFromRow(hands, link, id, 'Edit');
    const form = hands.editor('Edit session', await agendaRow(hands, link, id));
    if (name !== undefined) await hands.fill(form.getByLabel('Session name'), name, 'the session’s name');
    if (capacity !== undefined) {
      await hands.fill(form.getByLabel('Session capacity in minutes'), String(capacity), 'its capacity');
    }
    await hands.clickButton('Save', form);
  },
};

// --- Saved queues ---

/** What a chair may have pasted into a queue by mistake, the last of which is an entry that says too much. */
const NOT_ENTRIES = [
  'Whatever this is',
  '…and 3 more',
  'Topic - without a colon',
  'Note to self: ask about the tests first',
  `New Topic: ${'and '.repeat(400)}so on`,
];

/** The chance that they do. */
const MAKES_MISTAKE = 0.2;

/** The chance that they press Escape with the queue changed and not yet saved. */
const PRESSES_ESCAPE = 0.2;

/** The most of a line that isn't an entry that a page quotes. */
const MAX_QUOTED = 40;

/** An entry as a chair writes it: "An entry without an author is the chair's own." */
const asLine = ({ type, topic, asUsername }) =>
  `${ENTRY_TYPES[type]}: ${topic}${asUsername === undefined ? '' : ` (${asUsername})`}`;

/**
 * Try to save a queue, in `field`, with a line in it that isn't an entry, or
 * "whose topic is too long". It's refused: "the dialog says which line it is, and
 * why, quoting it, and selects it".
 */
async function saveMistake(hands, dialog, field, lines, { check }) {
  const mistake = hands.random.pick(NOT_ENTRIES);
  const at = hands.random.int(0, lines.length);
  await hands.fill(field, lines.toSpliced(at, 0, mistake).join('\n'), 'the queue');
  await hands.clickButton('Save', dialog);
  await hands.rest();
  const quoted = mistake.length > MAX_QUOTED ? `${mistake.slice(0, MAX_QUOTED - 1)}…` : mistake;
  const reason =
    (await dialog
      .getByRole('alert')
      .filter({ hasText: /^Line / })
      .textContent()) ?? '';
  const selected = await field.evaluate(({ value, selectionStart, selectionEnd }) =>
    value.slice(selectionStart, selectionEnd),
  );
  check(
    'a line that isn’t an entry was saved with a queue, or it wasn’t said which it is',
    { isNamed: true, isTooLong: mistake === NOT_ENTRIES.at(-1), selected: mistake },
    {
      isNamed: reason.startsWith(`Line ${at + 1} (“${quoted}”)`),
      isTooLong: /is too long/.test(reason),
      selected,
    },
  );
}

/**
 * Edit the queue that is saved with an agenda item, in its dialog, and do
 * `meanwhile`, given its field, before it's saved.
 */
const editQueue =
  (meanwhile) =>
  async (hands, { id, entries }, context) => {
    const { link, person, check } = context;
    const item = () => {
      const found = link.state.agenda.find((entry) => entry.id === id);
      if (!found || link.state.current.agendaItemId === id)
        throw new NotOffered('change the queue of an item that is gone');
      return found;
    };
    await hands.goTo('Agenda');
    await pickFromRow(hands, link, id, `${item().savedQueue ? 'Edit' : 'Add'} saved queue…`);
    const { name, savedQueue = [] } = item();
    const dialog = hands.dialog(/^(Add|Edit) saved queue$/);
    const field = dialog.getByLabel('Queue entries, 1 per line');
    await hands.appears(field);
    const opened = savedQueue.map((entry) => entryAsText(link.state, entry)).join('\n');
    // It may have gone again by the time that it's read, or another chair may have saved another.
    const starts = {
      with: await field.inputValue(),
      caret: await field.evaluate(({ selectionStart, selectionEnd }) => [selectionStart, selectionEnd]),
      title: await dialog.getAttribute('aria-label'),
      isFor: squash(await dialog.getByText(/^This becomes the queue when/).textContent()),
    };
    if ((item().savedQueue ?? savedQueue) === savedQueue) {
      const should = {
        with: opened,
        caret: [opened.length, opened.length],
        title: `${opened === '' ? 'Add' : 'Edit'} saved queue`,
        isFor: squash(`This becomes the queue when “${formatted(name, person.zone)}” starts.`),
      };
      check('the dialog for a saved queue started wrong', should, starts);
    }
    const lines = entries.map(asLine);
    if (hands.random.chance(MAKES_MISTAKE)) await saveMistake(hands, dialog, field, lines, context);
    // "Empty lines, and lines of only whitespace, are ignored".
    const spaced = lines.flatMap((line) => (hands.random.chance(0.1) ? [hands.random.pick(['', '  ']), line] : [line]));
    const text = spaced.join('\n');
    if ((await field.inputValue()) !== text) await hands.fill(field, text, 'the queue');
    if (text !== opened) await meanwhile?.(hands, field, text, context);
    // "If another chair saves a different queue for the item in the meantime, the dialog says that it has changed".
    const saved = (item().savedQueue ?? []).map((entry) => entryAsText(link.state, entry)).join('\n');
    const isWarned = await dialog.getByText(/^This queue has changed since you started/).isVisible();
    const isOvertaken = saved !== opened && saved !== text.trim();
    check('the page was wrong about whether another chair had saved another queue', isOvertaken, isWarned);
    if (hands.random.chance(0.3)) return hands.pressIn(field, 'Control+Enter', 'the queue');
    return hands.clickButton('Save', dialog);
  };

export const writeSavedQueue = {
  'in its dialog': editQueue(async (hands, field, text, { check }) => {
    if (!hands.random.chance(PRESSES_ESCAPE)) return;
    await hands.escape(', which does nothing once the queue has been changed');
    const kept = (await field.isVisible()) ? await field.inputValue() : 'no dialog';
    check('Escape discarded a queue that had been changed', text, kept);
  }),
  async 'in its dialog, with a look at another tab'(hands, params, context) {
    // So that there is another tab of the meeting to go Back to.
    await hands.goTo('Queue');
    await goBackFromQueue(hands, params, context);
  },
};

/** Go to the tab before this one by the browser's Back button. */
async function goBack(hands) {
  hands.steps.push('go Back');
  await hands.page.evaluate(() => globalThis.history.back());
  await hands.rest();
  await hands.untilStill();
}

/** "Going to another tab and back, as with the browser's Back button, keeps what was typed." */
const goBackFromQueue = editQueue(async (hands, field, text, { check }) => {
  await goBack(hands);
  check('a dialog of the Agenda tab stayed open over another tab', false, await field.isVisible());
  await hands.goTo('Agenda');
  // It goes for good with the item, or with the right to use it, as anything else that they were doing to it would.
  await hands.appears(field);
  check('what was typed in a saved queue was gone after a look at another tab', text, await field.inputValue());
});

/** How long a page may take to ask for an import, in real time. */
const ASKS_WITHIN_MS = 1_000;

/**
 * Runs in the page, and marks the boxes of the dialog that asks what to add from
 * an agenda with the `places` of their entries in the document. A row stays the
 * same element, wherever it goes as the meeting's agenda changes.
 */
function markBoxes(places) {
  const boxes = [...document.querySelectorAll('dialog[open][aria-label="Import agenda"] fieldset input')];
  for (const [i, box] of boxes.entries()) box.dataset.simulatedPlace = places[i];
}

/**
 * Choose what to add from the agenda that has just been read, in its dialog, and
 * have it added. Gives what the page should ask the server to add, if anything,
 * and whether it has been. Somebody who `looksAway` goes back to another tab in
 * the middle of it: "Switching tabs keeps […] what is ticked in an agenda being
 * imported".
 */
async function chooseImports(hands, { link, person, check, look, waitFor }, { picks, looksAway }) {
  const { reading } = link;
  if (!reading) throw new NotOffered('be asked what to add');
  const dialog = hands.dialog('Import agenda');
  await hands.appears(dialog);
  const agendaNow = () => link.state.agenda;
  await hands.page.evaluate(markBoxes, reading.rows(agendaNow()));
  for (const at of reading.toPress(picks, agendaNow())) {
    const box = dialog.locator(`[data-simulated-place="${at}"]`);
    await hands.choose(box, reading.entries[at].name, 'what to add', (found) => found.click());
    reading.press(at, agendaNow());
  }
  if (looksAway) {
    await goBack(hands);
    check('a dialog of the Agenda tab stayed open over another tab', false, await dialog.isVisible());
    await hands.goTo('Agenda');
    await hands.appears(dialog);
  }
  // What it says is checked with the rest of the page.
  await look();

  const cancel = async () => {
    if (hands.random.chance(0.5)) return hands.clickButton('Cancel', dialog);
    return hands.escape();
  };
  const add = dialog.getByRole('button', { name: /^Add\b/ });
  const isNothing = () => reading.chosen(agendaNow()).length === 0;
  if (!picks.cancelled && isNothing()) {
    const reason = await hands.pressUnavailable(add, '“Add”');
    if (isNothing()) check('nothing said that something has to be ticked', 'Tick what you want to add.', reason);
  }
  const isTooMuch = agendaNow().length + reading.chosen(agendaNow()).length > LIMITS.agenda;
  if (picks.cancelled || isNothing() || isTooMuch) {
    await cancel();
    link.reading = undefined;
    return {};
  }

  const asked = link.network.nextAsked();
  await hands.click(add, '“Add”');
  const request = await asked;
  const chosen = reading.chosen(agendaNow());
  const { status, body } = await waitFor(request.answered);
  await link.rest();
  await hands.untilStill();
  // Whoever stopped being a chair meanwhile lost it.
  if (!isChair(link.state, person.key)) return { chosen };
  const isAdded = status === 200;
  check('the dialog closed, or didn’t, as if something else had come of it', !isAdded, await dialog.isVisible());
  if (!isAdded && (await dialog.isVisible())) {
    // "If the server refuses it, the dialog says why above its buttons, and keeps what was ticked."
    if (body?.error) check('nothing said why it had been refused', true, await hands.canRead(body.error));
    await look();
    await cancel();
    link.reading = undefined;
  }
  return { chosen, isAdded };
}

/**
 * Have an agenda read by `start`, choose what to add from it, and put the form
 * away if that is nothing. `asks` is what the page should have asked for the
 * agenda with, and `slots` says whether it is to go into sessions with room for it.
 */
async function importing(hands, context, { asks, slots = () => false, ...choices }, start) {
  const { link, person, check, waitFor } = context;
  const asked = link.network.nextAsked();
  await start();
  const slotIntoSessions = slots();
  await link.rest();
  // The page may read a file first, or find something wrong by itself and ask for nothing.
  const request = await Promise.race([asked, setTimeout(ASKS_WITHIN_MS)]);
  const { status, body } = request ? await waitFor(request.answered) : {};
  await link.rest();
  const url = hands.page.getByLabel('Agenda markdown URL');
  const form = agendaTab(hands).locator('form').filter({ has: url });
  let isAdded = false;
  if (status === 200) {
    const typed = (await url.isVisible()) ? await url.inputValue() : undefined;
    const outcome = await chooseImports(hands, context, choices);
    isAdded = outcome.isAdded ?? false;
    context.expected = [asks];
    if (outcome.chosen) {
      const added = { entries: outcome.chosen, slotIntoSessions };
      context.expected.push([`POST ${partOf(link, 'import-agenda')}`, added]);
    }
    // "**Cancel** adds nothing. The URL form stays open with its URL, in case that was the wrong one."
    if (typed !== undefined && isChair(link.state, person.key)) {
      const left = (await url.isVisible()) ? await url.inputValue() : undefined;
      check('the address was gone, or stayed, as if something else had come of it', isAdded ? undefined : typed, left);
    }
  } else if (body?.error && isChair(link.state, person.key)) {
    check('nothing said why the agenda couldn’t be imported', true, await hands.canRead(body.error));
  }
  if (!isAdded && (await form.isVisible())) await hands.clickButton('Cancel', form);
}

/** Choose how to import: an empty agenda offers each way by itself, and otherwise they're in the menu. */
async function chooseImport(hands, { link }, direct, inMenu) {
  await hands.goTo('Agenda');
  if (link.state.agenda.length === 0) return hands.click(hands.button(direct, agendaTab(hands)), `“${direct}”`);
  return hands.pickFromMenu(hands.button('More ways to add', agendaTab(hands)), 'the ▾ menu', inMenu);
}

/** Import the agenda at an address, and look at another tab while choosing from it if somebody `looksAway`. */
const importFrom = (looksAway) =>
  async function (hands, { url, slots, picks }, context) {
    const { link } = context;
    const hasSessions = () => link.state.agenda.some(({ kind }) => kind === 'session');
    // So that there is another tab of the meeting to go Back to.
    if (looksAway) await hands.goTo('Queue');
    await chooseImport(hands, context, 'Import from URL', 'Import from URL…');
    await hands.fill(hands.page.getByLabel('Agenda markdown URL'), url, 'the address');
    if (slots) {
      await hands.click(hands.page.getByLabel(/^Slot into sessions/), 'the box for slotting').catch((error) => {
        // It's there only while there are sessions, and another chair may delete the last of them.
        if (!(error instanceof NotOffered) || hasSessions()) throw error;
      });
    }
    const asks = [`POST ${partOf(link, 'read-agenda')}`, { url }];
    const choices = { asks, picks, looksAway, slots: () => slots && hasSessions() };
    await importing(hands, context, choices, () => hands.clickButton('Import', agendaTab(hands)));
  };

export const importUrl = {
  'from its address': importFrom(false),
  'from its address, with a look at another tab': importFrom(true),
};

export const importFile = {
  async 'from a file'(hands, { source, picks }, context) {
    const chooser = await hands.causing('filechooser', () =>
      chooseImport(hands, context, 'Choose file', 'Import from file…'),
    );
    const file = { name: 'agenda.json', mimeType: 'application/json', buffer: Buffer.from(source) };
    const asks = [`POST ${partOf(context.link, 'read-agenda-file')}`, { source }];
    await importing(hands, context, { asks, picks }, () => chooser.setFiles(file));
  },
};

/** The run of items that the item `id` is in: what is `above` the 1st of them, or null, and the `last` of them. */
function runOf({ agenda }, id) {
  const at = agenda.findIndex((entry) => entry.id === id);
  const isSession = ({ kind }) => kind === 'session';
  const start = agenda.slice(0, at).findLastIndex(isSession);
  const next = agenda.findIndex((entry, i) => i > at && isSession(entry));
  // Above every session, "the agenda" is what it goes to the top or the bottom of.
  const last = agenda.at(start === -1 || next === -1 ? -1 : next - 1);
  return { name: start === -1 ? 'the agenda' : 'the session', above: agenda[start]?.id ?? null, last: last.id };
}

const onAgenda = ({ agenda }, id) => agenda.some((entry) => entry.id === id);

/** Whether a chair moving an entry chose **Next** for it, which only **Move to…** offers. */
const isNext = ({ currentAgendaItemId }) => currentAgendaItemId !== undefined;

export const placeEntry = {
  async 'to an end of its session'(hands, params, context) {
    const { id, afterId } = params;
    const { link } = context;
    const run = runOf(link.state, id);
    const isSession = link.state.agenda.some((entry) => entry.id === id && entry.kind === 'session');
    if (isNext(params) || isSession || ![run.above, run.last].includes(afterId))
      return placeEntry['with Move to…'](hands, params, context);
    const end = afterId === run.last ? 'bottom' : 'top';
    const before = link.sent.length;
    await pickFromRow(hands, link, id, `To the ${end} of ${run.name}`);
    await link.hasSent(before + 1);
    if (link.sent.length === before) return;
    const now = runOf(link.sentFrom, id);
    context.instead = { afterId: end === 'bottom' ? now.last : now.above };
  },
  async 'with Move to…'(hands, params, context) {
    const { id, afterId } = params;
    const { link, person, check } = context;
    await pickFromRow(hands, link, id, 'Move to…');
    const dialog = hands.page.getByRole('dialog').filter({ has: hands.page.getByLabel('Position') });
    const position = dialog.getByLabel('Position');
    await hands.appears(position);
    const labelOf = (after) => {
      if (after === null) return 'At the start';
      const entry = link.state.agenda.find((one) => one.id === after);
      const name = listed(formatted(entry.name, person.zone));
      return entry.kind === 'session' ? `After the session “${name}”` : `After “${name}”`;
    };
    // An item that could be the next has that to choose first, "which is chosen to begin with".
    const toBeNext = placeOfNext(link.state, id);
    const because = paused(link.state) ? 'when the meeting resumes' : 'which is current';
    const places = [null, ...link.state.agenda.map((entry) => entry.id).filter((one) => one !== id)];
    const radios = dialog.getByRole('radio');
    const should = {
      next: toBeNext === undefined ? undefined : squash(`Next ${labelOf(toBeNext)}, ${because}`),
      isNext: toBeNext !== undefined,
      places: places.map(labelOf).map(squash),
    };
    const hasNext = await radios.first().isVisible();
    const says = {
      next: hasNext ? squash(await dialog.locator('fieldset label').first().textContent()) : undefined,
      isNext: hasNext && (await radios.first().isChecked()),
      places: (await position.locator('option').allTextContents()).map(squash),
    };
    if (!onAgenda(link.state, id)) throw new NotOffered('move something that is gone');
    check('the dialog for moving something on the agenda is wrong', should, says);

    if (isNext(params)) {
      if (!hasNext) throw new NotOffered('make an item the next that can’t be any more');
      // Wherever that is by then: "If the meeting moves on while the dialog is open, **Next** follows it".
      link.onSend = () =>
        (context.instead = {
          afterId: placeOfNext(link.state, id),
          currentAgendaItemId: link.state.current.agendaItemId ?? null,
        });
      try {
        await hands.clickButton('Move', dialog);
        await hands.rest();
      } finally {
        link.onSend = undefined;
      }
      // "Once the item is no longer to come, only the list is left", with the place that the item has already.
      if (context.instead === undefined && placeOfNext(link.state, id) === undefined) {
        throw new NotOffered('make an item the next that is no longer to come');
      }
      return;
    }
    if (hasNext && hands.random.chance(0.3)) await hands.click(radios.nth(1), '“Somewhere else”');
    await hands.choose(position, afterId === null ? 'At the start' : 'the place', 'Position', async () => {
      // The places are listed in the order of the agenda, after "At the start",
      // and the agenda may have changed since the dialog opened.
      const others = link.state.agenda.filter((entry) => entry.id !== id);
      const index = afterId === null ? 0 : others.findIndex((entry) => entry.id === afterId) + 1;
      if (afterId !== null && index === 0) throw new NotOffered('choose a place that is gone');
      await position.selectOption({ index });
    });
    return followingPlace(context, { afterId, movedId: id }, () => hands.clickButton('Move', dialog));
  },
  async 'with the mouse'(hands, params, context) {
    const { id, afterId } = params;
    const { link } = context;
    if (isNext(params)) return placeEntry['with Move to…'](hands, params, context);
    await hands.goTo('Agenda');
    const ids = link.state.agenda.map((entry) => entry.id);
    const { target } = dropOn(ids, id, afterId);
    const [row, there] = [await agendaRow(hands, link, id), await agendaRow(hands, link, target)];
    // Phones have no handles to drag by.
    if (!(await hands.canSee(row, there, handleOf(row)))) return placeEntry['with Move to…'](hands, params, context);
    // A row lands wherever its middle is nearest to, which the edge of a tall one may not be.
    return hands.drag(handleOf(row), there, 'middle', 'the row');
  },
  async 'by the keyboard'(hands, params, context) {
    const { id, afterId } = params;
    const { link } = context;
    if (isNext(params)) return placeEntry['with Move to…'](hands, params, context);
    await hands.goTo('Agenda');
    const ids = link.state.agenda.map((entry) => entry.id);
    const from = ids.indexOf(id);
    const by = ids.filter((other) => other !== id).indexOf(afterId) + 1 - from;
    const handle = handleOf(await agendaRow(hands, link, id));
    // Nobody presses a key dozens of times, and phones have no handles.
    if (Math.abs(by) > MOST_PRESSES || !(await handle.isVisible())) {
      return placeEntry['with Move to…'](hands, params, context);
    }
    return hands.moveByKeys(handle, by, 'the row’s handle');
  },
};

export const deleteFromAgenda = {
  async 'from its menu'(hands, { id }, { link, person, check }) {
    // It "reads **Delete…** once the meeting has started, as it then asks for confirmation."
    if (link.state.current.startedAt === undefined) return pickFromRow(hands, link, id, 'Delete');
    const { kind } = link.state.agenda.find((entry) => entry.id === id) ?? {};
    const dialog = hands.dialog(kind === 'session' ? 'Delete session' : 'Delete agenda item');
    const open = async () => {
      await pickFromRow(hands, link, id, 'Delete…');
      await hands.appears(dialog);
      const entry = link.state.agenda.find((one) => one.id === id);
      if (!entry) throw new NotOffered('be asked about something that is gone');
      const asks = await dialog.locator('p').textContent();
      const names = squash(asks).includes(squash(`“${formatted(entry.name, person.zone)}”`));
      check('they were asked about something else than what they chose to delete', true, names);
    };
    await open();
    if (hands.random.chance(HESITATES)) {
      await hands.clickButton('Cancel', dialog);
      await open();
    }
    return hands.clickButton('Delete', dialog);
  },
};

/** What is wrong when an editor asks before saving over another chair's change, and there was none, or the reverse. */
const WRONG_TO_ASK = 'the page was wrong about whether they were about to save over another chair’s change to';

export const writeSection = (section) => ({
  async 'in its editor'(hands, params, context) {
    const { link } = context;
    const title = section === 'prologue' ? 'Prologue' : 'Epilogue';
    const text = params[section];
    const region = hands.page.getByRole('region', { name: `Agenda ${section}` });
    await hands.goTo('Agenda');
    if (link.state[section] && !text && hands.random.chance(0.5)) {
      await hands.pickFromMenu(hands.button(`${title} actions`, region), 'its ⋯', 'Delete…');
      return hands.clickButton('Delete', hands.page.getByRole('dialog', { name: `Delete ${title}` }));
    }
    if (link.state[section]) await hands.pickFromMenu(hands.button(`${title} actions`, region), 'its ⋯', 'Edit');
    else await hands.clickButton(`Add an agenda ${section}`, agendaTab(hands));
    // Whoever is about to undo what another chair has done meanwhile is told so, and asked first.
    const opened = link.state[section] ?? '';
    const typed = () => hands.typed.get(`the ${section}`)?.text ?? opened;
    let isOverwriting = false;
    const before = link.sent.length;
    const hasSaved = () => link.sent.slice(before).some(({ event }) => event.startsWith('agenda:set'));
    link.onChange = (was, is) => {
      if (was[section] !== is[section] && (is[section] ?? '') !== typed() && !hasSaved()) isOverwriting = true;
    };
    const form = hands.editor(title, region);
    try {
      await hands.fill(form.getByRole('textbox'), text, `the ${section}`);
      await hands.clickButton('Save', form);
      await hands.untilStill();
      const question = hands.dialog(`Overwrite ${title}`);
      const isAsked = await question.isVisible();
      // Dismissing the warning about it answers the question beforehand.
      const wasAnswered = hands.steps.includes('dismiss the message in the way');
      if (!wasAnswered) context.check(`${WRONG_TO_ASK} the ${section}`, isOverwriting, isAsked);
      if (isAsked) await hands.clickButton('Save anyway', question);
    } finally {
      link.onChange = undefined;
    }
  },
});

/**
 * The chance that a chair closes the dialog for starting or moving on and opens
 * it again, as when somebody has a last word.
 */
const THINKS_BETTER = 0.15;

/** The chance that they copy the queue that it would clear. */
const COPIES_FIRST = 0.3;

/** The chance that they look at putting the rest of an item off, without doing it. */
const CONSIDERS_CONTINUING = 0.2;

/** The chance that they choose another item to come next than they end up with. */
const CHANGES_MIND = 0.15;

/** How long a page may take to notice what time it is. */
const TELLS_TIME_WITHIN_MS = 17_000;

/** What the button that ends an item says. */
const CONFIRMS = /^(Advance|Conclude session|Conclude meeting)$/;

/**
 * What the button in the dock that opens the dialog for that says. Which of them
 * it is may change as somebody has the dock's menu open, as when another chair
 * adds a session below the current item, and it's the same button even so.
 */
const STEPS = /^(Next agenda item|Conclude session|Conclude meeting)$/;

const advancement = (hands) => hands.page.getByRole('dialog', { name: /confirm agenda advancement/i });
/** The field of that dialog, for which phones have a button in its place. */
const conclusionIn = (dialog) => dialog.getByRole('textbox', { name: /conclusion/i });
const conclusionButton = (dialog) => dialog.getByRole('button', { name: /^(Add a|Edit) conclusion$/ });
/** What phones show above that button of the conclusion that has been written. */
const conclusionShown = (dialog) => conclusionButton(dialog).locator('xpath=..').locator('p');

/** Which item is current, and since when. "The draft lasts until the item stops being current". */
const occasionOf = ({ current: { agendaItemId, agendaItemStartTime } }) => `${agendaItemId} ${agendaItemStartTime}`;

/**
 * What was last put in the dialog for moving on in this page, while the same item
 * has been current: the `text` of its conclusion, the `nextItemId` chosen to come
 * next, and the `sessionId` and `minutes` of its continuation. It goes with the
 * page, as the app's own does.
 */
const keepDraft = (hands, { state }, changes) =>
  hands.page.evaluate(
    ([occasion, more]) => {
      const key = Symbol.for('simulation.advancement');
      const kept = globalThis[key]?.occasion === occasion ? globalThis[key] : { occasion };
      globalThis[key] = { ...kept, ...more };
    },
    // What is no longer chosen has to get across as something.
    [occasionOf(state), Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value ?? null]))],
  );
async function keptDraft(hands, { state }) {
  const kept = await hands.page.evaluate(() => globalThis[Symbol.for('simulation.advancement')]);
  if (kept?.occasion !== occasionOf(state)) return {};
  return Object.fromEntries(Object.entries(kept).filter(([, value]) => value !== null));
}

/** Runs in the page, and reads the 1st step of the dialog for moving on, but for the conclusion. */
const readAdvancement = (dialog) => {
  const buttons = [...dialog.querySelectorAll('button')];
  const list = dialog.querySelector('dl select');
  // The list lies unseen over what is drawn as its button.
  const change = list && [...list.parentElement.childNodes].filter((node) => node !== list);
  const summary = dialog.querySelector('dl').cloneNode(true);
  summary.querySelector('select')?.parentElement.remove();
  const notices = [...dialog.querySelectorAll('p')];
  const closes = notices.findIndex(({ textContent }) =>
    /^This closes the .*The Log keeps its results\.$/s.test(textContent),
  );
  // Votes are drawn as emoji, and said in words.
  const said = (element) =>
    [...element.childNodes].filter((node) => node.ariaHidden !== 'true').map((node) => node.textContent);
  const labelOf = ({ parentElement, textContent }) =>
    parentElement.tagName === 'OPTGROUP' ? `${parentElement.label}: ${textContent}` : textContent;
  return {
    says: [dialog.querySelector('h2'), summary].map(({ textContent }) => textContent).join(' '),
    list: list
      ? {
          change: change.map(({ textContent }) => textContent).join(''),
          chosen: list.selectedOptions[0].textContent,
          options: [...list.options].map(labelOf),
        }
      : undefined,
    closes: closes === -1 ? undefined : [notices[closes].textContent, ...said(notices[closes + 1])].join(' '),
    clears: /This clears \d+ entr(y|ies) from the queue\./.exec(dialog.textContent)?.[0],
    mayContinue: buttons.some(({ textContent }) => textContent === 'Add continuation…'),
    confirm: buttons.at(-1).textContent,
  };
};

/** The same of the 2nd step, which adds a continuation. */
const readContinuation = (dialog) => {
  const texts = (selector) => [...dialog.querySelectorAll(selector)].map((element) => element.textContent);
  return {
    says: texts('h2, p:not([role=alert])').join(' '),
    sessions: texts('fieldset label'),
    chosen: [...dialog.querySelectorAll('input[type=radio]')].findIndex(({ checked }) => checked),
    estimate: dialog.querySelector('input[type=number]').value,
    confirm: dialog.querySelector('button[type=submit]').textContent,
  };
};

/** What somebody's page should say, for what is in a dialog of theirs. */
const showsTo = ({ link, person }) =>
  new Shows({ state: link.state, log: [], now: Date.now(), asOf: Date.now(), viewer: person.key, zone: person.zone });

/** The conclusion that the dialog should have: the one that was last written in it, or else the item's own. */
const conclusionNow = async (hands, { state }) =>
  (await keptDraft(hands, { state })).text ?? currentItem(state)?.conclusion ?? '';

/**
 * Check that `dialog` has `text` for its conclusion: in its field, or, on phones,
 * as "the first dialog […] shows the conclusion, cut short if it is long".
 */
async function checkConclusion(dialog, { check, person }, what, text) {
  const field = conclusionIn(dialog);
  if (await field.isVisible()) return check(what, text, await field.inputValue());
  const shown = conclusionShown(dialog);
  // What no conclusion can hold, such as a list, is drawn as one there until it's refused.
  return check(
    what,
    squash(formatted(text.replace(/^(\d+\.|-|#) /gm, ''), person.zone)),
    (await shown.isVisible()) ? squash(await shown.textContent()) : '',
  );
}

/** Check what the 1st step of `dialog` says, whatever has been chosen in it. */
async function checkAdvancement(hands, context, dialog) {
  const { link, check } = context;
  const { agendaItemId } = link.state.current;
  const should = showsTo(context).advancement({ ...(await keptDraft(hands, link)), ...link.lookedUnfinished });
  const says = await dialog.evaluate(readAdvancement);
  // It may have gone again by the time that it's read.
  if (link.state.current.agendaItemId !== agendaItemId) throw new NotOffered('end an item that is over');
  check('the dialog for moving on is wrong', should, says);
}

/**
 * Open the dialog that ends the item `expected`, and check what it says, and what
 * its box starts with: the conclusion that was last typed in it, with a note that
 * "says when the conclusion was last changed", or else the item's own, without any.
 */
async function openAdvancement(hands, context, expected) {
  const { link, check } = context;
  const dialog = advancement(hands);
  // Whatever an earlier one had offered went as it closed.
  link.lookedUnfinished = undefined;
  await hands.pressInDock(STEPS);
  // The dialog names the item that it would end. Another chair may have ended the one they meant before it opened.
  if (link.state.current.agendaItemId !== expected) throw new NotOffered('end an item that is over');
  await hands.appears(conclusionIn(dialog).or(conclusionButton(dialog)));
  await checkAdvancement(hands, context, dialog);
  const text = await conclusionNow(hands, link);
  const isDraft = text !== (currentItem(link.state)?.conclusion ?? '');
  await checkConclusion(dialog, context, 'the dialog for moving on started with the wrong conclusion', text);
  // A draft that says nothing has no note on phones, which show nothing of it either.
  const hasNote = isDraft && (text.trim() !== '' || (await conclusionIn(dialog).isVisible()));
  const says = await dialog.getByText(/^Draft kept from/).isVisible();
  if (link.state.current.agendaItemId !== expected) throw new NotOffered('end an item that is over');
  check('the dialog for moving on was wrong about whether its conclusion was a draft', hasNote, says);
  watchUnfinished(link, expected);
  return dialog;
}

/**
 * Keep track of whether the item `id` has looked unfinished since its dialog
 * opened, as of the time and as a page that has yet to notice the time would
 * have it. Its continuation is offered then, and "Once the button is there, it
 * stays until the dialog closes", even if the item stops looking unfinished.
 */
function watchUnfinished(link, id) {
  const seen = { surely: false, maybe: false };
  const note = (state) => {
    if (state?.current.agendaItemId !== id) return;
    seen.surely ||= looksUnfinished(state, Date.now() - TELLS_TIME_WITHIN_MS);
    seen.maybe ||= looksUnfinished(state, Date.now());
  };
  note(link.state);
  // What changes may make it look finished, so what was there just before counts.
  link.onChange = (was) => note(was);
  link.lookedUnfinished = seen;
}

/** Stop keeping track of the dialog that ends an item, once it is done with. */
function stopWatching(link) {
  link.onChange = undefined;
  link.lookedUnfinished = undefined;
}

/** How long a dialog takes no notice of taps for, once the sheet over it has closed. */
const UNCOVERED_MS = 500;

/**
 * Write the conclusion that ends an item: in `dialog`, or, on phones, in "a dialog
 * to write the conclusion in, above the keyboard", which its button opens.
 */
async function conclude(hands, context, dialog, text) {
  const { link, check, person } = context;
  const button = conclusionButton(dialog);
  if (!(await button.isVisible())) {
    await hands.fill(conclusionIn(dialog), text, 'the conclusion');
    return keepDraft(hands, link, { text });
  }
  const had = await conclusionNow(hands, link);
  await hands.click(button, '“Add a conclusion”, or “Edit conclusion”');
  const form = hands.page.locator('dialog.tcq-sheet[open][aria-label="Conclusion"] form');
  const field = form.getByLabel('Conclusion', { exact: true });
  await hands.appears(field);
  const item = currentItem(link.state);
  const note = squash(formatted(item?.name, person.zone));
  check('the sheet is wrong about whose conclusion it is', note, await sheetSays(hands, 'Conclusion'));
  check('the sheet started with another conclusion than the dialog has', had, await field.inputValue());
  await hands.fill(field, text, 'the conclusion');
  if (hands.random.chance(0.3)) await hands.pressIn(field, 'Control+Enter', 'the conclusion');
  else if (hands.random.chance(TAPS_TWICE)) await hands.doubleClick(hands.button('Save', form), '“Save”');
  else await hands.clickButton('Save', form);
  await hands.untilStill();
  // "The conclusion is recorded only once the chair confirms the step."
  await keepDraft(hands, link, { text });
  if (currentItem(link.state)?.id !== item?.id) throw new NotOffered('end an item that is over');
  // "A second tap on […] **Save** doesn't press, or close, the dialog that ends an agenda item underneath."
  check('the dialog for moving on went as its conclusion was saved', true, await dialog.isVisible());
  await checkConclusion(dialog, context, 'the dialog for moving on didn’t take the conclusion', text);
  // From here on, what they typed is there for the dialog to show.
  hands.typed.set('the conclusion', { control: conclusionShown(dialog), text, isText: false });
  return hands.pass(UNCOVERED_MS);
}

/**
 * Choose the item `id` to come next, or, if that is undefined, whatever the
 * agenda has next: an item, or at the end of a session, "End of session".
 */
async function chooseNext(hands, context, dialog, id) {
  const { link } = context;
  const item = link.state.agenda.find((entry) => entry.id === id);
  const value = () => id ?? (endsSession(link.state) ? '' : nextItem(link.state)?.id);
  await hands.choose(dialog.locator('dl select'), item?.name ?? 'what is next', 'what comes next', async (list) => {
    const isListed = value() === '' || itemsToCome(link.state).some((one) => one.id === value());
    if (!isListed) throw new NotOffered('choose an item that isn’t to come any more');
    await list.selectOption(value());
    // What the agenda has next is no choice of anybody's: it follows the agenda from then on.
    const isByAgenda = !endsSession(link.state) && nextItem(link.state)?.id === id;
    await keepDraft(hands, link, { nextItemId: isByAgenda ? undefined : id });
  });
  await hands.untilStill();
  return checkAdvancement(hands, context, dialog);
}

/** Have what is sent be judged by what was chosen to come next, and to continue, as the meeting is by then. */
function followChoices(context, kept, continuation) {
  const { link } = context;
  link.onSend = () => {
    const planned = showsTo(context).planned(kept.nextItemId);
    context.instead = { nextItemId: planned === link.state ? undefined : kept.nextItemId };
    if (!continuation) return;
    // It goes to the end of that session, wherever that is by then, or where it's suggested if the session has gone.
    const places = continuationPlaces(planned);
    const chosen = places.find(({ session }) => session && session.id === continuation.sessionId);
    const { afterId } = chosen ?? suggestedPlace(planned, places) ?? {};
    context.instead.continuation = { afterId, duration: continuation.duration };
  };
}

/** Turn to the step of the dialog for moving on that adds a continuation of the item, and check what it starts with. */
async function considerContinuing(hands, context, dialog) {
  const { link, check } = context;
  const { agendaItemId } = link.state.current;
  const add = hands.button('Add continuation…', dialog);
  // It comes once the page has noticed how late it is.
  if (!(await add.isVisible())) await hands.pass(TELLS_TIME_WITHIN_MS);
  await hands.click(add, '“Add continuation…”');
  await hands.appears(dialog.getByRole('heading', { name: 'Add continuation' }));
  const kept = await keptDraft(hands, link);
  const should = showsTo(context).continuationStep(kept);
  const says = await dialog.evaluate(readContinuation);
  if (link.state.current.agendaItemId !== agendaItemId) throw new NotOffered('continue an item that is over');
  check('the step for continuing an item later is wrong', should, says);
  await keepDraft(hands, link, { minutes: says.estimate });
}

/** Go back from that step to the 1st one, and check that the conclusion is still there. */
async function thinkBetterOfContinuing(hands, context, dialog) {
  await hands.clickButton('Back', dialog);
  await hands.appears(conclusionIn(dialog).or(conclusionButton(dialog)));
  const text = await conclusionNow(hands, context.link);
  await checkConclusion(
    dialog,
    context,
    'the conclusion wasn’t what it was before a look at continuing the item',
    text,
  );
}

/**
 * End the current item, and put the rest of it off for `duration` minutes, if
 * that is known, in the session `sessionId`, or, on an agenda without any, at the
 * end.
 */
async function continueLater(hands, context, dialog, { sessionId, duration }) {
  const { link } = context;
  await considerContinuing(hands, context, dialog);
  if (hands.random.chance(THINKS_BETTER)) {
    await thinkBetterOfContinuing(hands, context, dialog);
    await considerContinuing(hands, context, dialog);
  }
  // The box is on the other step, for now.
  hands.typed.delete('the conclusion');

  const kept = await keptDraft(hands, link);
  const planned = () => showsTo(context).planned(kept.nextItemId);
  let { sessionId: chosen } = kept;
  const suggested = suggestedPlace(planned(), continuationPlaces(planned()));
  // Whoever is content with what is suggested may leave it at that.
  const isSuggested = chosen === undefined && suggested?.session?.id === sessionId;
  if (sessionId !== undefined && (!isSuggested || hands.random.chance(0.3))) {
    await hands.choose(dialog.locator('fieldset'), 'the session', 'where it continues', async (sessions) => {
      const index = continuationPlaces(planned()).findIndex(({ session }) => session && session.id === sessionId);
      if (index === -1) throw new NotOffered('continue in a session that is gone');
      await sessions.getByRole('radio').nth(index).check();
    });
    chosen = sessionId;
    await keepDraft(hands, link, { sessionId });
  }
  const estimate = dialog.getByLabel('Estimate in minutes');
  const minutes = duration === undefined ? '' : String(duration);
  if ((await estimate.inputValue()) !== minutes) {
    await hands.fill(estimate, minutes, 'the estimate');
    await keepDraft(hands, link, { minutes });
  }

  followChoices(context, kept, { sessionId: chosen, duration });
  if (hands.random.chance(0.3)) await hands.pressIn(estimate, 'Control+Enter', 'the estimate');
  else await hands.click(dialog.getByRole('button', { name: CONFIRMS }), '“Advance”');
  return hands.rest();
}

export const advance = {
  async 'by its button'(hands, params, context) {
    const { link } = context;
    await hands.clearTheWay();
    const { state } = link;
    // "**Resume meeting** starts the next item at once, with no dialog, as there is no item to conclude".
    if (paused(state)) return hands.pressInDock(nextItem(state) ? 'Resume meeting' : 'Conclude meeting');
    if (!running(state) && !concluded(state)) return startMeeting(hands, context);
    const dialog = await openAdvancement(hands, context, params.currentAgendaItemId);
    try {
      return await advanceIn(hands, params, context, { dialog, state });
    } finally {
      link.onSend = undefined;
      stopWatching(link);
    }
  },
};

/**
 * Start the meeting from the dialog that **Start meeting** opens, having checked
 * what it says. They may close it first: "Closing the dialog in any other way
 * leaves the meeting unstarted."
 */
async function startMeeting(hands, context) {
  const { check } = context;
  const dialog = hands.dialog('Start meeting');
  const open = async () => {
    await hands.pressInDock('Start meeting');
    await hands.appears(dialog);
    const should = showsTo(context).starting;
    if (should === undefined) throw new NotOffered('start a meeting that has started, or has nothing to start on');
    const says = await dialog.evaluate((element) =>
      [...element.querySelectorAll('h2, dl, p:not(dl p)')].map(({ textContent }) => textContent).join(' '),
    );
    check('the dialog for starting the meeting is wrong', should, says);
  };
  await open();
  if (hands.random.chance(THINKS_BETTER)) {
    if (hands.random.chance(0.5)) await hands.clickButton('Cancel', dialog);
    else await hands.escape();
    await open();
  }
  await hands.clickButton('Start meeting', dialog);
  return hands.rest();
}

/** End the current item in its `dialog`, which has just opened, as `params` say, from what `state` was before. */
async function advanceIn(hands, params, context, { dialog, state }) {
  const { currentAgendaItemId, conclusion, continuation, nextItemId } = params;
  const { link } = context;
  const sessionId = continuation && sessionOf(withNext(state, nextItemId), continuation.afterId)?.id;
  if (hands.random.chance(THINKS_BETTER)) {
    await conclude(hands, context, dialog, 'Not yet.');
    if (hands.random.chance(0.5)) await hands.clickButton('Cancel', dialog);
    else await hands.escape();
    dialog = await openAdvancement(hands, context, currentAgendaItemId);
  }
  const copies = hands.random.chance(COPIES_FIRST);
  const copy = hands.button('Copy queue', dialog);
  if (copies && (await copy.isVisible())) {
    await hands.click(copy, '“Copy queue”');
    await checkCopiedQueue(hands, context);
  }

  // Whoever changes their mind about what comes next has another item chosen for a while.
  const toCome = itemsToCome(link.state);
  const hasList = endsSession(link.state) || toCome.length > 1;
  if (hasList && hands.random.chance(CHANGES_MIND))
    await chooseNext(hands, context, dialog, hands.random.pick(toCome).id);
  const { nextItemId: chosen } = await keptDraft(hands, link);
  if (chosen !== nextItemId) await chooseNext(hands, context, dialog, nextItemId);

  // Whoever has nothing to add leaves the item with the conclusion that it has.
  const own = state.agenda.find(({ id }) => id === currentAgendaItemId)?.conclusion ?? '';
  if (conclusion !== undefined || (await conclusionNow(hands, link)) !== own)
    await conclude(hands, context, dialog, conclusion ?? own);
  if (continuation) return continueLater(hands, context, dialog, { ...continuation, sessionId });
  const mayContinue = await hands.button('Add continuation…', dialog).isVisible();
  if (mayContinue && hands.random.chance(CONSIDERS_CONTINUING)) {
    await considerContinuing(hands, context, dialog);
    await thinkBetterOfContinuing(hands, context, dialog);
  }
  followChoices(context, await keptDraft(hands, link));
  const field = conclusionIn(dialog);
  if ((await field.isVisible()) && hands.random.chance(0.3))
    await hands.pressIn(field, 'Control+Enter', 'the conclusion');
  else await hands.click(dialog.getByRole('button', { name: CONFIRMS }), '“Advance”');
  return hands.rest();
}

export const concludeUnsupported = {
  // It's refused, and whoever tried it then cancels, as after any refusal.
  async 'in its box'(hands, { currentAgendaItemId, conclusion }, context) {
    await hands.clearTheWay();
    const dialog = await openAdvancement(hands, context, currentAgendaItemId);
    try {
      const { nextItemId } = await keptDraft(hands, context.link);
      if (nextItemId !== undefined) await chooseNext(hands, context, dialog);
      await conclude(hands, context, dialog, conclusion);
      await hands.click(dialog.getByRole('button', { name: CONFIRMS }), '“Advance”');
    } finally {
      stopWatching(context.link);
    }
  },
};

/** The section of the Log, once that is open, for the time that an item was current that ended with `finishedId`. */
async function logSection(hands, { link, person, seenLog }, finishedId) {
  await hands.goTo('Log');
  await hands.rest();
  // An item may have several sections, which are told apart by their places, the newest first until the meeting has
  // concluded. More may come above it while it's used, but its own ID stays the same.
  const { sections } = new Shows({ state: link.state, log: seenLog(), viewer: person.key });
  const isIt = ({ finished }) => finished?.id === finishedId;
  const listed = concluded(link.state) ? sections : sections.toReversed();
  const place = hands.page.locator('[data-contents-section^="log/"]').nth(listed.findIndex(isIt));
  return hands.page.locator(`[id="${await place.getAttribute('id')}"]`);
}

export const restoreFromLog = {
  // "Inside it, chairs have **Copy queue**, which copies it as it is listed, and **Restore queue**".
  async 'from the Log'(hands, { finishedId, entries }, context) {
    const { seenLog, check } = context;
    const section = await logSection(hands, context, finishedId);
    const list = section.locator('details');
    if (!(await list.evaluate((details) => details.open))) {
      await hands.click(list.locator('summary'), '“Remaining queue”');
    }
    if (hands.random.chance(COPIES_FIRST)) {
      await hands.clickButton('Copy queue', list);
      const { remainingQueue } = seenLog().find(({ id }) => id === finishedId);
      check('what was copied isn’t the queue that the item left behind', remainingQueue, await hands.clipboard());
    }
    const count = entries.length;
    context.onAccepted = async () => {
      const says = `${count} ${count === 1 ? 'entry was' : 'entries were'} added to the queue.`;
      check('nothing said how many entries had been added to the queue', true, await hands.canRead(says));
    };
    await hands.clickButton('Restore queue', list);
  },
};

export const correctConclusion = {
  async 'in the Log'(hands, { finishedId, conclusion }, context) {
    const { link, seenLog, check } = context;
    const latest = () => conclusionOf(seenLog(), finishedId);
    const section = await logSection(hands, context, finishedId);
    // Which it is may change as they reach for it, as another chair adds one or takes it away.
    const button = section.getByRole('button', { name: /^(Add|Edit) conclusion$/ });
    await hands.click(button, '“Add conclusion” or “Edit conclusion”');
    const opened = latest();
    link.correcting = finishedId;
    const form = hands.editor('Conclusion', section);
    const field = form.getByLabel('Conclusion', { exact: true });
    await hands.appears(field);
    const says = await sheetSays(hands, 'Conclusion');
    // It says "the agenda item whose conclusion it is", by its name, which the section's heading gives after its number.
    const heading = squash(await section.getByRole('heading').first().textContent());
    check('the sheet is wrong about whose conclusion it is', true, says === undefined || heading.includes(says));
    // "The editor closes if its user may no longer edit the conclusion", which they can't know beforehand.
    const mayStill = () => mayCorrect(link.state, context.person.key, latest().started);
    // What is saved replaces whatever the page has by then.
    link.onSend = () => (context.instead = { latestId: latest().latestId });
    try {
      await hands.fill(field, conclusion, 'the conclusion');
      await hands.rest();
      // It "says who changed it and what their version says".
      const isOvertaken = latest().latestId !== opened.latestId && (latest().text ?? '') !== conclusion;
      if (!mayStill()) throw new NotOffered('correct a conclusion that isn’t theirs to any more');
      const isWarned = await form.getByRole('alert').isVisible();
      check('the page was wrong about whether another chair had changed the conclusion', isOvertaken, isWarned);
      if (hands.random.chance(0.3)) await hands.pressIn(field, 'Control+Enter', 'the conclusion');
      else await hands.clickButton('Save', form);
      await hands.rest();
    } finally {
      link.onSend = undefined;
      link.correcting = undefined;
    }
  },
};

// --- The meeting ---

/** Follow a link to a section of the Log, or of the user guide, which has to come into view. */
async function followLink(hands, link, what, { check }) {
  const href = await link.getAttribute('href');
  const id = href.slice(1);
  // A list of links may have gained one above it by the time that it's clicked.
  await hands.click(hands.page.locator(`a[href="${href}"]`).filter({ visible: true }).first(), what);
  const section = hands.page.locator(`[id="${id}"]`);
  await hands.appears(section);
  await hands.untilStill();
  const { isInView, hasFocus } = await section.evaluate((element) => {
    const { top, bottom } = element.getBoundingClientRect();
    return { isInView: top < globalThis.innerHeight && bottom > 0, hasFocus: element.contains(document.activeElement) };
  });
  check(`${what} didn’t bring its section into view`, true, isInView);
  if (/^(log|agenda)\//.test(id)) check(`${what} didn’t move the focus to its section`, true, hasFocus);
  // Where there's room for a list of what is in the tab.
  const listed = hands.page.getByRole('navigation', { name: 'Contents' }).locator(`a[href="#${id}"]`);
  if (!(await listed.isVisible())) return;
  check(`${what} didn’t mark the section that it leads to`, 'location', await listed.getAttribute('aria-current'));
}

export const turnToTab = {
  'by its name or its key': (hands, { tab }) => hands.goTo(tab),
  async 'and go to a section of it'(hands, { tab }, context) {
    if (tab === 'Log' && hands.random.chance(0.5)) {
      await hands.goTo('Agenda');
      const links = agendaTab(hands).getByRole('link', { name: /^Log of / });
      const count = await links.count();
      if (count > 0) return followLink(hands, links.nth(hands.random.int(0, count - 1)), 'a “Log →” link', context);
    }
    await hands.goTo(tab);
    // Every tab but Queue lists what is in it, where there's room, if there are several parts to it. Where there
    // isn't, the Log has a button that "opens it in a dialog".
    const dialog = hands.dialog('Contents');
    const button = hands.page.getByRole('button', { name: 'Contents', exact: true });
    const isBehind = tab === 'Log' && (await button.isVisible());
    if (isBehind) {
      await hands.click(button, '“Contents”');
      await hands.appears(dialog);
    }
    const links = hands.page.getByRole('navigation', { name: 'Contents' }).getByRole('link');
    const count = await links.count();
    if (count === 0) return undefined;
    await followLink(hands, links.nth(hands.random.int(0, count - 1)), 'a link in the contents', context);
    // "Following a link closes the dialog".
    if (isBehind) context.check('following a link in the contents didn’t close them', false, await dialog.isVisible());
    return undefined;
  },
};

export const renameMeeting = {
  async 'from its title'(hands, { title }) {
    await hands.clearTheWay();
    await hands.click(hands.page.getByRole('button', { name: /, rename meeting$/ }), 'the meeting’s title');
    const dialog = hands.page.getByRole('dialog', { name: 'Rename meeting' });
    await hands.fill(dialog.getByLabel('Meeting title'), title, 'the title');
    await hands.clickButton('Save', dialog);
  },
};

const manageChairs = async (hands) => {
  await hands.goTo('Agenda');
  await hands.clickButton('Manage chairs');
  return hands.page.getByRole('dialog', { name: 'Chairs' });
};

export const appointChair = {
  async 'in Manage'(hands, { user }, context) {
    const dialog = await manageChairs(hands);
    await namePerson(hands, dialog.getByLabel('Add a chair'), user, context);
    await hands.clickButton('Done', dialog);
  },
};

export const dropChair = {
  async 'in Manage'(hands, { provider, accountId }, { directory, link }) {
    const key = `${provider}:${accountId}`;
    const dialog = await manageChairs(hands);
    // Their provider may have a newer name for them than the meeting does.
    const { handle, name } = { ...directory.get(key), ...link.state.users[key] };
    await hands.clickButton(`Remove chair ${handle ?? name}`, dialog);
    await hands.clickButton('Remove', dialog);
    await hands.clickButton('Done', dialog);
  },
};
