// How chairs bring in an agenda that somebody has written already (see
// `agendaSite.mjs`): the server reads it, and then they choose what to add from
// it. These are requests rather than messages, and wait for the site and for
// whoever has to be looked up, while everybody else goes on.

import { Reading } from '../reading.mjs';

const hasSessions = ({ agenda }) => agenda.some(({ kind }) => kind === 'session');

/** The address of a part of an import into the meeting that `link` is in. */
export const partOf = ({ meetingId }, part) => `/api/meetings/${meetingId}/${part}`;

/** How often each way of choosing comes up, next to the others. */
const WAYS = { suggested: 8, pressed: 6, all: 1, cancelled: 1.5 };

/** The chance that somebody using the API takes their time over what they are asked. */
const CONSIDERS = 0.4;

/**
 * What somebody picks from an agenda that they have yet to see: what is
 * `suggested`, that with a few rows changed, `all` of it, or nothing, if they
 * have `cancelled` it.
 */
function choosePicks(random) {
  const way = random.weighted(Object.keys(WAYS), (one) => WAYS[one]);
  return { [way]: way === 'pressed' ? Array.from({ length: random.int(1, 4) }, () => random.next()) : true };
}

/** Importing by `part` from what `sourceOf` gives, once it's read. */
const importing = (part, sourceOf) => ({
  sends: (params, { link }) => [[`POST ${partOf(link, part)}`, sourceOf(params)]],
  async api({ link, person: { session }, random, waitFor, pass, pause }, params) {
    const { picks, slots } = params;
    const { status, body } = await waitFor(session.request('POST', partOf(link, part), sourceOf(params)));
    if (status !== 200 || picks.cancelled) return;
    const reading = new Reading(body.entries);
    const { agenda } = link.seen;
    for (const at of reading.toPress(picks, agenda)) reading.press(at, agenda);
    await (random.chance(CONSIDERS) ? pause(random.duration(20_000, 3 * 60_000)) : pass(5_000));
    const entries = reading.chosen(link.seen.agenda);
    if (entries.length === 0) return;
    const added = { entries, ...(slots ? { slotIntoSessions: true } : {}) };
    await waitFor(session.request('POST', partOf(link, 'import-agenda'), added));
  },
});

export const importFromUrl = {
  name: 'import an agenda from its address',
  role: 'chair',
  isRequest: true,
  timesPerMeeting: 1,
  timesBeforehand: 4,
  fuel: 10,
  choose: ({ random, meeting, person }) => ({
    // Late slides and new items change the source, and somebody imports it again.
    again: person.imported !== undefined && random.chance(0.5),
    slots: hasSessions(meeting) && random.chance(0.5),
    picks: choosePicks(random),
  }),
  /** Publish what is to be imported, once it's certain that it will be. */
  prepare({ random, site, names, person }, { again, slots, picks }) {
    const isSame = again && random.chance(0.3);
    const url = isSame ? person.imported : site.publish(random, names, again ? person.imported : undefined);
    person.imported = url;
    return { url, slots, picks };
  },
  ...importing('read-agenda', ({ url }) => ({ url })),
};

export const importFromFile = {
  name: 'import an agenda from a file',
  role: 'chair',
  isRequest: true,
  timesPerMeeting: 0.5,
  timesBeforehand: 2,
  fuel: 10,
  choose: ({ random }) => ({ picks: choosePicks(random) }),
  // Somebody may have exported the agenda, for others to import it again.
  prepare: ({ random, site, names }, { picks }) => ({
    source: site.shared && random.chance(0.4) ? site.shared : site.write(random, names),
    picks,
  }),
  ...importing('read-agenda-file', ({ source }) => ({ source })),
};
