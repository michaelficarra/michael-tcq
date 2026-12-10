#!/usr/bin/env node
// presentation-mode.png — the Queue tab in presentation mode, as a
// projector shows it: the now card and the head of the queue in type that
// grows with the screen, and no controls.
//
// The viewport is 16:9, like a projector, at the 800px width of the other
// shots, so the stage is drawn at the scale a 1920×1080 screen gives it,
// shrunk. The third agenda item is running with Kevin Gibbons (`bakkot`)
// speaking; a reply and 6 new topics wait, one of them an EOM with +1s, more
// than fit below the now card, so the queue ends with "+ N more".
//
// Every other script seeds its meeting as `bakkot`; this one seeds it as
// `ljharb`, to keep `bakkot`'s events under the per-user rate limit across
// the run.

import { getUrls, runScreenshot } from './lib.mjs';
import { addQueueEntryAs, populate, supportQueueEntryAs } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chairSocket } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['ljharb', 'bakkot', 'michaelficarra'],
  primaryChair: 'ljharb',
  agenda: [
    { name: 'Opening, welcome, and roll call', presenters: ['ljharb'], duration: 10 },
    { name: 'Report from the ECMA-262 editors', presenters: ['michaelficarra'], duration: 15 },
    { name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 },
    { name: 'Pattern matching for Stage 2.7', presenters: ['hax'], duration: 45 },
  ],
  start: true,
  advancePastAgendaItems: 2,
});

try {
  // Advancing the agenda clears the queue, so the speaker and the queue are
  // seeded only now that the third item is running.
  await addQueueEntryAs(serverUrl, meetingId, chairSocket, 'bakkot', {
    type: 'topic',
    topic: 'Memory overhead of deeply chained lazy iterators',
  });
  // The item's presenter holds the floor as it starts; call Kevin after them.
  await chairSocket.emitWithAckAndWait(
    'queue:next',
    { currentSpeakerEntryId: chairSocket.getState().current?.speaker?.id ?? null },
    'speaker:advanced',
  );
  await addQueueEntryAs(serverUrl, meetingId, chairSocket, 'michaelficarra', {
    type: 'reply',
    topic: 'We measured this; overhead is one allocation per helper',
    currentTopicSpeakerId: chairSocket.getState().current.topic.speakerId,
  });
  for (const [as, topic] of [
    ['ljharb', 'Web compatibility risk with the proposed method names'],
    ['eemeli', '👍 I support this. <EOM>'],
    ['domenic', 'Coordination with the HTML spec for integration points'],
    ['rkirsling', 'Benchmark data from our engine prototype shows a 15% regression'],
    ['syg', 'Have we considered the interaction with async iterator helpers?'],
    ['littledan', 'How does this interact with the explicit resource management proposal?'],
  ]) {
    const added = await addQueueEntryAs(serverUrl, meetingId, chairSocket, as, { type: 'topic', topic });
    if (as === 'eemeli') {
      for (const supporter of ['domenic', 'rkirsling', 'hax']) {
        await supportQueueEntryAs(serverUrl, meetingId, chairSocket, supporter, added.entry.id);
      }
    }
  }

  await runScreenshot(
    'presentation-mode',
    { viewport: { width: 800, height: 450 } },
    async ({ page, context, switchUser }) => {
      // Presentation mode asks for fullscreen, which a headless browser may
      // grant, refuse, or end on its own; answer for it, so that only the
      // `f` key decides whether the page presents.
      await context.addInitScript(() => {
        Element.prototype.requestFullscreen = () => Promise.resolve();
        Document.prototype.exitFullscreen = () => Promise.resolve();
      });
      await page.goto(`${clientUrl}/`);
      await switchUser('domenic');
      await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
      await page.getByRole('group', { name: 'Queue entry types' }).waitFor();
      await page.locator('body').press('f');
      await page.getByRole('navigation', { name: 'Main navigation' }).waitFor({ state: 'detached' });
      await page.getByText(/^\+ \d+ more$/).waitFor();
    },
  );
} finally {
  await chairSocket.close();
}
