// What each menu should offer whoever opens it, from the PRD. An open menu is
// checked at every look, so one that stays open while others act has to keep up.

import { ENTRY_TYPES, Matching, PLURALS, POINT_OF_ORDER, mayMove, started } from '../room.mjs';

const disabled = (name, when) => (when ? `${name}, disabled` : name);

/** What the hamburger menu holds, and More on phones, after Help. */
const APP = [
  'Share',
  'Present',
  'Preferences',
  new Matching('Report an issue, in a new tab', (item) => item?.startsWith('Report an issue')),
  'Sign out',
];

/** The ways to move something to either end of its `group`, of which any that it can't go to is disabled. */
const toEnds = (group, { isFirst, isLast }) => [
  disabled(`To the top of ${group}`, isFirst),
  disabled(`To the bottom of ${group}`, isLast),
];

/** What a row of the agenda offers. The item being discussed can't be deleted. */
function agendaRow({ state }, place) {
  const { agenda, current } = state;
  const entry = agenda[place];
  const isSession = ({ kind }) => kind === 'session';
  // "Sessions don't offer them, as a session moves without its items." An item
  // above every session goes to an end of the whole agenda.
  const start = agenda.slice(0, place).findLastIndex(isSession);
  const next = agenda.findIndex((other, i) => i > place && isSession(other));
  const last = (start === -1 || next === -1 ? agenda.length : next) - 1;
  const ends = { isFirst: place === start + 1, isLast: place === last };
  // "**Add saved queue…** in its ⋯ menu, which reads **Edit saved queue…** once it has one. For the current item, that is
  // disabled".
  const saved = `${entry?.savedQueue ? 'Edit' : 'Add'} saved queue…`;
  return [
    'Edit',
    ...(!entry || isSession(entry) ? [] : [disabled(saved, entry.id === current.agendaItemId)]),
    'Add item below',
    'Add session below',
    'Move to…',
    ...(!entry || isSession(entry) ? [] : toEnds(start === -1 ? 'the agenda' : 'the session', ends)),
    // It "reads **Delete…** once the meeting has started, as it then asks for confirmation."
    ...(entry?.id === current.agendaItemId ? [] : [started(state) ? 'Delete…' : 'Delete']),
  ];
}

/** What an entry in the queue offers. Only chairs change types, and only its author changes what they have yet to finish. */
function queueEntry(shows, id) {
  const { entries } = shows;
  const place = entries.findIndex((entry) => entry.id === id);
  if (place === -1) return undefined;
  const { type, pending, userId: author } = entries[place];
  const group = entries.filter((entry) => entry.type === type);
  const ahead = group.slice(0, group.indexOf(entries[place]));
  const ends = {
    // "The user is a participant and the move would pass someone else's entry."
    isFirst: ahead.length === 0 || (!shows.isChair && ahead.some(({ userId }) => userId !== shows.viewer)),
    isLast: group.at(-1).id === id,
  };
  const types = Object.entries(ENTRY_TYPES).map(([other, name]) => disabled(name, other === type));
  return [
    ...(pending && author !== shows.viewer ? [] : ['Edit']),
    ...(mayMove(shows.state, shows.viewer, id) ? ['Move to…', ...toEnds(PLURALS[type], ends)] : []),
    ...(shows.isChair && !pending ? types : []),
    'Delete…',
  ];
}

/** What the queue's own part of the dock's menu offers, which is there only while an item is current. */
const queueItems = ({ state, running }) =>
  running
    ? [
        state.queue.closed ? 'Open queue' : 'Close queue',
        disabled('Copy queue', state.queue.orderedIds.length === 0),
        'Restore queue…',
      ]
    : undefined;

/** What the dock's ⋯ menu offers: whatever the dock has no room for, and then the queue's. */
function chairActions(shows) {
  const { state, running, layout } = shows;
  if (!running) return undefined;
  return [...(layout.isPhone ? [shows.step] : []), ...(state.poll ? [] : ['Create poll']), ...queueItems(shows)];
}

/** How a saved topic is listed. A Reply needs a topic to reply to, and nobody has 2 points of order up. */
const savedTopic = ({ state, points, viewer }, { says, type }) =>
  disabled(
    says,
    (type === 'reply' && !state.current.topic) ||
      (type === POINT_OF_ORDER && points.some(({ userId }) => userId === viewer)),
  );

/** Every menu, by a pattern that its name matches, with what it should offer, given the `Shows`. */
const MENUS = [
  [/^Open menu$|^Menu$/, () => APP],
  [/^More$/, () => ['Help', ...APP]],
  [/^Queue$/, queueItems],
  [/^Chair actions/, chairActions],
  [/^(Prologue|Epilogue) actions$/, () => ['Edit', 'Delete…']],
  [/^More ways to add$/, () => ['Add session', 'Import from URL…', 'Import from file…']],
  [/^Saved topics$/, (shows) => [...shows.savedTopics.map((saved) => savedTopic(shows, saved)), 'Edit saved topics…']],
];

/** What `menu`, as `page.mjs` reads it, should offer, or undefined if it shouldn't be open at all. */
export function itemsOf(menu, shows) {
  if (menu.entryId !== undefined) return queueEntry(shows, menu.entryId);
  if (menu.place !== undefined) return agendaRow(shows, menu.place);
  return MENUS.find(([name]) => name.test(menu.name))?.[1](shows);
}
