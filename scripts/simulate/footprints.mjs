// What may change on somebody's page while they do nothing. Other people's
// actions show up in what the page says of the meeting, which `shows.mjs`
// covers. What is the page's own, such as its open forms and what has been typed
// in them, the focus, and the scroll positions, is for its owner alone to change,
// apart from the causes listed here. Each gives the PRD's reason for it.
//
// A change with no cause here is a side effect. Either it's a bug, or the PRD
// allows it, and then it belongs in this list with the sentence that says so.
// A cause excuses only what it's about. Where the PRD says that something closes
// or opens, rather than that it may, not doing so is as much of a bug.

import { isDeepStrictEqual } from 'node:util';
import { formatted, squash, titleOf } from './observe/shows.mjs';
import {
  ADDABLE,
  DEFAULT_TEXT,
  ENTRY_TYPES,
  POINT_OF_ORDER,
  endsSession,
  isChair,
  itemsToCome,
  mayMove,
  nextItem,
  running,
  started,
} from './room.mjs';

/** The least time that a message which nobody dismisses stays, as it was first seen up to a look after it came. */
const MESSAGE_STAYS_MS = 1_500;

/** How far, in px, what is in view may move without losing anybody their place: less than a line of text. */
const SCROLL_TOLERANCE = 12;

const inQueue = (state, id) => state.queue.entries[id] !== undefined;
/** The entry `id`, whether it's in the queue or has become the turn of whoever is speaking, or the point of order. */
const entryOf = ({ queue, current, pointsOfOrder = [] }, id) =>
  queue.entries[id] ??
  (current.speaker?.id === id ? current.speaker : undefined) ??
  pointsOfOrder.find((point) => point.id === id);
/** Whether `viewer` may change the topic of the entry `id`, or delete it while it's in the queue. */
const mayChange = (state, viewer, id) =>
  entryOf(state, id) !== undefined && (isChair(state, viewer) || entryOf(state, id).userId === viewer);
const mayDelete = ({ is, viewer }, id) => inQueue(is, id) && mayChange(is, viewer, id);
const onAgenda = (state, id) => state.agenda.some((entry) => entry.id === id);
/** Whether an entry of the agenda has been deleted that was open for editing. */
const isEditedEntryGone = ({ was, is, before }) =>
  before.editedPlaces.some((place) => was.agenda[place] && !onAgenda(is, was.agenda[place].id));
/** Whether an entry of the agenda, or of the queue, says something else than it did. */
const isEntryRenamed = ({ was, is }) =>
  was.agenda.some(({ id, name }) => is.agenda.some((entry) => entry.id === id && entry.name !== name)) ||
  Object.values(was.queue.entries).some(
    (entry) => inQueue(is, entry.id) && titleOf(is.queue.entries[entry.id]) !== titleOf(entry),
  );

/** Every place in the agenda where an entry could be moved to, in order, as a dialog for that calls them. */
const placesOnAgenda = ({ agenda }) => ['', ...agenda.map(({ id }) => id)];

/** The same for the queue, where the places are at the top of each group, and after each entry. */
const placesInQueue = ({ queue: { orderedIds, entries } }) =>
  orderedIds.flatMap((id, i) => {
    const { type } = entries[id];
    return entries[orderedIds[i - 1]]?.type === type ? [id] : [`header:${type}:0`, id];
  });

/**
 * Whether the place chosen in a dialog for moving an entry, which `was` one that
 * has gone, `is` now the nearest before that which remains. That may be after
 * the very entry that is being moved, which is passed over.
 */
function isNearestLeft({ field, was: before, is: after }, { was, is, viewer }) {
  const places = [placesOnAgenda, placesInQueue].find((placesOf) => placesOf(was).includes(before));
  if (!IN_MOVE_DIALOG.test(field) || !places) return false;
  const now = places(is);
  const left = places(was).slice(0, places(was).indexOf(before));
  if (
    !now.includes(before) &&
    left
      .filter((place) => now.includes(place))
      .slice(-2)
      .includes(after)
  )
    return true;
  // "or the first if none does", which for a participant is as far up as they may move it.
  if (places === placesOnAgenda) return false;
  const follows = is.queue.entries[now[now.indexOf(after) + 1]];
  return now.includes(after) && (now.indexOf(after) === 0 || (!isChair(is, viewer) && follows?.userId === viewer));
}
/** What is named after an entry, where there are as many of them as there were. */
const NAMED_AFTER_ENTRY = {
  menus: (name, { before, after }) => /^Actions for\b/.test(name) && after.menus.length === before.menus.length,
  dialogs: (name, { before, after }) => name.startsWith('Move ') && after.dialogs.length === before.dialogs.length,
};
const IN_MOVE_DIALOG = /“(Position|Where to)” in Move /;
/** Whether it's the choice between making an item of the agenda the next and moving it somewhere else. */
const isWhereTo = ({ field }) => /“Where to” in Move /.test(field);
/** Whether the page has the same place chosen in a dialog for moving an entry, whatever the entry is called. */
const isInRenamedDialog = ({ field, value }, { fields }) =>
  IN_MOVE_DIALOG.test(field) && fields.some((other) => IN_MOVE_DIALOG.test(other.field) && other.value === value);
const IN_POLL_SETUP = / in (Create|Request) poll$/;
/** Whether the page has the same field, with the same in it, in either form for setting a poll up. */
const isInOtherPollSetup = ({ field, value }, { fields }) =>
  IN_POLL_SETUP.test(field) &&
  fields.some(
    (other) =>
      IN_POLL_SETUP.test(other.field) &&
      other.field.replace(IN_POLL_SETUP, '') === field.replace(IN_POLL_SETUP, '') &&
      other.value === value,
  );
