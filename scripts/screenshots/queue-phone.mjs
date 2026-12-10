#!/usr/bin/env node
// queue-phone.png — the Queue tab on a phone, from a chair's perspective.
// Shows the one-row header (logo, meeting title, connection status, and
// avatar), the condensed now card, the start of the speaker queue, and,
// stacked at the foot of the screen, the entry buttons, the one-row chair
// dock (Next Speaker with its preview, and the ⋯ menu), and the bottom tab
// bar (Agenda · Queue · Log · More), which is in view while the queue
// hasn't been scrolled.
//
// The viewport is a 390×844 phone with touch, the width the phone layout
// is designed around, and the browser's clock is set 12 minutes into the
// item, so its timers read as a meeting under way. Viewed as `bakkot`, a
// chair.

import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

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
    { as: 'ljharb', topic: 'Web compatibility risk with the proposed method names' },
    { as: 'eemeli', topic: '👍 I support this. (EOM)' },
    {
      as: 'michaelficarra',
      topic: 'Spec text uses « » notation inconsistently here',
      type: 'question',
    },
    { as: 'domenic', topic: 'Coordination with the HTML spec for integration points' },
    { as: 'rkirsling', topic: 'Benchmark data from our engine prototype shows a 15% regression' },
  ],
});

const itemStart = Date.parse(chairSocket.getState().current.agendaItemStartTime);
const options = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  fixedTime: itemStart + (12 * 60 + 41) * 1000,
};

try {
  await runScreenshot('queue-phone', options, async ({ page, switchUser }) => {
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    // The compact dock's ⋯ renders only for a chair on a phone, so it
    // confirms both before we screenshot.
    await page.getByRole('button', { name: /^Chair actions/ }).waitFor();
  });
} finally {
  await chairSocket.close();
}
