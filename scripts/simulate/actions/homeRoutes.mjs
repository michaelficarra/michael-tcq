// How somebody with a browser does what is done on the home page, in a tab of
// its own beside the meeting's.

import { setTimeout } from 'node:timers/promises';
import { adminShows, homeShows, readHome, readLogin } from '../observe/home.mjs';
import { concluded, differences } from '../room.mjs';

/** How long, in real time, a tab may take to hear that whoever is signed in has changed in another. */
const HEARS_WITHIN_MS = 20_000;

/** How often the home page asks for its lists again. */
const ASKS_EVERY_MS = 10_000;

/** Open the home page in another tab, do `act` there, and close it. */
async function atHome(hands, { link, waitFor }, act) {
  hands.steps.push('open the home page in another tab');
  const tab = await link.openTab('/');
  const there = hands.on(tab);
  try {
    await there.appears(there.button('Create meeting'));
    await waitFor(link.idle(tab));
    await act(there);
    // The server may have to look somebody up before it answers.
    await waitFor(link.idle(tab));
  } finally {
    await tab.close();
  }
}

/** The same on the home page's Admin tab. */
const asAdmin = (hands, context, act) =>
  atHome(hands, context, async (there) => {
    await there.click(there.page.getByRole('tab', { name: 'Admin' }), 'the Admin tab');
    await there.appears(there.page.getByRole('heading', { name: 'Active meetings' }));
    await context.waitFor(context.link.idle(there.page));
    await act(there);
  });

/** Somebody whose browser has nobody signed in goes back to the meeting by its link, under `name`. */
async function signBackIn(hands, name, context) {
  const { link, person, meetings, waitFor, waitHere, rename } = context;
  const { meeting, connections } = meetings().find(({ meeting: { id } }) => id === link.meetingId);
  await waitFor(link.openLoggedOut());
  // Somebody who hasn't signed in is told this much, and no more.
  const isLive = connections > 0 && !concluded(meeting);
  const expected = { heading: meeting.title || meeting.id, live: isLive ? connections : undefined };
  context.check('the login page is wrong', expected, await link.page.evaluate(readLogin));
  rename(name);
  hands.steps.push(`sign in with ${person.provider}`);
  // Others may go on from here, but only once the page is on its way. Until then it looks as if it had nothing to do.
  await waitHere(link.signInAs(person, link.page));
  await waitFor(link.untilInMeeting());
}

export const signInAgain = {
  async 'from the menu'(hands, { name }, context) {
    await context.depart();
    await hands.pickFromAppMenu('Sign out');
    await signBackIn(hands, name, context);
  },
};

export const lendBrowser = {
  /**
   * 2 tabs of the home page are open as somebody else takes over in 1 of them,
   * and the other has just asked for the owner's meetings once more. It may be so
   * slow to hear that the owner has gone that it only ever hears of the visitor.
   */
  async 'with the home page in 2 tabs'(hands, { visitor: key }, context) {
    const { link, person, meetings, waitFor, depart, everyone } = context;
    const { page, network } = link;
    const visitor = everyone.find((one) => one.key === key);
    const expectMeetings = async (there, whose, what) => {
      const { lists } = await there.page.evaluate(readHome);
      context.check(what, whose ? homeShows(whose, meetings(), person.zone) : [], lists);
    };
    /** Do `act` in another tab, and wait for this one to hear that whoever is signed in has changed. */
    const andHear = async (act, tab) => {
      // Others may go on for any time before `act` is done, so the limit starts after it.
      const asks = page.waitForRequest((request) => request.url().endsWith('/api/me'), { timeout: 0 });
      // It fails if the page closes, when nobody is waiting for it.
      asks.catch(() => {});
      await act();
      const tooLate = setTimeout(HEARS_WITHIN_MS).then(() => {
        throw new Error('the other tab didn’t ask who is signed in now');
      });
      await waitFor(Promise.all([Promise.race([asks, tooLate]), link.idle(tab)]));
      await waitFor(link.idle(page));
    };

    await depart();
    hands.steps.push('go to the home page');
    await waitFor(link.goHome());
    await expectMeetings(hands, person, 'the home page is wrong');
    await atHome(hands, context, async (there) => {
      const slow = [network.delayNext(page, '/api/my-meetings')];
      try {
        await hands.pass(ASKS_EVERY_MS);
        await waitFor(slow[0].isOnItsWay);
        const isSlow = hands.random.chance(0.5);
        if (isSlow) slow.push(network.delayNext(page, '/api/me'));
        await andHear(() => there.pickFromAppMenu('Sign out'), there.page);
        if (!isSlow) {
          await expectMeetings(hands, undefined, 'there were meetings on a page that nobody had signed in to');
        }
        hands.steps.push(`let ${visitor.name} sign in with ${visitor.provider}`);
        await andHear(() => link.signInAs(visitor, there.page), there.page);
        await there.appears(there.button('Create meeting'));
      } finally {
        for (const { arrive } of slow) arrive();
      }
      await waitFor(link.idle(page));
      for (const one of [there, hands])
        await expectMeetings(one, visitor, 'it doesn’t show the meetings of whoever is signed in now');
      await andHear(() => there.pickFromAppMenu('Sign out'), there.page);
    });
    await signBackIn(hands, person.name, context);
  },
};

/**
 * Check `part` of what the home page shows in the tab `there`, once it has asked
 * for its lists again, as others may have gone on since it last did. Somebody may
 * also come or go just after it asks, so it gets to ask once more before `what`
 * is reported, if it still isn't as `expected()`.
 */
async function checkLists(there, { link, waitHere, check }, what, part, expected) {
  const read = async () => {
    await there.pass(ASKS_EVERY_MS);
    await waitHere(link.idle(there.page));
    return part(await there.page.evaluate(readHome));
  };
  let shown = await read();
  if (differences(expected(), shown).length > 0) shown = await read();
  check(what, expected(), shown);
}

export const seeMeetings = {
  async 'on the home page'(hands, _, context) {
    await atHome(hands, context, async (there) => {
      await checkLists(
        there,
        context,
        'the home page is wrong',
        ({ lists }) => lists,
        () => homeShows(context.person, context.meetings(), context.person.zone),
      );
    });
  },
};

export const seeDashboard = {
  async 'on the Admin tab'(hands, _, context) {
    await asAdmin(hands, context, async (there) => {
      const { premium, directory, meetings } = context;
      await checkLists(
        there,
        context,
        'the Admin tab is wrong',
        ({ admin }) => admin,
        () => adminShows(meetings(), premium, (reference) => directory.keyByReference(reference)),
      );
    });
  },
};

export const addPremium = {
  async 'on the Admin tab'(hands, { username }, context) {
    await asAdmin(hands, context, async (there) => {
      const input = there.page.getByRole('combobox', { name: 'Add premium user' });
      await there.fill(input, username, 'the premium user');
      await there.pressIn(input, 'Enter', 'the premium user');
    });
  },
};

export const removePremium = {
  async 'on the Admin tab'(hands, { username }, context) {
    await asAdmin(hands, context, (there) => there.clickButton(`Remove ${username}`));
  },
};

/** Delete the meeting, or restore it, on the Admin tab. */
export const setDeleted = (hands, context, isDeleted) =>
  asAdmin(hands, context, async (there) => {
    const row = there.page.getByRole('row').filter({ hasText: context.link.meetingId });
    if (!isDeleted) return there.clickButton('Restore', row);
    await there.clickButton('Delete', row);
    return there.clickButton('Delete', there.dialog('Delete meeting'));
  });
