// Builds the meetings that the flows take place in. Pure Node: the people in
// them are clients from `scripts/lib/meetingClient.mjs`.
//
// Each is midway through a plenary, as most are when they are opened: a real
// TC39 agenda, of which some items have concluded, so that the Log has
// something in it, and a queue. Nothing in them is random, so that every run
// measures the same meeting.

import { readFileSync } from 'node:fs';
import { DEFAULT_POLL_OPTIONS, DEV_USERS } from '@tcq/shared';
import { createMeeting, joinMeeting, signIn } from '../lib/meetingClient.mjs';
import { addQueueEntryAs, advanceAgenda, advanceSpeaker, reactToPollAs } from '../screenshots/seed.mjs';

/** The agenda of TC39's plenary of May 2026, as the server's parser reads it. */
const AGENDA = JSON.parse(
  readFileSync(new URL('../../packages/server/src/test/fixtures/agendas/2026-05.parsed.json', import.meta.url), 'utf8'),
);

/** Who is in the meeting. TC39 members, as they have names of every length. */
const PARTICIPANTS = DEV_USERS.slice(0, 24).map(({ login }) => login);

const TOPICS = [
  'Web compatibility risk with the proposed method names',
  'Memory overhead of deeply chained iterators',
  'How does this interact with `AsyncContext`?',
  'Coordination with the HTML spec for integration points',
  'Benchmarks from our prototype show a **15%** regression in the *common* case',
  'Precedent in [Temporal](https://tc39.es/proposal-temporal/docs/) for rejecting mixed options',
  'Should this throw a `TypeError` or a `RangeError`?',
  'We would like to see test262 coverage before this advances',
  'Implementation experience from a polyfill used by about 40 of our customers over the last year and a half',
  '👍 I support this. (EOM)',
];

const CONCLUSIONS = [
  'Consensus to **advance**, with reviewers to be assigned and test262 tests to follow.',
  'No consensus. The champions will return with a smaller API at a later meeting.',
  'Presented for information, with nothing to decide.',
];

/** How much is in a meeting. */
export const MEETING_SIZES = {
  /** What a plenary has come to by its second day. The budgets are for this one. */
  standard: { agendaCopies: 1, concluded: 12, topicsPerItem: 2, queued: 15 },
  /** Several times more than any meeting has had, to show what gets slower as one grows. */
  large: { agendaCopies: 6, concluded: 60, topicsPerItem: 5, queued: 150 },
};

/** How many items there are between one session header and the next. */
const ITEMS_PER_SESSION = 8;

/** The agenda in the format of an import, with session headers, `copies` times over. */
function agendaEntries(copies) {
  const items = Array.from({ length: copies }, () => AGENDA).flat();
  return items.flatMap((item, i) => {
    const topic = { type: 'topic', ...item };
    if (i % ITEMS_PER_SESSION !== 0) return [topic];
    return [{ type: 'session', name: `Session ${i / ITEMS_PER_SESSION + 1}`, capacity: 120 }, topic];
  });
}

/**
 * Build a meeting of a size in `MEETING_SIZES`, chaired by `chairName`, who
 * must be nobody's chair yet, as each user can create only a few meetings. Any
 * number can be built at once.
 *
 * Resolves with the chair's client, which is still in the meeting. The caller
 * must `close()` it.
 */
export async function buildMeeting(serverUrl, size, chairName) {
  const { agendaCopies, concluded, topicsPerItem, queued } = MEETING_SIZES[size];
  const id = await createMeeting(serverUrl, { chairs: [chairName], title: 'TC39 114th plenary' });

  const imported = await fetch(`${serverUrl}/api/meetings/${id}/import-agenda`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: await signIn(serverUrl, chairName) },
    body: JSON.stringify({ entries: agendaEntries(agendaCopies) }),
  });
  if (!imported.ok) throw new Error(`Importing the agenda: ${imported.status} ${await imported.text()}`);

  const chair = await joinMeeting(serverUrl, id, chairName);

  let added = 0;
  const addTopic = () => {
    const i = added++;
    return addQueueEntryAs(chair, PARTICIPANTS[i % PARTICIPANTS.length], {
      type: 'topic',
      topic: TOPICS[i % TOPICS.length],
    });
  };

  await advanceAgenda(chair);
  for (let i = 0; i < concluded; i++) {
    for (let j = 0; j < topicsPerItem; j++) {
      await addTopic();
      await advanceSpeaker(chair);
    }
    await advanceAgenda(chair, CONCLUSIONS[i % CONCLUSIONS.length]);
  }
  for (let i = 0; i < queued; i++) await addTopic();

  return chair;
}

/** Start a poll that `voters` of the participants have voted in. Resolves once they have. */
export async function runPoll(chair, voters = 5) {
  const { poll } = await chair.act(
    'poll:start',
    { topic: 'Advance to Stage 3?', multiSelect: false, options: DEFAULT_POLL_OPTIONS },
    'poll:started',
  );
  for (const [i, voter] of PARTICIPANTS.slice(0, voters).entries()) {
    await reactToPollAs(chair, voter, poll.options[i % poll.options.length].id);
  }
}
