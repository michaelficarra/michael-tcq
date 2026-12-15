// What people do with the queue.

import { DEFAULT_TOPICS, POINT_OF_ORDER, entryFromText, isChair, reference, running } from '../room.mjs';
import { ANY, adding, composition, saving } from './writing.mjs';

// One without an entry would be a fault, which is for the observers to report.
const entriesOf = (meeting) => meeting.queue.orderedIds.flatMap((id) => meeting.queue.entries[id] ?? []);
const mine = ({ meeting, person }) => entriesOf(meeting).filter(({ userId }) => userId === person.key);

/** Whether somebody's screen offers them entries of `type`, or a point of order. */
function offered({ meeting, person }, type) {
  if (type === POINT_OF_ORDER) return !meeting.pointsOfOrder?.some(({ userId }) => userId === person.key);
  if (!running(meeting) || (meeting.queue.closed && !isChair(meeting, person.key))) return false;
  return type !== 'reply' || meeting.current.topic !== undefined;
}

const speakerId = (meeting) => meeting.current.topic?.speakerId ?? null;

/** Adding an entry of `type`, and then writing its topic, or thinking better of it, or losing the connection. */
const enter = (type, timesPerMeeting) => ({
  name: `queue a ${type}`,
  timesPerMeeting,
  ...composition((context) => {
    if (!offered(context, type)) return null;
    const { meeting, random, content } = context;
    const topic = random.chance(0.2) ? content.statement(random) : content.entry(random, type);
    return { type, topic, replyTo: type === 'reply' ? speakerId(meeting) : undefined };
  }),
});

export const newTopic = enter('topic', 260);
export const reply = enter('reply', 150);
export const question = enter('question', 15);

export const postStatement = {
  name: 'post a statement marked EOM',
  timesPerMeeting: 85,
  fuel: 2,
  choose(context) {
    const { meeting, random, content } = context;
    const type = random.chance(0.6) ? 'topic' : 'reply';
    if (!offered(context, type)) return null;
    return { type, topic: content.statement(random), replyTo: type === 'reply' ? speakerId(meeting) : undefined };
  },
  // A page has no box to type a finished entry into, so it composes one.
  sends: (params) => [adding({ ...params, topic: undefined }), saving(params, ANY)],
  api: ({ link }, params) => void link.send(...adding(params)),
};

/** What everybody's **Saved** menu starts with: what is posted, as what, and how the menu lists it. */
export const DEFAULT_SAVED = { text: '👍 I support this. (EOM)', type: 'topic', says: 'EOM 👍 I support this.' };
const DEFAULT_MEANING = { topic: '👍 I support this.', eom: true };

export const postSaved = {
  name: 'post a saved topic',
  timesPerMeeting: 15,
  fuel: 2,
  choose(context) {
    const { person, random, content, meeting } = context;
    // While the queue can't be joined, there is nothing but the button for a Point of Order.
    if (!offered(context, 'topic')) return null;
    const saved = person.savedTopics.filter(({ type }) => offered(context, type));
    if (saved.length === 0) return null;
    const { text, type, says } = random.pick(saved);
    content.learn([[DEFAULT_SAVED.text, DEFAULT_MEANING]]);
    return { type, topic: text, says, replyTo: type === 'reply' ? speakerId(meeting) : undefined };
  },
  api: ({ link }, params) => void link.send(...adding(params)),
};

export const support = {
  name: '+1 an entry, or withdraw it',
  timesPerMeeting: 60,
  fuel: 1,
  choose({ meeting, person, random }) {
    const entries = entriesOf(meeting).filter(({ eom, userId }) => eom && userId !== person.key);
    if (entries.length === 0) return null;
    const { id, supporters = [] } = random.pick(entries);
    return { id, supported: !supporters.includes(person.key) };
  },
  api: ({ link }, params) => void link.send('queue:support', params),
};

