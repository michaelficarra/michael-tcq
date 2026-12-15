// What admins do, in any meeting, whether or not they chair it. Deleting the
// meeting and restoring it happens to everybody, so that is in `attendance.mjs`.

import { isChair, keyOf } from '../room.mjs';
import { partOf } from './imports.mjs';
import { addChair } from './meeting.mjs';

/** What names somebody on the server's lists of people: a GitHub handle, or else their whole ID. */
export const referenceTo = (person) => (person.provider === 'github' ? person.handle : keyOf(person));

/** The same as the server writes it. */
const canonical = (person) => (person.provider === 'github' ? person.handle.toLowerCase() : keyOf(person));

export const appointAnyone = {
  name: 'add a chair, as an admin',
  role: 'admin',
  timesPerMeeting: 0.3,
  fuel: 2,
  choose: addChair.choose,
  api: addChair.api,
};

export const dismissAnyone = {
  name: 'remove a chair, as an admin',
  role: 'admin',
  timesPerMeeting: 0.3,
  fuel: 2,
  // Themselves included, and the last one as well, whom only an admin can remove.
  choose({ meeting, random }) {
    if (meeting.chairIds.length === 0) return null;
    const { provider, accountId } = meeting.users[random.pick(meeting.chairIds)];
    return { provider, accountId };
  },
  api: ({ link }, params) => void link.send('meeting:removeChair', params),
};

export const grantPremium = {
  name: 'give somebody premium',
  role: 'admin',
  isRequest: true,
  timesPerMeeting: 1,
  fuel: 2,
  choose({ random, everyone, premium, meeting }) {
    const others = everyone.filter((one) => !premium.has(keyOf(one)));
    // Chairs change the meeting the most, so theirs is the badge that's likeliest to get lost.
    const chairs = others.filter((one) => isChair(meeting, keyOf(one)));
    const chosen = chairs.length > 0 && random.chance(0.6) ? chairs : others;
    return chosen.length === 0 ? null : { username: referenceTo(random.pick(chosen)) };
  },
  api: ({ person, waitFor }, params) => waitFor(person.session.request('POST', '/api/admin/premium-users', params)),
};

export const revokePremium = {
  name: 'take somebody’s premium away',
  role: 'admin',
  isRequest: true,
  timesPerMeeting: 0.5,
  fuel: 2,
  choose({ random, everyone, premium }) {
    const having = everyone.filter((one) => premium.has(keyOf(one)));
    return having.length === 0 ? null : { username: canonical(random.pick(having)) };
  },
  api: ({ person, waitFor }, { username }) =>
    waitFor(person.session.request('DELETE', `/api/admin/premium-users/${encodeURIComponent(username)}`)),
  sends: ({ username }) => [[`DELETE /api/admin/premium-users/${encodeURIComponent(username)}`, undefined]],
};

export const watchDashboard = {
  name: 'watch the dashboard',
  role: 'admin',
  isRequest: true,
  isAlone: true,
  timesPerMeeting: 5,
  fuel: 1,
  choose: () => ({}),
  // What it says is checked against the rules in `httpRules.mjs`.
  async api({ person, waitFor }) {
    await waitFor(person.session.request('GET', '/api/admin/meetings'));
    await waitFor(person.session.request('GET', '/api/admin/diagnostics'));
    await waitFor(person.session.request('GET', '/api/admin/premium-users'));
  },
  sends: () => [],
};

export const trespass = {
  name: 'try what only admins can do',
  isRequest: true,
  timesPerMeeting: 0.5,
  fuel: 2,
  choose({ person, random, meeting, link }) {
    if (person.admin) return null;
    return random.pick([
      { method: 'GET', url: '/api/admin/meetings' },
      { method: 'GET', url: '/api/admin/diagnostics' },
      { method: 'GET', url: '/api/admin/premium-users' },
      { method: 'POST', url: '/api/admin/premium-users', body: { username: referenceTo(person) } },
      { method: 'DELETE', url: `/api/admin/premium-users/${encodeURIComponent(referenceTo(person))}` },
      { method: 'DELETE', url: `/api/admin/meetings/${link.meetingId}` },
      { method: 'POST', url: `/api/admin/meetings/${link.meetingId}/restore` },
      // Importing is for this meeting's chairs.
      ...(isChair(meeting, person.key)
        ? []
        : [
            { method: 'POST', url: partOf(link, 'read-agenda-file'), body: { source: '[]' } },
            {
              method: 'POST',
              url: partOf(link, 'import-agenda'),
              body: { entries: [{ type: 'topic', name: 'Mine' }] },
            },
          ]),
    ]);
  },
  api: ({ person, waitFor }, { method, url, body }) => waitFor(person.session.request(method, url, body)),
};
