// What nobody should be able to do, sent as somebody could who writes to the
// server themselves. All of it should be refused, and change nothing.
//
// A page offers no way to do any of this, unless it's behind (see `#actLate` in
// `simulation.mjs`), so these have no browser routes. What a page does offer is
// compared with what it should whenever somebody looks at it, menus included.

import {
  DEFAULT_TOPICS,
  LIMITS,
  concluded,
  finishedIn,
  isChair,
  mayCorrect,
  maySeePoint,
  passed,
  running,
} from '../room.mjs';
import * as agenda from './agenda.mjs';
import * as meetings from './meeting.mjs';
import * as points from './points.mjs';
import * as polls from './polls.mjs';
import * as queue from './queue.mjs';

const CHAIRS_ACTIONS = [agenda, meetings, points, polls, queue]
  .flatMap((actions) => Object.values(actions))
  .filter(({ role, isRequest }) => role === 'chair' && !isRequest);

/** IDs that name nothing in any meeting, some of which mean something to JavaScript. */
const NAMES_NOTHING = ['__proto__', 'constructor', 'toString', '00000000-0000-4000-8000-000000000000'];

const send = ({ link }, { event, payload }) => void link.send(event, payload);
const others = ({ meeting, person }) =>
  Object.values(meeting.queue.entries).filter(({ userId }) => userId !== person.key);
const own = ({ meeting, person }) => Object.values(meeting.queue.entries).filter(({ userId }) => userId === person.key);

export const actAsChair = {
  name: 'try what only chairs can do',
  timesPerMeeting: 1,
  fuel: 2,
  choose(context) {
    const { meeting, person, random } = context;
    if (isChair(meeting, person.key)) return null;
    for (const action of random.shuffle(CHAIRS_ACTIONS)) {
      const params = action.choose(context);
      if (params) return { what: action.name, params };
    }
    return null;
  },
  api: (context, { what, params }) => CHAIRS_ACTIONS.find(({ name }) => name === what).api(context, params),
};

export const meddle = {
  name: 'try to change somebody else’s entry',
  timesPerMeeting: 1,
  fuel: 2,
  choose(context) {
    const { meeting, person, random } = context;
    // An entry that has been called can still be edited, by the same people as before.
    const { speaker } = meeting.current;
    const turn = speaker?.source === 'queue' && speaker.userId !== person.key ? [speaker] : [];
    const theirs = [...others(context), ...turn];
    if (isChair(meeting, person.key) || theirs.length === 0) return null;
    const { id, type, pending } = random.pick(theirs);
    return random.pick([
      ...(pending ? [{ event: 'queue:abandon', payload: { id } }] : []),
      { event: 'queue:edit', payload: { id, topic: 'Not what they wrote' } },
      { event: 'queue:edit', payload: { id, type: type === 'topic' ? 'reply' : 'topic' } },
      { event: 'queue:remove', payload: { id } },
    ]);
  },
  api: send,
};

export const meddleWithPoint = {
  name: 'try to change somebody else’s point of order, or raise a 2nd',
  timesPerMeeting: 1,
  fuel: 2,
  choose({ meeting, person, random }) {
    const { pointsOfOrder = [] } = meeting;
    if (pointsOfOrder.length === 0) return null;
    const { id, userId, pending } = random.pick(pointsOfOrder);
    const support = { event: 'pointOfOrder:support', payload: { id, supported: true } };
    if (userId === person.key) {
      return random.pick([support, { event: 'pointOfOrder:raise', payload: { reason: 'And another thing' } }]);
    }
    return random.pick([
      // Chairs can't either.
      { event: 'pointOfOrder:edit', payload: { id, reason: 'Not what they wrote' } },
      ...(isChair(meeting, person.key) ? [] : [{ event: 'pointOfOrder:remove', payload: { id } }]),
      ...(pending ? [support, { event: 'pointOfOrder:abandon', payload: { id } }] : []),
    ]);
  },
  api: send,
};

export const correctAnyway = {
  name: 'try to correct the conclusion of somebody else’s item',
  timesPerMeeting: 1,
  fuel: 2,
  choose({ meeting, person, random, seenLog, isLogBroken }) {
    if (isLogBroken()) return null;
    const theirs = finishedIn(seenLog()).filter(({ started }) => !mayCorrect(meeting, person.key, started));
    if (theirs.length === 0) return null;
    const { id } = random.pick(theirs);
    return { event: 'conclusion:edit', payload: { finishedId: id, latestId: id, conclusion: 'Not what was decided' } };
  },
  api: send,
};