const IN_ENTRY = / in ([0-9a-f-]{36})$/;
/** The entry whose topic a field is for, or the point of order whose reason it is, if it's for either. */
const entryEdited = ({ field }) => IN_ENTRY.exec(field)?.[1];
/** What phones call the sheet that an entry or a point of order is written in. */
const isSheet = (name) => Object.values(ADDABLE).includes(name);
/** The same for what only chairs write, on the agenda. */
const isChairsSheet = (name) => /^((Add|Edit) (agenda item|session)|Prologue|Epilogue)$/.test(name);
/** The sheet for something that is on the agenda already. */
const isSheetForEntry = (name) => /^Edit (agenda item|session)$/.test(name);
const isForSavedQueue = (name) => /^(Add|Edit) saved queue$/.test(name);
/** Which dialog or sheet a field is in, if it's in one. Only one for moving something has what that is called in its own name. */
const dialogOf = ({ field }) => / in (Move “.*”|[^“”]*)$/.exec(field)?.[1];
const ADVANCEMENT = 'Confirm agenda advancement';
const isInAdvancement = (one) => dialogOf(one) === ADVANCEMENT;
/** The sheet that phones have over that dialog, "to write the conclusion in", or a field in it. */
const isOverAdvancement = (name, { before }) => name === 'Conclusion' && before.dialogs.includes(ADVANCEMENT);
const isConclusionInAdvancement = (one) => isInAdvancement(one) && /“Conclusion/.test(one.field);
/** What the current item concluded when it was last discussed, if it was before, as it now stands. */
const storedConclusion = ({ agenda, current }) =>
  agenda.find(({ id }) => id === current.agendaItemId)?.conclusion ?? '';
/** The list of what comes next in it, which has the ID of an item, or nothing for the end of the session. */
const isWhatComesNext = ({ field }) => /“what comes next”/.test(field);
const nextByAgenda = (state) => (endsSession(state) ? '' : (nextItem(state)?.id ?? ''));
/** Whether that list still follows the agenda, or does again now that what was chosen can't come next any more. */
const followsAgenda = (one, { was, is }) =>
  isWhatComesNext(one) &&
  one.is === nextByAgenda(is) &&
  (one.was === nextByAgenda(was) || !itemsToCome(is).some(({ id }) => id === one.was));
/** The session that the rest of an item would continue in, in that dialog. */
const isChoiceOfSession = ({ field }) => field.startsWith('choice of “Session”');
/** Whether what `before` had open in a sheet, for its author to write, is neither in the meeting any more, nor ever coming back to it. */
const isSheetOver = (name, { is, viewer, before }) =>
  name === before.sheet?.name &&
  before.sheet.id !== undefined &&
  (entryOf(is, before.sheet.id) === undefined || !mayChange(is, viewer, before.sheet.id));
const DELETE_DIALOG = 'Delete queue entry';
const DELETES_FROM_AGENDA = /^Delete (agenda item|session)$/;
/** Whether an entry of the agenda that was about to be deleted can't be any more. */
const isSpared = ({ is, viewer }, id) => !onAgenda(is, id) || is.current.agendaItemId === id || !isChair(is, viewer);
/** How long the results of a poll that has closed stay, and how late a page may be to put them away. */
const RESULTS_STAY_MS = 8_000;
const RESULTS_LATE_MS = 1_500;
const isPollSetup = (name) => /^(Create|Request) poll$/.test(name);
const request = (state, viewer) => (state.pollRequests ?? []).find(({ requesterId }) => requesterId === viewer);

/** Whether somebody stopped being a chair. */
const isDeposed = ({ was, is, viewer }) => isChair(was, viewer) && !isChair(is, viewer);
/** Whether a dialog is for moving an entry of the queue that the viewer may still move. */
const isForOwnMove = (name, { was, is, viewer, zone }) =>
  Object.values(was.queue.entries).some(
    (entry) => isMoving(name, titleOf(entry, zone)) && mayMove(is, viewer, entry.id),
  );
/** The dialogs that the PRD says close with that. Admins may still manage the chairs. */
const closesWithChair = (name, around) =>
  /^(Rename meeting|(Overwrite|Delete) (Pro|Epi)logue)$/.test(name) ||
  DELETES_FROM_AGENDA.test(name) ||
  isForSavedQueue(name) ||
  isChairsSheet(name) ||
  (name.startsWith('Move ') && !isForOwnMove(name, around)) ||
  (name === 'Chairs' && !around.isAdmin);
/** Those that only chairs have a use for, beyond these. */
const isOnlyForChairs = (name) =>
  /^(Start meeting|Confirm agenda advancement|Review poll request|Chairs|Import agenda)$/.test(name);
/** Whether a field is in a form on the Agenda tab, in which only chairs have any. */
const isInAgendaForm = ({ field }) => / in Agenda( (pro|epi)logue)?$/.test(field);
/** Whether it's in a form on the Log tab, or in a sheet over it, where conclusions are corrected. */
const isInLogForm = ({ field }) => /“Conclusion” in (log|Conclusion$)/.test(field);
/** Whether the menu that is open is for something that the viewer may still do. */
const isOwnMenu = (name, { is, viewer, before }) =>
  name === null || name === 'Saved topics' || is.queue.entries[before.menuEntry]?.userId === viewer;

/** The sections whose text has changed while `before` had an editor open for them, to something that isn't in it. */
const overwritten = ({ was, is, before }) =>
  ['prologue', 'epilogue'].filter((section) => {
    const places = [` in Agenda ${section}`, section === 'prologue' ? ' in Prologue' : ' in Epilogue'];
    const editor = before.fields.find(({ field }) => places.some((place) => field.endsWith(place)));
    return editor && (was[section] ?? '') !== (is[section] ?? '') && editor.value !== (is[section] ?? '');
  });

const hasSession = ({ agenda }) => agenda.some(({ kind }) => kind === 'session');
/** Whether a field is the box for slotting an import into the agenda's sessions. */
const isForSlotting = ({ field }) => /“Slot into sessions/.test(field);
/** Whether a message says that the queue has been copied from the dialog for advancing the agenda, whose button it goes with. */
const isCopiedFromAdvancement = (text, { before }) => text === 'Copied' && before.dialogs.includes(ADVANCEMENT);

/** Whether the page has the same field, with the same in it, in a phone's sheet for an entry of another type. */
const isInOtherSheet = (one, { fields }) =>
  isSheet(dialogOf(one)) && fields.some((other) => isSheet(dialogOf(other)) && other.value === one.value);

/** Whether there is anything else on the agenda than there was, or in another order, or by another name. */
const isAgendaChanged = ({ was, is }) =>
  !isDeepStrictEqual(...[was, is].map(({ agenda }) => agenda.map(({ id, name }) => [id, name])));