export const editOwn = {
  name: 'edit their own entry',
  timesPerMeeting: 20,
  fuel: 2,
  choose(context) {
    const entries = mine(context).filter(({ pending }) => !pending);
    if (entries.length === 0) return null;
    const entry = context.random.pick(entries);
    return { id: entry.id, topic: context.content.revision(context.random, entry) };
  },
  api: ({ link }, params) => void link.send('queue:edit', params),
};

export const deleteOwn = {
  name: 'delete their own entry',
  timesPerMeeting: 30,
  fuel: 2,
  choose(context) {
    const entries = mine(context);
    return entries.length === 0 ? null : { id: context.random.pick(entries).id };
  },
  api: ({ link }, params) => void link.send('queue:remove', params),
};

/** The chance that whoever moves an entry has an end of its group in mind. */
const TO_AN_END = 0.3;

/** Where an entry might be moved to: after which other, and with which type, as a drag can do. */
function destination({ meeting, random }, id, isAllowed) {
  const others = entriesOf(meeting).filter((entry) => entry.id !== id);
  const from = meeting.queue.orderedIds.indexOf(id);
  const group = others.filter(({ type }) => type === meeting.queue.entries[id].type);
  const places = [...others.keys(), others.length].flatMap((to) => {
    const [above, below] = [others[to - 1], others[to]];
    return [...new Set([above?.type, below?.type])]
      .filter((type) => type !== undefined && isAllowed({ from, to, type, others }))
      .map((type) => ({ id, afterId: above?.id ?? null, type }));
  });
  // Often, it's the top or the bottom of its own group that somebody wants it at.
  const { type: own } = meeting.queue.entries[id];
  const ahead = others[others.indexOf(group[0]) - 1]?.id ?? null;
  const ends = places.filter(({ afterId, type }) => type === own && [ahead, group.at(-1)?.id].includes(afterId));
  if (ends.length > 0 && random.chance(TO_AN_END)) return random.pick(ends);
  return places.length === 0 ? null : random.pick(places);
}

export const deferOwn = {
  name: 'move their own entry down',
  formRoute: 'with Move to…',
  timesPerMeeting: 6,
  fuel: 2,
  choose(context) {
    const entries = mine(context);
    if (entries.length === 0) return null;
    return destination(context, context.random.pick(entries).id, ({ from, to }) => to > from);
  },
  api: ({ link }, params) => void link.send('queue:reorder', params),
};

export const moveAny = {
  name: 'move anybody’s entry',
  formRoute: 'with Move to…',
  role: 'chair',
  timesPerMeeting: 12,
  fuel: 2,
  choose(context) {
    const { meeting, random } = context;
    if (meeting.queue.orderedIds.length < 2) return null;
    return destination(context, random.pick(meeting.queue.orderedIds), ({ from, to }) => to !== from);
  },
  api: ({ link }, params) => void link.send('queue:reorder', params),
};

export const editAny = {
  name: 'edit anybody’s entry',
  role: 'chair',
  timesPerMeeting: 5,
  fuel: 2,
  choose({ meeting, random, content }) {
    const entries = entriesOf(meeting).filter(({ pending }) => !pending);
    if (entries.length === 0) return null;
    const entry = random.pick(entries);
    return { id: entry.id, topic: content.revision(random, entry) };
  },
  api: ({ link }, params) => void link.send('queue:edit', params),
};

export const editTurn = {
  name: 'change the topic of whoever is speaking',
  timesPerMeeting: 5,
  fuel: 2,
  choose({ meeting, person, random, content }) {
    const { speaker } = meeting.current;
    if (speaker?.source !== 'queue') return null;
    // Nobody offers chairs what its author is still writing.
    const mayEdit = speaker.userId === person.key || (isChair(meeting, person.key) && !speaker.pending);
    if (!mayEdit) return null;
    return { id: speaker.id, topic: content.revision(random, speaker) };
  },
  api: ({ link }, params) => void link.send('queue:edit', params),
};

