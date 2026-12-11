#!/usr/bin/env node
// agenda-beside-queue.png — the Queue tab in a wide window, with the
// abbreviated agenda open beside the queue, as it is when the page loads.
//
// The agenda starts at the current session, the second of 3, with its
// finished item faded and the current one highlighted over its progress bar.
// The session runs past its capacity, so its header and its last item are
// marked in red.
//
// Viewed as `domenic`, a participant, who presents an item still to come,
// has an entry in the queue, and has hidden the running poll: the bar above
// the entry buttons brings it back.
//
// 1280px wide, unlike the README's other shots, since the agenda needs at
// least 1152px. The browser's clock is set 12 minutes into the item, as in
// queue-chair.png. Seeded as `ljharb`, as presentation-mode.png is, to keep
// `bakkot`'s events under the per-user rate limit across the run.

import { getUrls, runScreenshot } from './lib.mjs';
import { addQueueEntryAs, populate, reactToPollAs } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['ljharb', 'bakkot', 'syg'],
  primaryChair: 'ljharb',
  agenda: [
    { name: 'Report from the ECMA-262 editors', presenters: ['syg'], duration: 20 },
    // The 2nd session starts here.
    { name: 'Set methods: Stage 4 normative fix', presenters: ['bakkot'], duration: 20 },
    { name: 'Iterator helpers for Stage 4', presenters: ['bakkot'], duration: 30 },
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
    { name: 'Temporal Stage 4 readiness', presenters: ['domenic'], duration: 30 },
    // The 3rd session starts here.
    { name: 'Decimal for Stage 2', presenters: ['rkirsling'], duration: 30 },
    { name: 'Async context for Stage 3', presenters: ['hax'], duration: 30 },
    { name: 'Structs for Stage 2', presenters: ['rkirsling'], duration: 45 },
    { name: 'Import attributes for Stage 4', presenters: ['bakkot'], duration: 15 },
    { name: 'Summary of decisions and action items', presenters: ['ljharb'], duration: 10 },
  ],
  sessions: [
    { name: 'Day 1 — Morning', capacity: 90, afterIndex: -1 },
    { name: 'Day 1 — Afternoon', capacity: 120, afterIndex: 0 },
    { name: 'Day 2 — Morning', capacity: 150, afterIndex: 4 },
  ],
  start: true,
  advancePastAgendaItems: 2,
  tookMinutes: [22, 18],
});

const itemStart = Date.parse(chairSocket.getState().current.agendaItemStartTime);
const options = { viewport: { width: 1280, height: 760 }, fixedTime: itemStart + (12 * 60 + 41) * 1000 };

try {
  for (const [username, type, topic] of [
    ['hax', 'topic', 'Memory overhead of deeply chained lazy iterators'],
    ['rkirsling', 'topic', 'Web compatibility risk with the proposed method names'],
    ['domenic', 'topic', 'I would like to see test262 tests before we advance'],
  ]) {
    await addQueueEntryAs(serverUrl, meetingId, chairSocket, username, { type, topic });
  }
  // Calls hax, whose topic the question is then about.
  await chairSocket.emitWithAckAndWait(
    'queue:next',
    { currentSpeakerEntryId: chairSocket.getState().current.speaker?.id ?? null },
    'speaker:advanced',
  );
  await addQueueEntryAs(serverUrl, meetingId, chairSocket, 'shvaikalesh', {
    type: 'question',
    topic: 'Does flatMap close the inner iterator early?',
  });
  await chairSocket.emitAndWait(
    'poll:start',
    {
      topic: 'Should iterator helpers advance to Stage 4?',
      multiSelect: false,
      options: [
        { emoji: '👍', label: 'Yes' },
        { emoji: '👎', label: 'No' },
        { emoji: '🤷', label: 'Abstain' },
      ],
    },
    'poll:started',
  );
  const [yes] = chairSocket.getState().poll.options;
  for (const username of ['hax', 'rkirsling', 'shvaikalesh']) {
    await reactToPollAs(serverUrl, meetingId, chairSocket, username, yes.id);
  }

  await runScreenshot('agenda-beside-queue', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    const poll = page.getByRole('dialog', { name: 'Active poll' });
    await poll.getByRole('button', { name: 'Hide' }).click();
    await poll.waitFor({ state: 'hidden' });
    await page.getByRole('complementary', { name: 'Agenda' }).waitFor();
    await page.getByText('Does flatMap close the inner iterator early?').waitFor();
    // Hide's click leaves the pointer over the queue, which would shade an entry.
    await page.mouse.move(0, 0);
  });
} finally {
  await chairSocket.close();
}