/**
 * Each cause says what it may take away (`loses`), bring (`gains`), or change
 * (`changes`), by kind, as a test of what it was, given `{ was, is, viewer,
 * isAdmin, hasRead, isCorrecting, mayCorrect, zone, ageOf, deleting,
 * deletingFromAgenda, savingQueueFor, before, after }`: the meeting
 * as the page had it then and has it now, whose page it is, whether an agenda has
 * just been read for them to import, whether they are correcting a conclusion, and
 * whether they may, given the meeting, where they are, how long ago each message
 * was first seen, the entries that they may be about to delete, or to save a queue
 * with, and the page itself. What it has
 * to take away is in `closes`, and what it has to bring, as a list of what that is,
 * in `opens`.
 *
 * The focus may go elsewhere if it `movesFocus` and what had it has gone, or if it
 * `takesFocus` whatever had it, but never nowhere: "Keyboard focus isn't dropped
 * when the control that has it goes away in the course of running a meeting."
 */
const CAUSES = [
  {
    // Elsewhere, it's a card, which takes nothing away: "Opening it doesn't interrupt whatever they are doing".
    prd: 'On phones and in presentation mode, the poll is a dialog instead',
    when: opensAsDialog,
    gains: { dialogs: (name) => name === 'Active poll' },
    opens: { dialogs: () => [/^Active poll$/] },
    // A dialog that opens over a menu closes it, as a click outside it would.
    loses: { menus: () => true },
    movesFocus: true,
  },
  {
    prd: 'Edits to the text commit on blur […] if the user leaves the row without typing anything, it is removed.',
    // A poll that opens over the preferences takes the focus out of the row.
    when: opensAsDialog,
    loses: {
      fields: ({ field, value }) =>
        field.includes('Saved topic type') || (field.includes('Saved topic text') && value === ''),
    },
    changes: { stored: (key, { before, after }) => hasWhatWasTyped(key, before, after) },
  },
  {
    // Whether it stays for as long as it should is checked by `pollMoved`.
    prd: 'The poll stays open for everyone who had it open, so that they can see how it ended. It is marked as closed',
    // It may have started, too, since they last looked.
    when: ({ was, is, closedPoll }) =>
      (was.poll && is.poll?.startTime !== was.poll.startTime) || (closedPoll !== null && !is.poll),
    loses: { dialogs: (name) => name === 'Active poll' },
    // Another may have opened in its place.
    closes: { dialogs: (name, { is }) => name === 'Active poll' && !is.poll },
    gains: { dialogs: (name, { is }) => name === 'Closed poll' && !is.poll },
    movesFocus: true,
  },
  {
    prd: 'A closed poll goes by itself after 8 seconds',
    when: ({ before, after }) => before.closedPoll !== undefined && after.closedPoll === undefined,
    loses: { dialogs: (name) => name === 'Closed poll' },
    movesFocus: true,
  },
  {
    prd: 'If the item ending stops being current […] the dialog closes, along with the one that the conclusion is written in on phones, discarding the conclusion typed into either',
    when: ({ was, is }) => was.current.agendaItemId !== is.current.agendaItemId,
    loses: {
      fields: (one, around) => isInAdvancement(one) || isOverAdvancement(dialogOf(one), around),
      messages: isCopiedFromAdvancement,
    },
    closes: { dialogs: (name, around) => name === ADVANCEMENT || isOverAdvancement(name, around) },
    movesFocus: true,
  },
  {
    prd: 'If another chair starts the meeting first, or the agenda is left without an item to start on, the dialog closes.',
    when: ({ was, is }) => !started(was) && (started(is) || nextItem(is) === undefined),
    closes: { dialogs: (name) => name === 'Start meeting' },
    movesFocus: true,
  },
  {
    prd: 'The next session is suggested, or the item’s own if there is no later one, and the choice goes back to that suggestion if the session chosen is deleted.',
    when: isAgendaChanged,
    changes: { fields: ({ field }) => isChoiceOfSession({ field }) },
  },
  {
    prd: 'If other chairs’ changes to the agenda leave nowhere to put the continuation, the dialog goes back to the first step and stays there.',
    when: isAgendaChanged,
    loses: { fields: isInAdvancement },
    gains: { fields: isInAdvancement },
    movesFocus: true,
  },
  {
    prd: 'While the dialog is open, the list follows changes to the agenda. If the item chosen is deleted, or is no longer to come because another chair has moved it, the choice goes back to what the agenda has next.',
    when: isAgendaChanged,
    changes: { fields: followsAgenda },
    // With only 1 item to come, "there is nothing to choose from, so the dialog just names it".
    loses: { fields: isWhatComesNext },
    gains: { fields: isWhatComesNext },
    movesFocus: true,
  },
  {
    prd: 'If that conclusion is then corrected in the Log, the field follows it until the chair changes the text.',
    when: ({ was, is }) => storedConclusion(was) !== storedConclusion(is),
    changes: {
      fields: (one, { was, is }) =>
        isConclusionInAdvancement(one) && one.was === storedConclusion(was) && one.is === storedConclusion(is),
    },
  },
  {
    prd: 'If the meeting moves on while the dialog is open, **Next** follows it, and once the item is no longer to come, only the list is left.',
    when: (around) =>
      isAgendaChanged(around) ||
      !isDeepStrictEqual(...[around.was, around.is].map(({ current }) => [current.agendaItemId, current.paused])),
    loses: { fields: isWhereTo },
    gains: { fields: isWhereTo },
    // The list is what is left to choose from, even if the item is soon to come again.
    changes: { fields: (one) => isWhereTo(one) && one.is === 'Somewhere else' },
    movesFocus: true,
  },
  {
    prd: 'If entries remain in the queue, a warning says how many this clears, beside a Copy queue button',
    when: ({ was, is }) => was.queue.orderedIds.length > 0 && is.queue.orderedIds.length === 0,
    loses: { messages: isCopiedFromAdvancement },
  },
  {
    prd: 'While the agenda has a session, the URL form also offers a Slot into sessions with time free checkbox.',
    when: ({ was, is }) => hasSession(was) !== hasSession(is),
    gains: { fields: isForSlotting },
    closes: { fields: (one, { is }) => isForSlotting(one) && !hasSession(is) },
    movesFocus: true,
  },
  {
    prd: 'If the request is removed while open, the form closes.',
    when: ({ was, is, viewer }) =>
      (was.pollRequests ?? []).some(({ requesterId }) => !request(is, requesterId)) ||
      isChair(was, viewer) !== isChair(is, viewer),
    loses: {
      dialogs: (name) => /poll request$/.test(name),
      fields: ({ field }) => / in (Review|Edit) poll request$/.test(field),
    },
    // Whose request it's about isn't in its name, so this is only for when there are none.
    closes: { dialogs: (name, { is }) => /poll request$/.test(name) && !is.pollRequests?.length },
    movesFocus: true,
  },
  {
    prd: 'Someone who stops being a chair loses any of these forms they have open, along with the forms for editing items and sessions, the **Move to…** dialog, the saved queue, prologue, and epilogue editors, and the editor of anybody else’s queue entry.',
    when: isDeposed,
    loses: {
      // A phone has the form for somebody else's entry in a sheet.
      dialogs: (name, around) =>
        isOnlyForChairs(name) ||
        isOverAdvancement(name, around) ||
        (isSheet(name) && around.before.sheet.id === undefined),
      menus: (name, around) => !isOwnMenu(name, around),
      fields({ field }, around) {
        const id = entryEdited({ field });
        if (id !== undefined) return !mayChange(around.is, around.viewer, id);
        const dialog = dialogOf({ field });
        if (dialog === undefined) return false;
        // The other form on the Queue tab is the box for restoring a queue.
        return (
          dialog === 'Queue' ||
          isSheet(dialog) ||
          isOnlyForChairs(dialog) ||
          isOverAdvancement(dialog, around) ||
          closesWithChair(dialog, around)
        );
      },
      // What says that the queue has been copied goes with the button for it, and a warning with the form that it's about.
      messages: (text) => /Copied$|^Another chair has changed/.test(text),
    },
    closes: { dialogs: closesWithChair, fields: isInAgendaForm },
    movesFocus: true,
  },
  {
    prd: 'The editor closes if its user may no longer edit the conclusion, having stopped being a chair or a presenter of the item.',
    when: ({ was, is, isCorrecting, mayCorrect }) => isCorrecting && mayCorrect(was) && !mayCorrect(is),
    closes: { fields: isInLogForm, dialogs: (name) => name === 'Conclusion' },
    movesFocus: true,
  },
  {
    prd: 'Someone who stops being a chair or admin while the dialog is open loses it.',
    when: ({ isAdmin, wasAdmin }) => wasAdmin && !isAdmin,
    loses: { dialogs: (name) => name === 'Chairs' },
    movesFocus: true,
  },
  {
    // A chair that somebody else removes takes their row of the Chairs dialog with them, and the buttons in it.
    prd: 'Keyboard focus isn’t dropped when the control that has it goes away in the course of running a meeting.',
    when: ({ was, is }) => was.chairIds.some((key) => !is.chairIds.includes(key)),
    movesFocus: true,
  },
  {
    // For somebody who has it open, it goes on as the one that they may still use.
    prd: 'It opens the same setup form (topic, options, selection mode, same validation) with the heading "Request poll"',
    when: ({ was, is, viewer }) => isChair(was, viewer) !== isChair(is, viewer),
    gains: {
      dialogs: (name, { before }) => isPollSetup(name) && before.dialogs.some(isPollSetup),
      fields: (one, { before }) => isInOtherPollSetup(one, before),
    },
    loses: {
      dialogs: isPollSetup,
      // With everything that has been filled in.
      fields: (one, { after }) => isInOtherPollSetup(one, after),
    },
  },
  {
    prd: 'Most toasts are transient and auto-dismiss after a few seconds',
    when: () => true,
    // "The edit-conflict warning is the exception".
    loses: {
      messages: (text, { ageOf }) => ageOf(text) >= MESSAGE_STAYS_MS && !/^Another chair has changed/.test(text),
    },
  },
  {
    prd: 'It goes early once the speaker or agenda item changes, so it only ever offers to undo what is on screen.',
    when: ({ was, is }) =>
      was.current.speaker?.id !== is.current.speaker?.id || was.current.agendaItemId !== is.current.agendaItemId,
    closes: { messages: (text) => /^The queue advanced to |’s turn ended/.test(text) },
  },
  {
    prd: 'Another chair has changed the [prologue/epilogue] since you started.',
    when: ({ was, is }) => was.prologue !== is.prologue || was.epilogue !== is.epilogue,
    gains: { messages: (text) => /^Another chair has changed the (pro|epi)logue/.test(text) },
    opens: {
      messages: ({ is, viewer, ...around }) =>
        isChair(is, viewer)
          ? overwritten({ is, ...around }).map((section) => new RegExp(`^Another chair has changed the ${section} `))
          : [],
    },
  },
  {
    prd: 'Saving an empty field still clears the section directly',
    when: ({ was, is }) => (was.prologue && !is.prologue) || (was.epilogue && !is.epilogue),
    loses: {
      menus: (name, { is }) =>
        (name === 'Prologue actions' && !is.prologue) || (name === 'Epilogue actions' && !is.epilogue),
    },
    movesFocus: true,
  },
  {
    // There is nothing left for its confirmation to delete once somebody else has cleared it.
    prd: '**Delete…** acts on the saved content',
    when: ({ was, is }) => (was.prologue && !is.prologue) || (was.epilogue && !is.epilogue),
    loses: {
      dialogs: (name, { is }) =>
        (name === 'Delete prologue' && !is.prologue) || (name === 'Delete epilogue' && !is.epilogue),
    },
    movesFocus: true,
  },
  {
    // An editor doesn't go with it, but "moves from the queue to the card at the top of the Queue tab".
    prd: 'the first person in the queue becomes the current speaker; their entry is removed from the queue.',
    when: ({ was, is }) => was.queue.orderedIds.some((id) => !inQueue(is, id)),
    loses: {
      menus: (_, { is, before }) => before.menuEntry !== undefined && !inQueue(is, before.menuEntry),
      // Whose entry is being edited in a sheet isn't known, unless it's new.
      dialogs: (name, { before }) => isSheet(name) && before.sheet.id === undefined,
      fields: ({ field }) => isSheet(field.replace(/^.*” in /, '')),
    },
    closes: { fields: isForGoneTopic, dialogs: isSheetOver },
    movesFocus: true,
  },
  {
    prd: 'The editor closes when the turn ends.',
    when: ({ was, is }) => was.current.speaker && entryOf(is, was.current.speaker.id) === undefined,
    loses: {
      dialogs: (name, { before }) => isSheet(name) && before.sheet.id === undefined,
      fields: ({ field }) => isSheet(field.replace(/^.*” in /, '')),
    },
    closes: { fields: isForGoneTopic, dialogs: isSheetOver },
    movesFocus: true,
  },
  {
    prd: 'Undoing Next Speaker takes an editor in the card back to the queue, or reopens one that closed as its turn was cut short, with its text either way',
    when: ({ was, is }) =>
      [...is.queue.orderedIds, is.current.speaker?.id ?? []].flat().some((id) => entryOf(was, id) === undefined),
    gains: {
      dialogs: (name, { was, after }) => name === after.sheet?.name && entryOf(was, after.sheet.id) === undefined,
      fields: (one, { was }) => entryEdited(one) !== undefined && entryOf(was, entryEdited(one)) === undefined,
    },
    movesFocus: true,
    // "Focus goes back with it, unless its author has moved on to another control by then, such as the editor of another
    // entry." Whether it has to is for `reopened`.
    takesFocus: ({ was, before, after }) => {
      const id = entryEdited({ field: after.focus });
      return !before.isFocusOnControl && id !== undefined && entryOf(was, id) === undefined;
    },
  },
  {
    prd: 'A chair presses this on any point of order once it has been dealt with, which takes it down.',
    when: ({ was, is }) => (was.pointsOfOrder ?? []).some(({ id }) => entryOf(is, id) === undefined),
    closes: { fields: isForGoneTopic, dialogs: isSheetOver },
    movesFocus: true,
  },
  {
    prd: 'The dialog closes if the entry leaves the queue in the meantime, as when it is called or someone else deletes it, or if the user is no longer allowed to delete it.',
    when: ({ deleting, ...around }) => deleting.some((id) => !mayDelete(around, id)),
    loses: { dialogs: (name) => name === DELETE_DIALOG },
    closes: {
      dialogs: (name, { deleting, ...around }) =>
        name === DELETE_DIALOG && !deleting.some((id) => mayDelete(around, id)),
    },
    movesFocus: true,
  },
  {
    prd: 'The dialog closes if, in the meantime, another chair deletes the item or advances to it, or if the user stops being a chair.',
    when: ({ deletingFromAgenda, ...around }) => deletingFromAgenda.some((id) => isSpared(around, id)),
    loses: { dialogs: (name) => DELETES_FROM_AGENDA.test(name) },
    closes: {
      dialogs: (name, { deletingFromAgenda, ...around }) =>
        DELETES_FROM_AGENDA.test(name) && deletingFromAgenda.every((id) => isSpared(around, id)),
    },
    movesFocus: true,
  },
  {
    prd: 'It closes if another chair deletes the item or advances to it, or if the user stops being a chair.',
    when: ({ savingQueueFor, ...around }) => savingQueueFor.some((id) => isSpared(around, id)),
    loses: { dialogs: isForSavedQueue, fields: (one) => isForSavedQueue(dialogOf(one)) },
    closes: {
      dialogs: (name, { savingQueueFor, ...around }) =>
        isForSavedQueue(name) && savingQueueFor.every((id) => isSpared(around, id)),
    },
    movesFocus: true,
  },
  {
    prd: 'The dialog closes if the entry leaves the queue or can no longer be moved.',
    when: ({ was, is, viewer }) => was.queue.orderedIds.some((id) => !mayMove(is, viewer, id)),
    closes: { dialogs: isForGoneEntry },
    loses: {
      dialogs: mayBeForGoneEntry,
      fields: ({ field }, around) =>
        IN_MOVE_DIALOG.test(field) && mayBeForGoneEntry(field.replace(/^.* in (?=Move )/, ''), around),
    },
    movesFocus: true,
  },
  {
    prd: 'If the position chosen goes, as when the entry before it is called, the nearest position before it that remains is chosen instead, or the first if none does.',
    when: ({ was, is, viewer }) =>
      placesInQueue(was).join() !== placesInQueue(is).join() || isChair(was, viewer) !== isChair(is, viewer),
    changes: { fields: isNearestLeft },
  },
  {
    prd: 'Delete — Remove an agenda item. […] The dialog closes if another chair deletes the entry.',
    when: ({ was, is }) => was.agenda.some(({ id }) => !onAgenda(is, id)),
    closes: { dialogs: isForGoneEntry },
    loses: {
      // Which entry a phone's sheet is for isn't known.
      dialogs: (name, around) => mayBeForGoneEntry(name, around) || isSheetForEntry(name),
      fields: ({ field }, around) =>
        (IN_MOVE_DIALOG.test(field) && mayBeForGoneEntry(field.replace(/^.* in (?=Move )/, ''), around)) ||
        isSheetForEntry(dialogOf({ field })) ||
        (field.endsWith(' in Agenda') && isEditedEntryGone(around)),
      menus: (_, { was, is, before }) =>
        before.menuPlace !== undefined && !onAgenda(is, was.agenda[before.menuPlace]?.id),
    },
    movesFocus: ({ before, ...around }) =>
      before.dialogs.length > 0 || before.menus.length > 0 || isEditedEntryGone({ before, ...around }),
  },
  {
    prd: 'If they delete the one chosen to move it after, the nearest entry before that which remains is chosen instead, or the start of the agenda if none does.',
    when: ({ was, is }) => was.agenda.some(({ id }) => !onAgenda(is, id)),
    changes: { fields: isNearestLeft },
  },
  {
    // Whose entry it is in the sheet isn't known, but there is only 1 sheet.
    prd: 'The dialog says what is being written',
    when: ({ was, is, before, after }) =>
      before.sheet !== undefined &&
      after.sheet !== undefined &&
      Object.values(was.queue.entries).some(({ id, type }) => inQueue(is, id) && is.queue.entries[id].type !== type),
    loses: { dialogs: isSheet, fields: (one, { after }) => isInOtherSheet(one, after) },
    gains: { dialogs: isSheet, fields: (one, { before }) => isInOtherSheet(one, before) },
  },
  {
    // An entry's menu, and the dialog for moving it, are named after it. Whose
    // menu it is, and what it offers, are checked with the rest of what the page shows.
    prd: 'All meeting state changes are broadcast to all connected participants in real time.',
    when: isEntryRenamed,
    loses: {
      ...NAMED_AFTER_ENTRY,
      // What is chosen in such a dialog stays chosen.
      fields: (one, { after }) => isInRenamedDialog(one, after),
    },
    gains: { ...NAMED_AFTER_ENTRY, fields: (one, { before }) => isInRenamedDialog(one, before) },
  },
  {
    // The field is renamed, with whatever is typed in it.
    prd: 'The agenda list labels the value as "Estimate" for future items and as "Duration" for past items',
    when: () => true,
    loses: { fields: (one, { after }) => isRelabelled(one, after) },
    gains: { fields: (one, { before }) => isRelabelled(one, before) },
  },
  {
    prd: 'Otherwise, a dialog asks what to add from it.',
    when: ({ hasRead }) => hasRead,
    gains: { dialogs: (name) => name === 'Import agenda' },
    opens: { dialogs: ({ after }) => (after.tab === 'Agenda' ? [/^Import agenda$/] : []) },
    movesFocus: true,
  },
  {
    // Whoever is typing is taken along, "so that whoever is typing can carry on mid-word", and back by an undo. On
    // phones, "the editor stays where it is, in its dialog", and the tab behind it goes to where the entry has gone, so
    // that it's in sight once that closes.
    prd: 'The editor then moves from the queue to the card at the top of the Queue tab […], keeping its text, selection, and keyboard focus',
    when: ({ was, is, before, after }) => {
      const [from, to] = [was, is].map(({ current }) => current.speaker);
      if (from?.id === to?.id) return false;
      const id = before.focus === after.focus ? entryEdited({ field: after.focus }) : undefined;
      // A sheet says only which type of entry it's for.
      const type = before.sheet && after.sheet?.name;
      return [from, to].some((turn) => turn && (turn.id === id || (type && ADDABLE[turn.type] === type)));
    },
    changes: { scrolled: (name) => name === 'the tab' },
  },
  {
    prd: 'Entries that aren’t EOM can’t be +1’d',
    when: ({ was, is }) =>
      Object.values(was.queue.entries).some(({ id, eom }) => eom && inQueue(is, id) && !is.queue.entries[id].eom),
    movesFocus: true,
  },
  {
    prd: 'Clicking outside the menu […] also dismisses it, as does scrolling the list that its button is in.',
    when: () => true,
    loses: { menus: (_, { hasScrolled }) => hasScrolled },
    movesFocus: ({ hasScrolled, before }) => hasScrolled && before.menus.length > 0,
  },
  {
    prd: 'It opens with the current item in view, scrolling down to it if need be, and returns to it whenever the agenda moves on.',
    when: ({ was, is }) => was.current.agendaItemId !== is.current.agendaItemId,
    changes: { scrolled: (name) => name === 'Agenda items' },
  },
  {
    // Whether it does is checked too (see `besideLost`). A list that got shorter may have got taller again by now.
    prd: 'If that puts the current item out of view, though, or the list gets shorter, as it does with the window, the list brings the item back, unless the participant had scrolled away from it.',
    when: ({ was, is, before, after }) =>
      isClear(before.beside) &&
      (was.agenda !== is.agenda || (after.beside && !isClear({ ...before.beside, height: after.beside.least }))),
    changes: { scrolled: (name) => name === 'Agenda items' },
  },
  {
    // Where to is checked with the rest of what the page shows.
    prd: 'The list follows the meeting, so that the current item, the one before it, and the one after it are all on the screen.',
    when: () => true,
    changes: { scrolled: (name) => name === 'Agenda' },
  },
  {
    prd: 'A user with no stored list […] is automatically seeded with a single default entry',
    when: () => true,
    gains: { stored: (key) => key.startsWith('tcq:saved-topics:') },
  },
  {
    prd: 'While the participant can’t join the queue […] every button in the row but Point of Order, Saved and Request poll included, gives way to a line saying what they can do',
    when: ({ was, is }) => running(was) !== running(is) || was.queue.closed !== is.queue.closed,
    loses: { menus: (name) => name === 'Saved topics' },
    movesFocus: true,
  },
  {
    // Where the dock folds it, its items are in Chair actions, which has nothing left to hold.
    prd: 'the dock has no Queue menu before the meeting starts, while it is paused, or after it has concluded',
    when: ({ was, is }) => running(was) && !running(is),
    // What says that the queue has been copied is beside that menu's button, and goes with it.
    loses: { menus: (name) => name === 'Queue' || name === 'Chair actions', messages: (text) => text === 'Copied' },
    movesFocus: true,
  },
];

