// What people do with polls, and with requests for them.

import { isChair, running } from '../room.mjs';

export const vote = {
  name: 'vote, or withdraw a vote',
  timesPerMeeting: 60,
  fuel: 1,
  choose({ meeting: { poll }, person, random }) {
    if (!poll) return null;
    const { id } = random.pick(poll.options);
    return {
      optionId: id,
      reacted: !poll.reactions.some(({ optionId, userId }) => optionId === id && userId === person.key),
    };
  },
  api: ({ link }, params) => void link.send('poll:react', params),
};

export const startPoll = {
  name: 'start a poll',
  role: 'chair',
  timesPerMeeting: 3,
  fuel: 5,
  choose: ({ meeting, random, content }) => (meeting.poll || !running(meeting) ? null : content.poll(random)),
  api: ({ link }, params) => void link.send('poll:start', params),
};

export const stopPoll = {
  name: 'stop the poll',
  role: 'chair',
  timesPerMeeting: 3,
  fuel: 5,
  choose: ({ meeting }) => (meeting.poll ? {} : null),
  api: ({ link }) => void link.send('poll:stop'),
};

export const requestPoll = {
  name: 'request a poll, or revise a request',
  // Moving on withdraws every request, so there have to be many for any to wait while something else happens.
  timesPerMeeting: 8,
  fuel: 2,
  choose({ meeting, person, random, content }) {
    if (isChair(meeting, person.key)) return null;
    const poll = content.poll(random);
    const own = meeting.pollRequests?.find(({ requesterId }) => requesterId === person.key);
    // Only a new request has to wait for the poll that is running.
    if (!own) return running(meeting) && !meeting.queue.closed && !meeting.poll ? poll : null;
    // They keep the emoji that they chose, and change the wording.
    const options = own.options.map(({ emoji, label }, i) => ({ emoji, label: poll.options[i]?.label ?? label }));
    return { ...poll, options };
  },
  api: ({ link }, params) => void link.send('poll:request', params),
};

export const withdrawRequest = {
  name: 'withdraw a poll request',
  timesPerMeeting: 0.5,
  fuel: 2,
  // A chair has every request to review or dismiss, including any of their own from before they were one.
  choose({ meeting, person }) {
    if (isChair(meeting, person.key)) return null;
    const own = meeting.pollRequests?.find(({ requesterId }) => requesterId === person.key);
    return own ? { id: own.id } : null;
  },
  api: ({ link }, params) => void link.send('poll:dismissRequest', params),
};

export const approveRequest = {
  name: 'approve a poll request',
  role: 'chair',
  timesPerMeeting: 1,
  fuel: 5,
  choose({ meeting, random }) {
    if (!meeting.pollRequests?.length || meeting.poll) return null;
    const { id, topic, options, multiSelect } = random.pick(meeting.pollRequests);
    const kept = options.length > 2 && random.chance(0.3) ? options.slice(1) : options;
    return { id, topic: topic ?? '', multiSelect, options: kept.map(({ emoji, label }) => ({ emoji, label })) };
  },
  api: ({ link }, params) => void link.send('poll:approveRequest', params),
};

export const dismissRequest = {
  name: 'dismiss a poll request',
  role: 'chair',
  timesPerMeeting: 0.5,
  fuel: 2,
  choose: ({ meeting, random }) => (meeting.pollRequests?.length ? { id: random.pick(meeting.pollRequests).id } : null),
  api: ({ link }, params) => void link.send('poll:dismissRequest', params),
};
