// What people do with the meeting itself: naming it, its chairs, and coming and going.

import { isChair } from '../room.mjs';

export const rename = {
  name: 'rename the meeting',
  role: 'chair',
  timesPerMeeting: 1,
  timesBeforehand: 2,
  fuel: 2,
  choose: ({ random, content }) => ({ title: random.chance(0.1) ? '' : content.title(random) }),
  api: ({ link }, params) => void link.send('meeting:setTitle', params),
};

export const addChair = {
  name: 'add a chair',
  role: 'chair',
  timesPerMeeting: 0.3,
  timesBeforehand: 2,
  fuel: 2,
  choose({ meeting, random, others }) {
    // Meetings have a few chairs, however long they go on.
    if (meeting.chairIds.length >= 5) return null;
    const candidates = others.filter(({ key }) => !isChair(meeting, key));
    if (candidates.length === 0) return null;
    const { provider, accountId } = random.pick(candidates);
    return { user: { provider, accountId } };
  },
  api: ({ link }, params) => void link.send('meeting:addChair', params),
};

export const removeChair = {
  name: 'remove another chair',
  role: 'chair',
  timesPerMeeting: 0.1,
  timesBeforehand: 0.5,
  fuel: 2,
  choose({ meeting, person, random }) {
    const others = meeting.chairIds.filter((key) => key !== person.key);
    if (others.length < 2) return null;
    const { provider, accountId } = meeting.users[random.pick(others)];
    return { provider, accountId };
  },
  api: ({ link }, params) => void link.send('meeting:removeChair', params),
};

/** The tabs, with how often somebody turns to each. */
const TABS = { Queue: 4, Agenda: 3, Log: 3, Help: 1 };

export const readTab = {
  name: 'read a tab',
  timesPerMeeting: 200,
  timesBeforehand: 10,
  fuel: 1,
  choose: ({ random }) => ({ tab: random.weighted(Object.keys(TABS), (tab) => TABS[tab]) }),
  // Everything but the log is already there to read.
  api: ({ link, waitFor }, { tab }) => (tab === 'Log' ? waitFor(link.fetchLog()) : undefined),
  sends: () => [],
};

export const seeOwnMeetings = {
  name: 'look at their meetings',
  isRequest: true,
  isAlone: true,
  timesPerMeeting: 5,
  fuel: 1,
  choose: () => ({}),
  // What it says is checked against the rules in `httpRules.mjs`.
  api: ({ person, waitFor }) => waitFor(person.session.request('GET', '/api/my-meetings')),
  sends: () => [],
};

export const leave = {
  name: 'leave',
  timesPerMeeting: 30,
  fuel: 5,
  choose: ({ random, isNeeded }) => (isNeeded ? null : { away: random.duration(15 * 60_000, 3 * 3_600_000) }),
  api: (context, { away }) => context.leave(away),
};

/**
 * What somebody may add to their name with their provider, which shows once they
 * next sign in. A name that starts with the last of them runs from right to left.
 */
const ADDITIONS = [
  (name) => `${name} (remote)`,
  (name) => `${name} (observer)`,
  (name) => `${name} II`,
  (name) => `ד״ר ${name}`,
];

export const signInAgain = {
  name: 'log out, and sign in again',
  // Everybody finds out about a new name, which nothing else can be told apart from.
  isAlone: true,
  isRequest: true,
  timesPerMeeting: 1,
  fuel: 5,
  choose({ random, meeting, person, isNeeded }) {
    if (isNeeded) return null;
    const name = random.pick(ADDITIONS)(person.name.replace(/^ד״ר | (\(.*\)|II)$/g, ''));
    const hasRenamed = random.chance(0.7);
    // Their phone, say, goes on knowing them by the name that they had. Chairs have the computer that shows the
    // meeting to the room as well as their own.
    const elsewhere = !person.usesBrowser && (random.chance(0.5) || isChair(meeting, person.key));
    return { name: hasRenamed ? name : person.name, ...(elsewhere ? { elsewhere } : {}) };
  },
  api: (context, { name, elsewhere }) => context.waitFor(context.signInAgain(name, { elsewhere })),
  sends: () => [],
};

export const useSeveralTabs = {
  name: 'use the meeting in several tabs',
  timesPerMeeting: 10,
  fuel: 5,
  // Somebody with a browser has only 1 page of the meeting.
  choose({ random, person }) {
    if (person.usesBrowser) return null;
    return { isClosing: person.links.length > 1 && random.chance(0.5) };
  },
  api: (context, { isClosing }) => (isClosing ? context.closeOtherTabs() : context.waitFor(context.openAnotherTab())),
  sends: () => [],
};

export const openTooMany = {
  name: 'open the meeting in too many tabs',
  timesPerMeeting: 0.3,
  fuel: 10,
  // Admins may have as many as they like. A page would have to be open in every one of them.
  choose: ({ person }) => (person.admin || person.usesBrowser ? null : {}),
  api: (context) => context.waitFor(context.openTooMany()),
  sends: () => [],
};

/**
 * Something that takes a single click, which somebody may try without noticing
 * that they have no connection: 1 of the poll's options, the +1 of an entry, or a
 * button, by the name that it has.
 */
function pressSomething({ meeting, person, random }) {
  const { poll, queue } = meeting;
  if (poll && random.chance(0.5)) return { optionId: random.pick(poll.options).id };
  const entries = Object.values(queue.entries).filter(({ eom, userId }) => eom && userId !== person.key);
  if (entries.length > 0 && random.chance(0.5)) return { id: random.pick(entries).id };
  return { button: random.pick(['Point of Order', 'New Topic', 'Next speaker']) };
}

export const loseConnection = {
  name: 'lose the connection, and reconnect',
  timesPerMeeting: 10,
  fuel: 5,
  choose(context) {
    const { random } = context;
    // The lid of a laptop may be closed for a minute, or over lunch.
    const isAsleep = random.chance(0.4);
    const away = isAsleep ? random.duration(5 * 60_000, 60 * 60_000) : random.duration(3_000, 60_000);
    // "While disconnected, the meeting can't be changed", as only a page could show.
    const isPressing = context.person.usesBrowser && !isAsleep && random.chance(0.5);
    return { away, isAsleep, pressing: isPressing ? pressSomething(context) : undefined };
  },
  api: (context, { away, isAsleep, pressing }) =>
    context.loseConnection(away, { isAsleep, pressing, pass: context.pass }),
};