/** The PRD's sentences that the causes rest on, where `[…]` stands for what is left out. */
export const REASONS = CAUSES.map(({ prd }) => prd);

/** Whether the saved topics are still those that there were, with the text that each one's field had, if any. */
function hasWhatWasTyped(key, before, after) {
  if (!key.startsWith('tcq:saved-topics:')) return false;
  const typed = before.fields.filter(({ field }) => field.includes('Saved topic text')).map(({ value }) => value);
  const should = JSON.parse(before.stored[key])
    .map((topic, i) => ({ ...topic, text: typed[i] }))
    .filter(({ text }) => text !== '');
  return isDeepStrictEqual(JSON.parse(after.stored[key]), should);
}

/** Whether the page has the same field, with the same in it, under the other of the 2 labels that an estimate may have. */
function isRelabelled({ field, value }, { fields }) {
  const [, label] = /“(Estimate|Duration) in minutes” in (Agenda|Edit agenda item)$/.exec(field) ?? [];
  const renamed = field.replace(label, label === 'Estimate' ? 'Duration' : 'Estimate');
  return label !== undefined && fields.some((other) => other.field === renamed && other.value === value);
}

/** Whether a field is for the topic of an entry that is neither in the queue any more, nor being spoken to. */
function isForGoneTopic(field, { is }) {
  const id = entryEdited(field);
  return id !== undefined && entryOf(is, id) === undefined;
}