export const jumpQueue = {
  name: 'try to move ahead of somebody else',
  timesPerMeeting: 1,
  fuel: 2,
  choose(context) {
    const { meeting, person, random } = context;
    if (isChair(meeting, person.key)) return null;
    const { orderedIds, entries } = meeting.queue;
    const passing = orderedIds.filter(
      (id, i) => entries[id].userId === person.key && i > 0 && entries[orderedIds[i - 1]].userId !== person.key,
    );
    if (passing.length === 0) return null;
    const id = random.pick(passing);
    const at = orderedIds.indexOf(id);
    const { type } = entries[orderedIds[at - 1]];
    return { event: 'queue:reorder', payload: { id, afterId: orderedIds[at - 2] ?? null, type } };
  },
  api: send,
};

export const supportWrongly = {
  name: 'try to +1 what can’t be',
  timesPerMeeting: 1,
  fuel: 1,
  choose(context) {
    const { random } = context;
    const wrong = [...own(context), ...others(context).filter(({ eom }) => !eom)];
    if (wrong.length === 0) return null;
    return { event: 'queue:support', payload: { id: random.pick(wrong).id, supported: true } };
  },
  api: send,
};

export const queueAnyway = {
  name: 'try to queue when they can’t',
  timesPerMeeting: 2,
  fuel: 2,
  choose({ meeting, person, random }) {
    const { topic } = meeting.current;
    const isShut = !running(meeting) || (meeting.queue.closed && !isChair(meeting, person.key));
    const type = isShut ? random.pick(['topic', 'question', 'reply']) : 'reply';
    const replyTo = random.pick(['a topic from before', null, undefined]);
    if (!isShut && topic?.speakerId === replyTo) return null;
    const payload = { type, topic: DEFAULT_TOPICS[type] };
    return { event: 'queue:add', payload: type === 'reply' ? { ...payload, currentTopicSpeakerId: replyTo } : payload };
  },
  api: send,
};

export const queueTooMany = {
  name: 'queue as often as they may, and once more',
  timesPerMeeting: 0.3,
  fuel: 20,
  choose(context) {
    const { meeting, person } = context;
    const { orderedIds, closed } = meeting.queue;
    // The limit isn't for chairs. A page would take too long over so many.
    if (person.usesBrowser || isChair(meeting, person.key) || !running(meeting) || closed) return null;
    const left = LIMITS.entriesEach - own(context).length;
    return orderedIds.length + left < LIMITS.entries ? { left } : null;
  },
  async api({ link, meeting, person, pass }, { left }) {
    const entry = { type: 'topic', topic: 'And another thing' };
    for (let i = 0; i < left; i++) link.send('queue:add', entry);
    await pass(1_000);
    // Their other tabs are no way around it.
    person.links.at(-1).send('queue:add', entry);
    await pass(1_000);
    const before = new Set(meeting.queue.orderedIds);
    for (const { id } of own({ meeting: link.state, person })) if (!before.has(id)) link.send('queue:remove', { id });
  },
};

