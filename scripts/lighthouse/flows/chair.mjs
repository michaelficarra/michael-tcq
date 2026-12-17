// A chair runs a meeting from their laptop: they find it on the home page, call
// a speaker, start to make a poll, and move on to the next agenda item.

export default {
  name: 'chair',
  device: 'desktop',

  async run({ page, meeting, signIn, navigate, interact }) {
    await signIn(meeting.chair.username);
    await navigate('home', '/');

    await interact('open-meeting', async () => {
      await page.locator(`a[href="${meeting.path}"]`).click();
      await page.locator('::-p-aria([name="Next speaker"][role="button"])').wait();
    });

    await interact('next-speaker', async () => {
      await Promise.all([
        meeting.chair.next('speaker:advanced'),
        page.locator('::-p-aria([name="Next speaker"][role="button"])').click(),
      ]);
    });

    await interact('create-poll', async () => {
      await page.locator('::-p-aria([name="Create poll"][role="button"])').click();
      await page.locator('dialog[open] ::-p-aria([name="Option label"])').wait();
    });

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));

    await interact('advance-agenda', async () => {
      await page.locator('::-p-aria([name="Next agenda item"][role="button"])').click();
      // The field for the conclusion has the focus as the dialog opens.
      await page.waitForFunction(() => document.activeElement?.matches('dialog[open] textarea'));
      await page.keyboard.type('Consensus to advance.');
      await Promise.all([
        meeting.chair.next('agenda:advanced'),
        page.locator('dialog[open] ::-p-aria([name="Advance"][role="button"])').click(),
      ]);
      await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    });
  },
};