/** Whether a new poll has opened in front of what there was, as it does on phones and for a whole room. */
function opensAsDialog({ was, is, after }) {
  return is.poll !== undefined && is.poll.startTime !== was.poll?.startTime && (after.isPhone || after.isPresenting);
}

/** Whether the dialog called `name` is for moving something that says `text`. */
function isMoving(name, text) {
  return squash(name) === squash(`Move “${text}”`);
}

/**
 * Whether the dialog called `name` is for moving an entry of the agenda that has
 * gone, or one of the queue that can't be moved any more. If others have the same
 * name, it may be for one of those.
 */
function mayBeForGoneEntry(name, { was, is, viewer, zone }) {
  return (
    was.agenda.some((entry) => isMoving(name, formatted(entry.name, zone)) && !onAgenda(is, entry.id)) ||
    Object.values(was.queue.entries).some(
      (entry) => isMoving(name, titleOf(entry, zone)) && !mayMove(is, viewer, entry.id),
    )
  );
}

function isForGoneEntry(name, around) {
  const { is, viewer, zone } = around;
  const remains =
    is.agenda.some((entry) => isMoving(name, formatted(entry.name, zone))) ||
    Object.values(is.queue.entries).some(
      (entry) => isMoving(name, titleOf(entry, zone)) && mayMove(is, viewer, entry.id),
    );
  return mayBeForGoneEntry(name, around) && !remains;
}

