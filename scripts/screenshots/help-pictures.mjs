#!/usr/bin/env node
// The pictures in the Help tab's guide, rather than a README screenshot:
// `queue-light.png`, `queue-dark.png`, and their high contrast counterparts
// in `packages/client/src/assets/help/` (HELP_PICTURES_DIR), the Queue tab in
// each theme that the app can be drawn in, which the guide's
// “What's Happening Now” section shows in the theme the reader uses.
//
// Each picture is a small window's Queue tab, without the navigation bar:
// the now card, a short queue, and the entry buttons along the bottom.
// Numbered badges are drawn on the edges of the parts that section's
// numbered list describes, in the same order:
//
//   1. the current agenda item and its bar (the “Agenda Item” region),
//   2. the speaker, with the topic they are replying to (“Speaking”),
//   3. who is up next (“Up Next”), and
//   4. the entry buttons (the “Queue entry types” group).
//
// Keep that list in HelpPanel.tsx in step with these badges. The badges are
// placed from where those parts are drawn, so they follow the layout when
// the pictures are regenerated.
//
// The scene is queue-participant.png's: Michael Ficarra, the item's
// presenter, replies to Kevin Gibbons's topic, with a clarifying question
// up next, seen by `domenic`, a participant. The browser's clock is set 12
// minutes into the item, as in queue-chair.png. The viewport is nearly as
// narrow as the wide layout allows, so that the picture shrinks as little as
// it can to fit the guide's column, and just tall enough for the queue's 1
// entry. The pictures are taken at twice their size in CSS pixels, to stay
// sharp on high-density screens.
//
// The pictures' size in CSS pixels goes to `sizes.json` beside them, which
// the guide gives its images as their width and height, so that the page
// doesn't shift as they load. They must be the same size in every theme.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getUrls, HELP_PICTURES_DIR, runScreenshot } from './lib.mjs';
import { addQueueEntryAs, populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  title: 'TC39 112th plenary',
  chairs: ['bakkot', 'ljharb', 'michaelficarra'],
  primaryChair: 'bakkot',
  agenda: [{ name: 'Iterator helpers for Stage 4', presenters: ['michaelficarra'], duration: 30 }],
  start: true,
  queue: [{ as: 'bakkot', topic: 'Memory overhead of deeply chained lazy iterators' }],
  // Calls Kevin's topic, then the reply to it.
  advancePastSpeakers: 1,
  responses: [{ as: 'michaelficarra', topic: 'We measured this; overhead is one allocation per helper' }],
});

/** The window pictured, in CSS pixels, navigation bar included. */
const VIEWPORT = { width: 660, height: 602 };

/** Space above the card in the picture, in CSS pixels. */
const MARGIN = 20;

/** The badges' colours in each theme: the page's ink on its own background. */
const BADGE_COLOURS = {
  light: { background: '#1c1917', text: '#ffffff', ring: '#fafaf9' },
  dark: { background: '#f5f5f4', text: '#1c1917', ring: '#1c1917' },
  'high-contrast-light': { background: '#000000', text: '#ffffff', ring: '#ffffff' },
  'high-contrast-dark': { background: '#ffffff', text: '#000000', ring: '#000000' },
};

/** Each picture's size in CSS pixels, by theme. */
const sizes = {};

try {
  // Asked after the reply was called, so that it waits at the head of the queue.
  await addQueueEntryAs(chair, 'shvaikalesh', {
    type: 'question',
    topic: 'Should the static method live on the constructor or a namespace?',
  });
  const itemStart = Date.parse(chair.getState().current.agendaItemStartTime);

  for (const theme of Object.keys(BADGE_COLOURS)) {
    const options = {
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      theme,
      fixedTime: itemStart + (12 * 60 + 41) * 1000,
      outDir: HELP_PICTURES_DIR,
      scenarioTakesShot: true,
    };
    await runScreenshot(`queue-${theme}`, options, async ({ page, switchUser, outPath, dryRun }) => {
      await page.goto(`${clientUrl}/`);
      await switchUser('domenic');
      await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
      const buttons = page.getByRole('group', { name: 'Queue entry types' });
      await buttons.waitFor();
      const card = page.locator('[data-now-card]');
      await card.getByRole('region', { name: 'Up Next' }).getByText('Alexey Shvaika').waitFor();
      // Avatars load from their providers; wait for them, so none is blank.
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-now-card] img')].every((img) => img.complete),
      );
      // The navigation bar's shadow falls within the margin above the card.
      await page.addStyleTag({ content: 'nav { box-shadow: none !important; }' });

      const cardBox = await card.boundingBox();
      // The badges' centres: halfway down the left edge of each part of the
      // card, and on the top edge of the buttons' bar, clear of its labels.
      const centres = [];
      for (const name of ['Agenda Item', 'Speaking', 'Up Next']) {
        const box = await card.getByRole('region', { name }).boundingBox();
        centres.push(box.y + box.height / 2);
      }
      centres.push((await buttons.boundingBox()).y);
      await page.evaluate(
        ({ x, centres, colours }) => {
          for (const [i, y] of centres.entries()) {
            const badge = document.createElement('div');
            badge.textContent = String(i + 1);
            Object.assign(badge.style, {
              position: 'fixed',
              left: `${x - 12}px`,
              top: `${y - 12}px`,
              width: '24px',
              height: '24px',
              borderRadius: '50%',
              display: 'grid',
              placeItems: 'center',
              font: '700 13px/1 system-ui, sans-serif',
              background: colours.background,
              color: colours.text,
              boxShadow: `0 0 0 2px ${colours.ring}`,
              zIndex: '1000',
            });
            document.body.append(badge);
          }
        },
        { x: cardBox.x, centres, colours: BADGE_COLOURS[theme] },
      );

      const top = Math.floor(cardBox.y - MARGIN);
      const clip = { x: 0, y: top, width: VIEWPORT.width, height: VIEWPORT.height - top };
      sizes[theme] = { width: clip.width, height: clip.height };
      if (!dryRun) await page.screenshot({ path: outPath, clip });
    });
  }

  if (Object.values(sizes).some(({ width, height }) => width !== sizes.light.width || height !== sizes.light.height)) {
    throw new Error(`The pictures' sizes differ between themes: ${JSON.stringify(sizes)}`);
  }
  if (process.env.TCQ_SCREENSHOTS_DRY_RUN !== '1') {
    const sizesPath = resolve(HELP_PICTURES_DIR, 'sizes.json');
    writeFileSync(sizesPath, `${JSON.stringify({ queue: sizes.light }, null, 2)}\n`);
    console.log(`✓ sizes → ${sizesPath}`);
  }
} finally {
  chair.close();
}
