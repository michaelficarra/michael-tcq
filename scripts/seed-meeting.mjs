#!/usr/bin/env node
//
// Seed a meeting with sample data for development/demo purposes.
//
// Picks random TC39 members as chairs and agenda item presenters, selects
// a random subset of plausible agenda topics and queue items, creates
// a meeting, and populates it with agenda items, sessions, somebody who is
// speaking, and a speaker queue whose EOM entries others have +1'd.
//
// Each user's events are paced to stay within the server's per-user rate
// limit on Socket.IO events, so a large agenda takes a few seconds longer
// to seed rather than failing.
//
// Requires the server to be running on localhost:3000.
//
// Usage:
//   node scripts/seed-meeting.mjs

import { actAs, assertServerRunning, createMeeting, joinMeeting } from './lib/meetingClient.mjs';
import { AGENDA, MEMBERS, QUEUE_TOPICS, SESSIONS, STATEMENTS } from './lib/sampleContent.mjs';

const SERVER = 'http://localhost:3000';

await assertServerRunning(SERVER);

// Fisher-Yates shuffle in place
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function randRange(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// We need up to 20 random people to play roles as chairs and presenters.
const PEOPLE = shuffle([...MEMBERS]).slice(0, 20);

const topicCount = randRange(12, 25);
const sessionCount = randRange(2, 6);
const queueCount = randRange(6, 15);

// Entries that are awkward to lay out, which every seeded meeting has, so that
// whoever changes how the agenda or a dialog looks comes across them. They are
// the second and third items, and so are soon named in the Next agenda item
// dialog, while the last session has no items.
const awkwardAgenda = [
  { name: 'Open discussion', duration: 15, presenterCount: 0 },
  {
    name:
      'Normative: make `Intl.DateTimeFormat.prototype.formatRangeToParts` and `Temporal.ZonedDateTime.prototype' +
      '.toLocaleString` agree on the order in which they read their options, on what they do with a time zone that is ' +
      'given twice, and on the error that they throw for a calendar that the locale doesn’t have',
    duration: 30,
    presenterCount: 3,
  },
];
const emptySession = { name: 'Overflow, if needed', capacity: 60 };

// The reports that meetings start with, some topics, and what they end with.
const {
  opening,
  topics,
  pauses: [callForNoteTakers],
  closing,
} = AGENDA;
const selectedAgenda = [...opening, ...shuffle([...topics]).slice(0, topicCount), ...closing];
selectedAgenda.splice(1, 0, ...awkwardAgenda);

// Sessions are NOT shuffled — keeping their pool order preserves the
// Day 1/2/3 sequencing. The items are spread evenly over them, and each but the
// first starts by finding somebody to take notes.
const selectedSessions = SESSIONS.slice(0, sessionCount).map((session, i) => {
  const startOf = (n) => Math.floor((n * selectedAgenda.length) / sessionCount);
  const items = selectedAgenda.slice(startOf(i), startOf(i + 1));
  return { ...session, items: i === 0 ? items : [{ ...callForNoteTakers, presenterCount: 0 }, ...items] };
});
const agendaCount = selectedSessions.reduce((sum, { items }) => sum + items.length, 0);

// Entries of each type, and statements marked EOM, in about the proportions that
// real queues have them.
const unused = {
  topic: shuffle([...QUEUE_TOPICS.topic]),
  reply: shuffle([...QUEUE_TOPICS.reply]),
  question: shuffle([...QUEUE_TOPICS.question]),
  statement: shuffle(STATEMENTS.map((statement) => `${statement} (EOM)`)),
};
const selectedQueue = Array.from({ length: queueCount }, () => {
  const r = Math.random();
  const type = r < 0.1 ? 'question' : r < 0.45 ? 'reply' : 'topic';
  const isStatement = type !== 'question' && Math.random() < 0.25;
  return { type, topic: unused[isStatement ? 'statement' : type].pop() };
});

console.log(
  `Seeding meeting with ${agendaCount} agenda items, ${sessionCount + 1} sessions, and ${queueCount} queue entries`,
);

// --- Seeding --------------------------------------------------------------

const chairs = PEOPLE.slice(0, 3);
const meetingId = await createMeeting(SERVER, { chairs, title: 'TC39 112th plenary' });
console.log(`Created meeting: ${meetingId} (chairs: ${chairs.join(', ')})`);

const chair = await joinMeeting(SERVER, meetingId, chairs[0]);

// Prologue + epilogue: seed both so the agenda tab has non-empty
// example block-markdown content in dev mode. The strings exercise a
// representative chunk of the allowlist (headings, lists, inline
// links, raw `<details>`/`<summary>`).
await chair.act(
  'agenda:setPrologue',
  {
    prologue:
      '# Welcome\n\nA few notes before we start:\n\n- Please mute when not speaking.\n- Add yourself to the queue rather than interrupting.\n- Raise a **point of order** if something is wrong with the meeting itself, such as the sound.',
  },
  'agenda:prologueSet',
);
await chair.act(
  'agenda:setEpilogue',
  {
    epilogue:
      '<details><summary>Post-meeting reminders</summary>\n\n- File issues for anything we deferred.\n- Action items go in the meeting notes.\n\n</details>',
  },
  'agenda:epilogueSet',
);

/** Most agenda items have one presenter. Some have nobody yet, and some have two or three. */
function choosePresenterCount() {
  const r = Math.random();
  return r < 0.05 ? 3 : r < 0.2 ? 2 : r < 0.4 ? 0 : 1;
}

// Each entry goes after the one before it, as none has a place given.
for (const { name: sessionName, capacity, items } of selectedSessions) {
  await chair.act('session:add', { name: sessionName, capacity }, 'agenda:added');
  for (const { name, duration, presenterCount = choosePresenterCount() } of items) {
    const presenters = shuffle([...PEOPLE])
      .slice(0, presenterCount)
      .map((handle) => ({ handle }));
    // An item without a curated duration has no estimate.
    await chair.act('agenda:add', { name, presenters, duration }, 'agenda:added');
  }
}
await chair.act('session:add', emptySession, 'agenda:added');

// Start the meeting, on the first item.
await chair.act('meeting:nextAgendaItem', { currentAgendaItemId: null }, 'agenda:advanced');

// Somebody queues, and is called to speak, so that there is something to reply to.
const firstSpeaker = PEOPLE[randRange(0, PEOPLE.length - 1)];
await actAs(chair, firstSpeaker, 'queue:add', { type: 'topic', topic: unused.topic.pop() }, 'queue:added');
const currentSpeakerEntryId = chair.getState().current.speaker?.id ?? null;
await chair.act('queue:next', { currentSpeakerEntryId }, 'speaker:advanced');
const currentTopicSpeakerId = chair.getState().current.topic.speakerId;

// Each queue entry is by someone chosen at random, and, if it is marked EOM,
// between 1 and 4 others +1 it.
for (const { type, topic } of selectedQueue) {
  const author = PEOPLE[randRange(0, PEOPLE.length - 1)];
  const { entry } = await actAs(chair, author, 'queue:add', { type, topic, currentTopicSpeakerId }, 'queue:added');
  if (!entry.eom) continue;
  const others = PEOPLE.filter((username) => username !== author);
  for (const supporter of shuffle(others).slice(0, randRange(1, 4))) {
    await actAs(chair, supporter, 'queue:support', { id: entry.id, supported: true }, 'queue:supported');
  }
}

const { agenda, queue, users } = chair.getState();
chair.close();

const sessions = agenda.filter((entry) => entry.kind === 'session').length;
console.log(`
Meeting seeded successfully!

  Agenda items:     ${agenda.length - sessions}
  Sessions:         ${sessions}
  Queue entries:    ${queue.orderedIds.length}
`);
for (const [i, id] of queue.orderedIds.entries()) {
  const { type, eom, topic, userId, supporters } = queue.entries[id];
  const plusOnes = supporters ? ` +${supporters.length}` : '';
  console.log(`    ${i + 1}. [${type}]${eom ? ' [EOM]' : ''} ${topic} (${users[userId].name})${plusOnes}`);
}
console.log(`
  URL: http://localhost:5173/meeting/${meetingId}
`);