export const changeType = {
  name: 'change an entry’s type',
  role: 'chair',
  timesPerMeeting: 5,
  fuel: 2,
  choose({ meeting, random }) {
    const entries = entriesOf(meeting).filter(({ pending }) => !pending);
    if (entries.length === 0 || !running(meeting)) return null;
    const { id, type } = random.pick(entries);
    return { id, type: random.pick(Object.keys(DEFAULT_TOPICS).filter((other) => other !== type)) };
  },
  api: ({ link }, params) => void link.send('queue:edit', params),
};

export const deleteAny = {
  name: 'delete anybody’s entry',
  role: 'chair',
  timesPerMeeting: 10,
  fuel: 2,
  choose({ meeting, random }) {
    return meeting.queue.orderedIds.length === 0 ? null : { id: random.pick(meeting.queue.orderedIds) };
  },
  api: ({ link }, params) => void link.send('queue:remove', params),
};

export const closeQueue = {
  name: 'close or open the queue',
  role: 'chair',
  timesPerMeeting: 8,
  fuel: 2,
  choose: ({ meeting }) => (running(meeting) ? { closed: !meeting.queue.closed } : null),
  api: ({ link }, params) => void link.send('queue:setClosed', params),
};

export const restoreQueue = {
  name: 'copy the queue, and restore it',
  role: 'chair',
  timesPerMeeting: 1,
  fuel: 10,
  choose({ meeting, person, content }) {
    const entries = entriesOf(meeting).filter(({ pending }) => !pending);
    if (entries.length === 0 || !running(meeting)) return null;
    return {
      ids: entries.slice(0, 20).map(({ id }) => id),
      entries: entries.slice(0, 20).map(({ type, topic, eom, userId }) => {
        const asUsername = userId === person.key ? undefined : reference(meeting, userId);
        return { type, topic: content.copied({ topic, eom }), ...(asUsername ? { asUsername } : {}) };
      }),
    };
  },
  api: ({ link }, { entries }) => void link.send('queue:restore', { entries }),
};

/** What marks an entry as EOM where it's written as text. */
const EOM = ' (EOM)';

export const restoreLeftBehind = {
  name: 'restore the queue that an item left behind',
  role: 'chair',
  timesPerMeeting: 2,
  fuel: 10,
  choose({ meeting, random, content, seenLog, isLogBroken }) {
    if (!running(meeting) || isLogBroken()) return null;
    const left = seenLog().filter(({ type, remainingQueue }) => type === 'agenda-item-finished' && remainingQueue);
    if (left.length === 0) return null;
    const { id: finishedId, remainingQueue } = random.chance(0.6) ? left.at(-1) : random.pick(left);
    // "A line that isn't an entry is skipped", as is the one that says how many more there were.
    const entries = remainingQueue.split('\n').flatMap((line) => entryFromText(line) ?? []);
    for (const { topic } of entries) {
      if (topic.endsWith(EOM)) content.copied({ topic: topic.slice(0, -EOM.length), eom: true });
    }
    return { finishedId, entries };
  },
  api: ({ link }, { entries }) => void link.send('queue:restore', { entries }),
};

/** Whether there is somebody to call, or a turn to end. A presenter who has the floor goes on until somebody is called. */
const canCall = ({ queue, current }) => queue.orderedIds.length > 0 || current.speaker?.source === 'queue';

export const nextSpeaker = {
  name: 'call the next speaker',
  role: 'chair',
  timesPerMeeting: 400,
  fuel: 2,
  // The chairs' pace decides when, and so does a pair race.
  paced: true,
  choose: ({ meeting }) => (canCall(meeting) ? { currentSpeakerEntryId: meeting.current.speaker?.id ?? null } : null),
  isPossible: canCall,
  api: ({ link }, params) => void link.send('queue:next', params),
};

export const undoNextSpeaker = {
  name: 'undo Next speaker',
  role: 'chair',
  timesPerMeeting: 1,
  fuel: 2,
  choose: ({ meeting }) => (running(meeting) ? { currentSpeakerEntryId: meeting.current.speaker?.id ?? null } : null),
  api: ({ link }, params) => void link.send('queue:undoNext', params),
};