export const actOnNothing = {
  name: 'try to change what isn’t there',
  timesPerMeeting: 2,
  fuel: 2,
  choose({ meeting, person, random, gone }) {
    const id = random.pick([...NAMES_NOTHING, ...gone.slice(-20)]);
    const anybody = [
      { event: 'queue:edit', payload: { id, topic: 'Too late' } },
      { event: 'queue:remove', payload: { id } },
      { event: 'queue:support', payload: { id, supported: true } },
      { event: 'queue:reorder', payload: { id, afterId: null, type: 'topic' } },
      { event: 'queue:abandon', payload: { id } },
      { event: 'pointOfOrder:edit', payload: { id, reason: 'Too late' } },
      { event: 'pointOfOrder:support', payload: { id, supported: true } },
      { event: 'pointOfOrder:remove', payload: { id } },
      { event: 'pointOfOrder:abandon', payload: { id } },
      { event: 'poll:react', payload: { optionId: id, reacted: true } },
      { event: 'poll:dismissRequest', payload: { id } },
    ];
    const chairs = [
      { event: 'agenda:edit', payload: { id, name: 'Too late' } },
      { event: 'agenda:delete', payload: { id } },
      { event: 'agenda:reorder', payload: { id, afterId: null } },
      { event: 'agenda:add', payload: { name: 'Below what was deleted', presenters: [], afterId: id } },
      { event: 'session:edit', payload: { id, name: 'Too late' } },
      { event: 'session:delete', payload: { id } },
      { event: 'agenda:setSavedQueue', payload: { id, entries: [{ type: 'topic', topic: 'Too late' }] } },
      ...(running(meeting)
        ? [
            {
              event: 'meeting:nextAgendaItem',
              payload: { currentAgendaItemId: meeting.current.agendaItemId, continuation: { afterId: id } },
            },
            {
              event: 'meeting:nextAgendaItem',
              payload: { currentAgendaItemId: meeting.current.agendaItemId, nextItemId: id },
            },
          ]
        : []),
      { event: 'poll:approveRequest', payload: { id } },
      { event: 'queue:next', payload: { currentSpeakerEntryId: id } },
      { event: 'meeting:nextAgendaItem', payload: { currentAgendaItemId: id } },
      { event: 'conclusion:edit', payload: { finishedId: id, latestId: id, conclusion: 'Too late' } },
      ...(meeting.queue.orderedIds.length > 1
        ? [{ event: 'queue:reorder', payload: { id: meeting.queue.orderedIds[0], afterId: id, type: 'topic' } }]
        : []),
      // There is an entry no longer, but a turn, whose type can't be changed.
      ...(meeting.current.speaker?.source === 'queue'
        ? [{ event: 'queue:edit', payload: { id: meeting.current.speaker.id, type: 'question' } }]
        : []),
    ];
    return random.pick(isChair(meeting, person.key) ? [...anybody, ...chairs, ...chairs] : anybody);
  },
  api: send,
};

export const advanceAnyway = {
  name: 'try to move on when the meeting can’t',
  role: 'chair',
  timesPerMeeting: 1,
  fuel: 2,
  choose({ meeting, random }) {
    const { current, agenda: entries, poll } = meeting;
    const restart = { event: 'meeting:nextAgendaItem', payload: { currentAgendaItemId: null } };
    const start = {
      event: 'poll:start',
      payload: { options: [1, 2].map((n) => ({ emoji: '👍', label: `Option ${n}` })) },
    };
    // What is over can't come next, nor can what is under way, or a session.
    const isOver = ({ kind }, i) => kind === 'session' || i <= passed(meeting);
    const notToCome = running(meeting) ? entries.filter(isOver) : [];
    const ways = [
      ...(concluded(meeting) || entries.length === 0 ? [restart] : []),
      ...(running(meeting)
        ? [
            { event: 'agenda:delete', payload: { id: current.agendaItemId } },
            { event: 'agenda:setSavedQueue', payload: { id: current.agendaItemId, entries: [] } },
            {
              event: 'meeting:nextAgendaItem',
              payload: { currentAgendaItemId: current.agendaItemId, nextItemId: random.pick(notToCome).id },
            },
          ]
        : []),
      // Polls are for while an item is current.
      ...(poll || !running(meeting) ? [start] : []),
      ...(running(meeting) ? [] : [{ event: 'queue:undoNext', payload: { currentSpeakerEntryId: null } }]),
    ];
    return ways.length === 0 ? null : random.pick(ways);
  },
  api: send,
};

export const callNobody = {
  name: 'call the next speaker with nobody left',
  role: 'chair',
  timesPerMeeting: 1,
  fuel: 2,
  choose({ meeting }) {
    const { speaker } = meeting.current;
    if (!running(meeting) || speaker || meeting.queue.orderedIds.length > 0) return null;
    return { event: 'queue:next', payload: { currentSpeakerEntryId: null } };
  },
  api: send,
};

export const resign = {
  name: 'try to stop being a chair',
  role: 'chair',
  timesPerMeeting: 0.5,
  fuel: 2,
  choose: ({ person: { provider, accountId, admin } }) =>
    admin ? null : { event: 'meeting:removeChair', payload: { provider, accountId } },
  api: send,
};

export const pryIntoRequests = {
  name: 'try to dismiss somebody else’s poll request',
  timesPerMeeting: 0.5,
  fuel: 2,
  choose({ meeting, person, random, everything }) {
    if (isChair(meeting, person.key)) return null;
    const theirs = (everything.pollRequests ?? []).filter(({ requesterId }) => requesterId !== person.key);
    return theirs.length === 0 ? null : { event: 'poll:dismissRequest', payload: { id: random.pick(theirs).id } };
  },
  api: send,
};

