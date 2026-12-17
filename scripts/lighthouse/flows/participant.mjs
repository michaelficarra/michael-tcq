// A participant follows a meeting on their phone, over mobile data, as they
// might in the room: they open it, join the queue, vote in a poll, and look
// something up in the Log.

import { advanceSpeaker } from '../../screenshots/seed.mjs';
import { runPoll } from '../meeting.mjs';

export default {
  name: 'participant',
  device: 'phone',

  async run({ page, meeting, signIn, navigate, reload, interact }) {
    await signIn('participant');
    await navigate('open-meeting', `${meeting.path}#queue`);
    // Everything in the meeting needs its state, which comes over the socket.
    await page.locator('::-p-aria([name="New Topic"][role="button"])').wait();

    await interact('add-topic', async () => {
      await page.locator('::-p-aria([name="New Topic"][role="button"])').click();
      await page.locator('dialog[open] textarea').fill('Does this need a new syntax form at all?');
      await page.locator('dialog[open] ::-p-aria([name="Save"][role="button"])').click();
      await page.locator('::-p-text(Does this need a new syntax form at all?)').wait();
    });

    await interact('vote', async () => {
      await advanceSpeaker(meeting.chair);
      await runPoll(meeting.chair);
      // A poll takes no votes for its first moments on the page.
      await page.locator('dialog[open] button[aria-pressed="false"][aria-disabled="false"]').click();
      await page.locator('dialog[open] button[aria-pressed="true"]').wait();
    });

    await meeting.chair.act('poll:stop', undefined, 'poll:stopped');
    await page.locator('::-p-aria([name="Close"][role="button"])').click();

    await interact('open-log', async () => {
      await page.locator('::-p-aria([name="Log"][role="tab"])').click();
      await page.locator('::-p-aria([name="Log"][role="tabpanel"]) h2').wait();
    });

    await reload('reload');
  },
};
