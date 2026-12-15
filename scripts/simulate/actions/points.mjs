// What people do with points of order.

import { LIMITS, POINT_OF_ORDER, isChair } from '../room.mjs';
import { composition } from './writing.mjs';

const pointsIn = ({ pointsOfOrder = [] }) => pointsOfOrder;
const ownPoint = ({ meeting, person }) => pointsIn(meeting).find(({ userId }) => userId === person.key);

/** Whether somebody's page has `point` open for them to write, when it offers Cancel rather than anything to take it down with. */
const isWriting = ({ person, link }, { id }) => person.usesBrowser === true && link.isWriting(id);

export const raisePoint = {
  name: 'raise a point of order',
  // There may be 1 in a meeting, or 5 as the sound fails.
  timesPerMeeting: 5,
  ...composition((context) => {
    const { meeting, random, content } = context;
    // "Each person, chairs included, can have 1 up at a time."
    if (ownPoint(context) || pointsIn(meeting).length >= LIMITS.pointsOfOrder) return null;
    return { type: POINT_OF_ORDER, topic: content.reason(random) };
  }),
};

export const editPoint = {
  name: 'edit their point of order',
  timesPerMeeting: 1,
  fuel: 2,
  choose(context) {
    const own = ownPoint(context);
    if (!own || own.pending) return null;
    const { content, random } = context;
    return { id: own.id, reason: content.revision(random, { topic: own.reason }) };
  },
  api: ({ link }, params) => void link.send('pointOfOrder:edit', params),
};

export const withdrawPoint = {
  name: 'withdraw their point of order',
  timesPerMeeting: 1,
  fuel: 2,
  choose(context) {
    const own = ownPoint(context);
    // "To a chair, Done replaces Withdraw on their own."
    if (!own || isChair(context.meeting, context.person.key)) return null;
    return isWriting(context, own) ? null : { id: own.id };
  },
  api: ({ link }, params) => void link.send('pointOfOrder:remove', params),
};

export const dealWithPoint = {
  name: 'take down a point of order',
  role: 'chair',
  timesPerMeeting: 5,
  fuel: 2,
  choose(context) {
    const { meeting, random } = context;
    const points = pointsIn(meeting).filter((point) => !isWriting(context, point));
    return points.length === 0 ? null : { id: random.pick(points).id };
  },
  api: ({ link }, params) => void link.send('pointOfOrder:remove', params),
};

export const supportPoint = {
  name: '+1 a point of order, or withdraw it',
  timesPerMeeting: 15,
  fuel: 1,
  choose({ meeting, person, random }) {
    const points = pointsIn(meeting).filter(({ userId, pending }) => !pending && userId !== person.key);
    if (points.length === 0) return null;
    const { id, supporters = [] } = random.pick(points);
    return { id, supported: !supporters.includes(person.key) };
  },
  api: ({ link }, params) => void link.send('pointOfOrder:support', params),
};