/**
 * A page with every field for a topic, or for a reason, named after what it's for,
 * as its editor "moves from the queue to the card […], keeping its text,
 * selection, and keyboard focus", and back, and a point of order's follows its
 * author from tab to tab. It's then the same wherever it is. A phone's sheet says
 * only which type of entry it's for, so this goes by what the `viewer` has yet to
 * write, if they do.
 */
function byEntry(own, { current: { speaker }, queue, pointsOfOrder = [] }, viewer) {
  const ownPoint = pointsOfOrder.find(({ userId }) => userId === viewer);
  const isForNew = /You’(re already in the queue|ve been called)/.test(own.sheet?.says);
  const isInSheet = (one) =>
    one?.pending && one.userId === viewer && ENTRY_TYPES[one.type] === own.sheet?.name && isForNew;
  const inSheet =
    own.sheet?.name === ADDABLE[POINT_OF_ORDER]
      ? ownPoint
      : [...Object.values(queue.entries), speaker].find((one) => isInSheet(one));
  const places = [
    ['the card', speaker],
    ['the points of order', ownPoint],
    [own.sheet?.name, inSheet],
  ];
  const name = (what) => {
    const [place, one] = places.find(([where]) => what?.startsWith('textarea') && what.endsWith(`” in ${where}`)) ?? [];
    return one ? `${what.slice(0, -place.length)}${one.id}` : what;
  };
  return {
    ...own,
    sheet: own.sheet && { ...own.sheet, id: inSheet?.id },
    focus: name(own.focus),
    fields: own.fields.map((one) => ({ ...one, field: name(one.field) })),
  };
}

