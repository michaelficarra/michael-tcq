// Writing something that everybody can see is being written: a queue entry's
// topic, or the reason for a point of order. Both are added first, which shows
// everybody else that their author is writing, and are then saved or given up on.

import { DEFAULT_TEXT, Matching, POINT_OF_ORDER, unwrittenIn } from '../room.mjs';

/** Stands for an ID that the server has yet to give, in what a page should send. */
export const ANY = new Matching('anything', () => true);

// What is sent for each step. `type` is an entry's, or `POINT_OF_ORDER`.

/** The message that adds something. Without a `topic`, it's still to be written. */
export function adding({ type, topic, replyTo }) {
  if (type === POINT_OF_ORDER) return ['pointOfOrder:raise', topic === undefined ? {} : { reason: topic }];
  return [
    'queue:add',
    {
      type,
      ...(topic === undefined ? { pending: true } : { topic }),
      ...(replyTo === undefined ? {} : { currentTopicSpeakerId: replyTo }),
    },
  ];
}

/** The message that saves what has been written as the `topic` of `id`. */
export const saving = ({ type, topic }, id) =>
  type === POINT_OF_ORDER ? ['pointOfOrder:edit', { id, reason: topic }] : ['queue:edit', { id, topic }];

/** The message that gives up on writing the new entry, or the new point of order, `id`. */
export const abandoning = ({ type }, id) => [
  type === POINT_OF_ORDER ? 'pointOfOrder:abandon' : 'queue:abandon',
  { id },
];

/** The message that finishes writing `id`, however it `ending`s. */
const finishing = ({ ending, topic, ...params }, id) =>
  ending === 'cancel'
    ? abandoning(params, id)
    : saving({ ...params, topic: ending === 'keep' ? DEFAULT_TEXT[params.type] : topic }, id);

/** How often each way for writing something new to end comes up, next to the others. */
const ENDINGS = { save: 20, keep: 1, cancel: 2, 'cut off': 2 };

/** The same for what was left unwritten until later. */
const LATER_ENDINGS = { save: 6, keep: 1, cancel: 2 };

const pickEnding = (random, endings) => random.weighted(Object.keys(endings), (ending) => endings[ending]);

/**
 * The chance that somebody without a connection gives up on what they were
 * writing, which "leaves the queue once the connection is back".
 */
const GIVES_UP = 0.3;

/** The chance that somebody who uses the API is slow to finish what they are writing. */
const LEFT_UNFINISHED = 0.25;

/** Adding something, as `what(context)` gives it, or null if nothing can be added, and then writing it. */
export const composition = (what) => ({
  fuel: 2,
  choose(context) {
    const { random, person, meeting } = context;
    // Nobody has 2 things in front of them to write at once, unless it's in 2 tabs.
    if (person.usesBrowser && unwrittenIn(meeting, person.key).length > 0) return null;
    const added = what(context);
    if (!added) return null;
    const ending = pickEnding(random, ENDINGS);
    return {
      ...added,
      ending,
      takes: random.duration(6_000, 25_000),
      ...(ending === 'cut off' && { away: random.duration(3_000, 10 * 60_000), givesUp: random.chance(GIVES_UP) }),
    };
  },
  // Whoever is cut off has neither saved it nor given up on it.
  sends: (params) => [
    adding({ ...params, topic: undefined }),
    ...(params.ending === 'cut off' ? [] : [finishing({ ending: 'save', ...params }, ANY)]),
  ],
  async api({ link, person, random, pass, pause, loseConnection }, params) {
    const { ending, takes, away, givesUp } = params;
    const { answers } = link.send(...adding({ ...params, topic: undefined }));
    // Now and then, they leave it unfinished for long enough that others go on.
    await (random.chance(LEFT_UNFINISHED) ? pause(10 * takes) : pass(takes));
    const { entryId, pointOfOrderId } = answers[0] ?? {};
    const id = entryId ?? pointOfOrderId;
    // It may have been refused, or have gone in the meantime. Whoever has been called carries on from there.
    if (!unwrittenIn(link.state, person.key).some((one) => one.id === id)) return;
    if (ending === 'cut off') {
      await loseConnection(away);
      // It's sent once there is a connection to send it by.
      if (givesUp) link.send(...abandoning(params, id));
    } else link.send(...finishing(params, id));
  },
});

export const finishWriting = {
  name: 'finish what they had left unwritten',
  timesPerMeeting: 20,
  fuel: 2,
  choose({ meeting, person, random, content }) {
    const left = unwrittenIn(meeting, person.key);
    if (left.length === 0) return null;
    const { id, type } = random.pick(left);
    const topic = type === POINT_OF_ORDER ? content.topic(random) : content.entry(random, type);
    return { id, type, ending: pickEnding(random, LATER_ENDINGS), topic };
  },
  sends: (params) => [finishing(params, params.id)],
  api: ({ link }, params) => void link.send(...finishing(params, params.id)),
};
