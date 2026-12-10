#!/usr/bin/env node
// queue-participant.png — the Queue tab from a participant's
// perspective, partway through a discussion. Chair controls (Next
// Speaker, agenda advance) are hidden; the speaker-controls toolbar shows
// the participant's own queue-entry buttons.
//
// Kevin Gibbons (`bakkot`) has raised a topic and Michael Ficarra is
// replying to it, so the now card labels the turn a Reply and, below the
// speaker, gives the topic under discussion with its author and timer.
// The queue-participant and queue-chair shots between them show both of
// the card's states: a presenter's opening turn there, a reply here.
//
// Viewed as `domenic`, a regular participant (not in chairs) who has
// their own queue entry — the teal "own entry" left border is the
// visible distinguishing detail vs. the chair view. `domenic` and 3
// others have +1'd the EOM entry, showing the pressed 👍 and the stack
// of supporters' avatars, led by the viewer's teal-ringed one. Height
// ~840 fits the now card, the speaker controls, and the whole of every
// queue entry.

import { getUrls, runScreenshot } from './lib.mjs';
import { addQueueEntryAs, populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'bakkot',
  agenda: [
    {
      name: 'Iterator helpers for Stage 4',
      presenters: ['michaelficarra'],
      duration: 30,
    },
    {
      name: 'Pattern matching for Stage 2.7',
      presenters: ['hax'],
      duration: 45,
    },
  ],
  start: true,
  queue: [
    { as: 'bakkot', topic: 'Memory overhead of deeply chained lazy iterators' },
    { as: 'hax', topic: 'Coordination with the HTML spec for integration points' },
    { as: 'rkirsling', topic: 'Benchmark data from our engine prototype shows a 15% regression' },
    { as: 'domenic', topic: 'I would like to see test262 tests before we advance' },
    {
      as: 'ljharb',
      topic: '+1 for Stage 2.7 <EOM>',
      // 4 in all, so every avatar shows and no "+N" overflow appears
      // beside an entry that is itself a +1. None is the primary chair:
      // most scripts seed their meetings as `bakkot`, back to back, so each
      // extra event as `bakkot` brings later scripts closer to the server's
      // per-user rate limit, and a refused event hangs `populate`.
      supporters: ['michaelficarra', 'domenic', 'rkirsling', 'hax'],
    },
  ],
  // Calls Kevin's topic, then the reply to it.
  advancePastSpeakers: 1,
  responses: [{ as: 'michaelficarra', topic: 'We measured this; overhead is one allocation per helper' }],
});

try {
  // A clarifying question sorts ahead of a reply, so had it been queued with
  // the others, calling the next speaker would have called it instead.
  await addQueueEntryAs(serverUrl, meetingId, chairSocket, 'shvaikalesh', {
    type: 'question',
    topic: 'Should the static method live on the constructor or a namespace?',
  });

  await runScreenshot('queue-participant', { viewport: { width: 800, height: 840 } }, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('domenic');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    // Wait for the speaker-controls toolbar — visible to all participants.
    await page.getByRole('group', { name: 'Queue entry types' }).waitFor();
  });
} finally {
  await chairSocket.close();
}