/**
 * What is wrong with whether the poll is in front of somebody: "Hiding affects
 * only the person who hides it […] and the next poll opens for everyone,
 * including those who hid the last one." Once it has closed, "the poll stays open
 * for everyone who had it open", and "goes by itself after 8 seconds".
 */
function pollMoved({ was, is, before, after, closedPoll, mayLinger, now }) {
  const place = after.isPhone || after.isPresenting ? 'a dialog' : 'a card';
  const isNew = is.poll?.startTime !== was.poll?.startTime;
  const isHidden = !isNew && before.poll === 'hidden';
  const should = is.poll && (isHidden ? 'hidden' : place);
  const wrong = should === after.poll ? [] : [{ path: 'poll', expected: should, actual: after.poll }];

  // It was running at the last look, or has come and gone since, or else its results were there already.
  const wasRunning = closedPoll !== null && was.poll?.startTime === closedPoll.startTime;
  const wasShown = wasRunning ? before.poll !== 'hidden' : before.closedPoll !== undefined;
  // It may have started at the very moment of that look, just after it.
  const isUnseen = closedPoll !== null && !wasRunning && Date.parse(closedPoll.startTime) >= before.at;
  const age = closedPoll === null ? Infinity : now - closedPoll.closedAt;
  const isDue = closedPoll !== null && (wasShown || isUnseen) && age < RESULTS_STAY_MS - RESULTS_LATE_MS;
  const isOver = age > RESULTS_STAY_MS + RESULTS_LATE_MS;
  // "The time stops while the viewer moves the pointer over the poll and leaves it there, or has keyboard focus on one
  // of its controls", as whoever has done something since it closed may have.
  const mayStay = mayLinger || / in (Active|Closed) poll$/.test(before.focus);
  if (isDue && after.closedPoll !== place)
    wrong.push({ path: 'poll', expected: `${place}, closed`, actual: after.closedPoll });
  if (after.closedPoll !== undefined && ((isOver && !mayStay) || (!wasShown && !isUnseen)))
    wrong.push({ path: 'poll', expected: undefined, actual: `${after.closedPoll}, closed` });
  return wrong;
}

/**
 * Keep what was typed in each editor that closes as its turn ends, in
 * `closedEditors`, and say which of them aren't back though their entry is:
 * undoing a call "reopens one that closed as its turn was cut short, with its
 * text", and "Focus goes back with it, unless its author has moved on to another
 * control by then". Whoever `hasActed` may have closed theirs, unless all that they
 * did was to come back to it (`isBack`). Until then, it needn't be there.
 */
function reopened({ is, viewer, before, after, closedEditors, hasActed, isBack }) {
  for (const one of before.fields) {
    const id = entryEdited(one);
    if (id !== undefined && entryOf(is, id) === undefined)
      closedEditors.set(id, { ...one, mayBeDone: hasActed, hadFocus: before.focus === one.field });
  }
  return [...closedEditors].flatMap(([id, closed]) => {
    const entry = entryOf(is, id);
    if (entry === undefined || after.tab !== 'Queue' || after.isPresenting) return [];
    closedEditors.delete(id);
    const isUntouched = !entry.pending && closed.value === DEFAULT_TEXT[entry.type ?? POINT_OF_ORDER];
    if (!mayChange(is, viewer, id) || isUntouched || closed.mayBeDone || (hasActed && !isBack)) return [];
    const now = after.fields.find(({ field }) => field === closed.field);
    if (now?.value !== closed.value)
      return [{ path: `reopened.${closed.field}`, expected: closed.value, actual: now?.value }];
    const getsFocus = closed.hadFocus && !hasActed && !before.isFocusOnControl && !before.isFocusInDialog;
    return getsFocus && after.focus !== closed.field
      ? [{ path: 'focus', expected: closed.field, actual: after.focus }]
      : [];
  });
}

/** How much of the agenda beside the queue fades out at the bottom, in pixels. */
const FADE_PX = 36;

/** How much of its top **Back to top** may lie over, which what it scrolls to is kept clear of. */
const BACK_TO_TOP_PX = 44;

/** Whether all of the current item is in view in the agenda beside the queue, clear of where that fades out. */
const isClear = (beside) => beside !== undefined && beside.top >= 0 && beside.bottom <= beside.height - FADE_PX;