// Once the meeting has concluded, "Everyone else sees nothing of it, and the server doesn't send it to them."
export const supportHiddenPoint = {
  name: 'try to +1 a point of order that only the chairs see',
  timesPerMeeting: 0.5,
  fuel: 2,
  choose({ person, random, everything }) {
    const hidden = (everything.pointsOfOrder ?? []).filter(
      (point) => !point.pending && !maySeePoint(everything, point, person.key),
    );
    if (hidden.length === 0) return null;
    return { event: 'pointOfOrder:support', payload: { id: random.pick(hidden).id, supported: true } };
  },
  api: send,
};

/** Messages that no version of the app has ever sent. */
const MALFORMED = [
  ['queue:remove', { id: '' }],
  ['queue:add', null],
  ['queue:add', { type: 'shout', topic: 'Louder' }],
  ['queue:add', { type: 'topic', topic: { text: 'An object' } }],
  ['queue:edit', { id: 7, topic: 'A number for an ID' }],
  ['queue:edit', []],
  ['queue:edit', { id: 'x' }],
  ['queue:support', { id: 'x' }],
  ['queue:abandon', {}],
  // It was one until points of order were taken out of the queue.
  ['queue:add', { type: 'point-of-order', topic: 'From an old page' }],
  ['pointOfOrder:raise', { reason: 7 }],
  ['pointOfOrder:edit', { id: 'x' }],
  ['pointOfOrder:remove', null],
  ['queue:reorder', { id: 'x', afterId: 'y', type: 'nonsense' }],
  ['poll:react', 'yes'],
  ['poll:request', { options: [] }],
  ['poll:request', { options: 'several' }],
  ['poll:dismissRequest', {}],
];

/** Longer than any field of its kind may be, which the app's own fields don't allow. */
const TOO_LONG = [
  ['pointOfOrder:raise', { reason: 'x'.repeat(1_501) }],
  ['poll:request', { topic: 'x'.repeat(751), options: [1, 2].map((n) => ({ emoji: '👍', label: `Option ${n}` })) }],
  ['poll:request', { options: [1, 2].map(() => ({ emoji: '👍', label: 'x'.repeat(201) })) }],
];

/** What a topic can't hold, in several lines, and the reason that is given. The app's own field for it has only 1. */
const STRUCTURED = [
  ['pointOfOrder:raise', { reason: '- Keep the name\n- Change it' }, /lists are not supported/i],
  ['pointOfOrder:raise', { reason: 'Keep the name.\n\nChange it.' }, /paragraphs are not supported/i],
];

/**
 * What only chairs could try: something far longer than a meeting could last, an edit to no conclusion in particular, and
 * a prologue or an epilogue with what it can't hold, which has the reason that is given too.
 */
const CHAIRS_NONSENSE = [
  [
    'agenda:setPrologue',
    { prologue: 'Read [the notes][notes].\n\n[notes]: https://example.com/notes' },
    /reference links are not supported/i,
  ],
  ['agenda:setEpilogue', { epilogue: 'Thank you.[^1]\n\n[^1]: All of you.' }, /footnotes are not supported/i],
  ['conclusion:edit', { conclusion: 'Of what?' }],
  ['agenda:add', { name: 'Without end', presenters: [], duration: 1e15 }],
  ['agenda:add', { name: 'Without end', presenters: [], duration: 100_000 }],
  ['session:add', { name: 'Without end', capacity: 1e15 }],
  ['agenda:setSavedQueue', { id: 'x', entries: Array(LIMITS.entries + 1).fill({ type: 'topic', topic: 'More' }) }],
  ['agenda:setSavedQueue', { id: 'x', entries: [{ type: 'shout', topic: 'Louder' }] }],
  ['meeting:nextAgendaItem', { currentAgendaItemId: null, continuation: { afterId: 'x', duration: 0.5 } }],
  ['meeting:nextAgendaItem', { currentAgendaItemId: null, continuation: { duration: 15 } }],
  ['meeting:nextAgendaItem', { currentAgendaItemId: null, nextItemId: 7 }],
];

export const sendNonsense = {
  name: 'send something malformed',
  timesPerMeeting: 1,
  fuel: 2,
  choose({ random, meeting, person }) {
    const chairs = isChair(meeting, person.key) ? CHAIRS_NONSENSE : [];
    const [event, payload, reason] = random.pick([
      ...MALFORMED,
      ...TOO_LONG,
      ...STRUCTURED,
      ...STRUCTURED,
      ...chairs,
      ...chairs,
    ]);
    return { event, payload, reason: reason?.source };
  },
  api: ({ link }, { event, payload, reason = '.' }) =>
    void link.send(event, payload, { refused: new RegExp(reason, 'i') }),
};