/**
 * Whether the agenda beside the queue has lost the current item, as a
 * difference. It returns to it "whenever the agenda moves on", and "brings the
 * item back" if a change to the agenda puts it out of view, "or the list gets
 * shorter", as a point of order makes it. One that there isn't room for has its
 * start in view.
 */
function besideLost({ was, is, before: { beside: then }, after: { beside: now } }) {
  if (!now) return [];
  const movesOn = was.current.agendaItemId !== is.current.agendaItemId;
  const mayLose = was.agenda !== is.agenda || now.height < then?.height;
  if (!movesOn && !(isClear(then) && mayLose)) return [];
  const isTooTall = now.bottom - now.top > now.height - FADE_PX - BACK_TO_TOP_PX;
  const isStartInView = isTooTall && now.top <= BACK_TO_TOP_PX + 1;
  if (now.top >= -1 && (now.bottom <= now.height + 1 || isStartInView)) return [];
  const actual = `from ${Math.round(now.top)} to ${Math.round(now.bottom)} px down a list of ${now.height} px`;
  return [{ path: 'beside', expected: 'the current item in view', actual }];
}

/**
 * Whatever changed on a page from `before` to `after` with nothing to explain
 * it, as differences. Both are what `look` gives as `own`.
 */
export function unexplained(last, now, situation) {
  const before = byEntry(last, situation.was, situation.viewer);
  const after = byEntry(now, situation.is, situation.viewer);
  const hasScrolled = after.scrolled.some(({ name, top }) =>
    before.scrolled.some((one) => one.name === name && one.top !== top),
  );
  const around = { ...situation, before, after, hasScrolled };
  const causes = CAUSES.filter(({ when }) => when(around));
  const returning = new Set([...situation.closedEditors.values()].map(({ field }) => field));
  const found = [...pollMoved(around), ...reopened(around), ...besideLost(around)];
  const isAllowed = (way, kind, what) =>
    causes.some(
      (cause) => cause[way]?.[kind]?.(what, around) || (way === 'loses' && cause.closes?.[kind]?.(what, around)),
    );

  for (const kind of ['tab', 'address', 'width', 'isPresenting']) {
    if (before[kind] !== after[kind]) found.push({ path: kind, expected: before[kind], actual: after[kind] });
  }
  for (const kind of ['dialogs', 'menus', 'messages']) {
    const [lost, gained] = changesIn(before[kind], after[kind]);
    for (const what of lost)
      if (!isAllowed('loses', kind, what)) found.push({ path: kind, expected: what, actual: undefined });
    for (const what of gained)
      if (!isAllowed('gains', kind, what)) found.push({ path: kind, expected: undefined, actual: what });
    for (const { closes, opens } of causes) {
      for (const what of before[kind])
        if (closes?.[kind]?.(what, around) && !lost.includes(what))
          found.push({ path: kind, expected: undefined, actual: what });
      for (const what of opens?.[kind]?.(around) ?? [])
        if (!after[kind].some((one) => what.test(one)))
          found.push({ path: kind, expected: String(what), actual: undefined });
    }
  }
  const fields = numbered(after.fields);
  const then = numbered(before.fields);
  const isSame = (a) => (b) => a.field === b.field && a.nth === b.nth;
  for (const is of fields)
    if (!then.some(isSame(is)) && !returning.has(is.field) && !isAllowed('gains', 'fields', is))
      found.push({ path: `fields.${is.field}`, expected: undefined, actual: is.value });
  for (const was of then) {
    const is = fields.find(isSame(was));
    const mustGo = causes.some(({ closes }) => closes?.fields?.(was, around));
    if (is && mustGo) found.push({ path: `fields.${was.field}`, expected: undefined, actual: is.value });
    if (is ? is.value === was.value : isAllowed('loses', 'fields', was)) continue;
    if (is && isAllowed('changes', 'fields', { field: was.field, was: was.value, is: is.value })) continue;
    found.push({ path: `fields.${was.field}`, expected: was.value, actual: is?.value });
  }
  // Nobody who clicks on something knows that it has the focus, so nobody misses it.
  if (before.isFocusVisible && !after.hasSameFocus && before.focus !== after.focus) {
    const says = (rule) => (typeof rule === 'function' ? rule(around) : rule === true);
    // A dialog that opened by itself may have taken it from nowhere, and gives it back.
    const mayDrop = before.isFocusInDialog;
    const mayMove = !after.couldKeepFocus && causes.some(({ movesFocus }) => says(movesFocus));
    const isTaken = causes.some(({ takesFocus }) => says(takesFocus));
    if ((!mayMove && !isTaken) || (after.focus === undefined && !mayDrop))
      found.push({ path: 'focus', expected: before.focus, actual: after.focus });
  }
  const valueIn = ({ focus, fields: all }) => all.find(({ field }) => field === focus)?.value;
  const isSameField = before.focus === after.focus && valueIn(before) === valueIn(after);
  if (isSameField && before.selection && !isDeepStrictEqual(before.selection, after.selection))
    found.push({ path: 'selection', expected: before.selection, actual: after.selection });
  for (const { name, jumpedBy } of after.scrolled) {
    if (Math.abs(jumpedBy) > SCROLL_TOLERANCE && !isAllowed('changes', 'scrolled', name))
      found.push({ path: `scrolled.${name}`, expected: 'where it was', actual: `${jumpedBy} px further down` });
  }
  for (const key of new Set([...Object.keys(before.stored), ...Object.keys(after.stored)])) {
    const [was, is] = [before.stored[key], after.stored[key]];
    const way = was === undefined ? 'gains' : is === undefined ? 'loses' : 'changes';
    if (was !== is && !isAllowed(way, 'stored', key)) found.push({ path: `stored.${key}`, expected: was, actual: is });
  }
  return found;
}

/** Fields with which of those by the same name each is, as a poll's options all have the same. */
const numbered = (fields) =>
  fields.map((one, i) => ({ ...one, nth: fields.slice(0, i).filter(({ field }) => field === one.field).length }));

/** What `after` has lost and gained since `before`, where each may have the same thing twice. */
function changesIn(before, after) {
  const gained = [...after];
  const lost = before.filter((what) => {
    const index = gained.indexOf(what);
    if (index !== -1) gained.splice(index, 1);
    return index === -1;
  });
  return [lost, gained];
}
