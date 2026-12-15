// What people do that is nobody's business but their own: how their page looks,
// what they open on it to read, and what they set it to do. The server never
// hears of any of it, so there is nothing for an API client to do, and the
// checks are that the page sends nothing, and that nothing else on it changes.
//
// As these have no API driver, each has its ways of being done in a browser here.

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { meetingsOf } from '../observe/home.mjs';
import { EVENTS } from '../observe/notifications.mjs';
import { readKept } from '../observe/page.mjs';
import { ADDABLE, DEFAULT_TOPICS, concluded, isChair } from '../room.mjs';
import * as home from './homeRoutes.mjs';
import { openPoll } from './routes.mjs';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** The windows that people have, from a phone's to a large screen's. */
export const WINDOWS = [
  { width: 390, height: 780 },
  { width: 768, height: 1000 },
  { width: 1024, height: 700 },
  { width: 1280, height: 900 },
  { width: 1920, height: 1080 },
];

/** An action that happens on a page alone. */
// One that `setsPreferences` changes what the browser keeps from one visit to the next.
const onPage = (action) => ({ fuel: 1, isPageOnly: true, sends: () => [], ...action });

/** Complain, as somebody does whose page didn't do what they asked of it. */
function expectThat(isSo, what) {
  if (!isSo) throw new Error(what);
}

// --- How the page looks ---

export const resizeWindow = onPage({
  name: 'resize the window',
  timesPerMeeting: 3,
  choose: ({ random, person }) => ({
    window: random.pick(WINDOWS.filter(({ width }) => width !== person.window.width)),
  }),
  browser: {
    async 'by its edge'(hands, { window }, { person }) {
      hands.steps.push(`resize the window to ${window.width} × ${window.height}`);
      await hands.page.setViewportSize(window);
      await hands.untilStill();
      person.window = window;
    },
  },
});

/**
 * Have somebody's page load again by `load`, which keeps whatever it remembers,
 * and only that. The tab is in the address, except in that of the meeting's link,
 * which "resolves to the Queue tab, or to the Log tab if the meeting had already
 * concluded when the page loaded it".
 */
const loadAgain =
  (what, load) =>
  async (hands, { from }, context) => {
    const { link } = context;
    if (from) await hands.goTo(from);
    const kept = () => link.page.evaluate(readKept);
    const before = await kept();
    await context.depart();
    hands.steps.push(what);
    await context.waitFor(load(link));
    // The tabs are there before the meeting, and it's only drawn a moment after it arrives.
    await hands.rest();
    const tab = before.address.includes('#') ? before.tab : concluded(link.state) ? 'Log' : 'Queue';
    context.check('loading the page again changed it', { ...before, tab }, await kept());
  };

export const reloadPage = onPage({
  name: 'load the page again',
  isRaced: true,
  timesPerMeeting: 4,
  // The log is the one thing that a page fetches by itself as it loads, so
  // most of what can go wrong then is seen there.
  choose: ({ random }) => (random.chance(0.8) ? { from: 'Log' } : {}),
  browser: {
    'by reloading it': loadAgain('reload the page', (link) => link.reload()),
    'by going home and Back': loadAgain('go to the home page, and Back', (link) => link.goHomeAndBack()),
  },
});

export const lendBrowser = onPage({
  name: 'let somebody else use their browser',
  setsPreferences: true,
  isAlone: true,
  timesPerMeeting: 3,
  fuel: 5,
  choose({ random, person, isNeeded, everyone, meetings }) {
    if (isNeeded) return null;
    const others = everyone.filter(({ key }) => key !== person.key);
    // 2 people who are the same thing in the same meetings have the same lists, so nobody could tell whose is on show.
    const listOf = ({ key }) => JSON.stringify(meetingsOf(key, meetings()));
    const telling = others.filter((one) => listOf(one) !== listOf(person));
    return { visitor: random.pick(telling.length > 0 ? telling : others).key };
  },
  browser: home.lendBrowser,
});

/** How long the message that says how to stop presenting may stay. */
const HINT_STAYS_MS = 7 * SECOND;

export const present = onPage({
  name: 'present the meeting for a while',
  timesPerMeeting: 2,
  choose: ({ random }) => ({ lasts: random.duration(30 * SECOND, 20 * MINUTE) }),
  browser: {
    async 'from the menu, ending it with Escape'(hands, { lasts }, context) {
      await hands.pickFromAppMenu('Present');
      expectThat(await hands.isPresenting(), '“Present” didn’t start presentation mode');
      const hint = hands.page.getByText(/^Press (F or )?Esc to stop presenting$/);
      expectThat(await hint.isVisible(), 'Nothing said how to stop presenting');
      const since = Date.now();
      await context.pause(lasts);
      if (!(await hands.isPresenting())) return;
      // "a message at the bottom of the screen says how to leave, then goes after about 5 seconds".
      const isOld = Date.now() - since > HINT_STAYS_MS;
      const isStaying = (await hint.isVisible()) && !(await hint.locator('xpath=ancestor::*[@data-fading]').count());
      expectThat(!isOld || !isStaying, 'How to stop presenting was still on the screen');
      await hands.press('Escape');
      expectThat(!(await hands.isPresenting()), 'Escape didn’t end presentation mode');
    },
    async 'with its key'(hands, { lasts }, context) {
      await hands.press('f');
      expectThat(await hands.isPresenting(), 'F didn’t start presentation mode');
      await context.pause(lasts);
      // Loading the page again ends it too. It may do that by itself as they reach for the key, which then starts it.
      if (!(await hands.isPresenting())) return;
      const shown = await hands.page.evaluateHandle(() => globalThis.document);
      await hands.press('f');
      const isSamePage = await shown.evaluate((page) => page === globalThis.document).catch(() => false);
      if (!isSamePage) await hands.press('f');
      expectThat(!(await hands.isPresenting()), 'F didn’t end presentation mode');
    },
    async 'ending it as the browser does'(hands, { lasts }, context) {
      await hands.press('f');
      expectThat(await hands.isPresenting(), 'F didn’t start presentation mode');
      await context.pause(lasts);
      hands.steps.push('leave full screen');
      await hands.page.evaluate(() => globalThis.document.fullscreenElement && globalThis.document.exitFullscreen());
      await hands.untilStill();
      expectThat(!(await hands.isPresenting()), 'Leaving full screen didn’t end presentation mode');
    },
  },
});

export const toggleAgenda = onPage({
  name: 'open or close the agenda beside the queue',
  timesPerMeeting: 10,
  // "While the agenda has no items, once the meeting has concluded, and in presentation mode, there is neither the
  // agenda nor a switch for it", nor in a narrow window.
  choose: ({ person, meeting }) =>
    person.window.width >= 1152 && !concluded(meeting) && meeting.agenda.some(({ kind }) => kind === 'item')
      ? {}
      : null,
  browser: {
    async 'with its key'(hands, _, { link }) {
      await hands.goTo('Queue');
      const before = await hands.hasAgendaBeside();
      await hands.press('a');
      // "Once the meeting has concluded, […] there is neither the agenda nor a
      // switch for it", and it may have as they reached for the key.
      if (concluded(link.state)) return;
      link.hasClosedAgenda = before;
      expectThat((await hands.hasAgendaBeside()) !== before, 'A did nothing to the agenda beside the queue');
    },
  },
});

export const hidePoll = onPage({
  name: 'hide the poll, and bring it back',
  timesPerMeeting: 10,
  choose: ({ meeting, random }) => (meeting.poll ? { lasts: random.duration(5 * SECOND, 3 * MINUTE) } : null),
  browser: {
    async 'and back by its bar'(hands, { lasts }, context) {
      if (await hands.openPoll().isVisible()) {
        if (!(await hands.pollInTheWay().isVisible())) {
          // "Clicking elsewhere on the page, or pressing Esc, leaves the card open."
          await hands.press('Escape');
          expectThat(await hands.openPoll().isVisible(), 'Escape hid the poll’s card');
        }
        await hands.hidePoll();
        expectThat(!(await hands.openPoll().isVisible()), '“Hide” didn’t hide the poll');
      }
      await context.pause(lasts);
      // It may have ended meanwhile, and another may have opened.
      if (!context.link.state.poll || (await hands.openPoll().isVisible())) return;
      await hands.clickButton('Vote', hands.page.getByRole('region', { name: 'Poll', exact: true }));
      expectThat(await hands.openPoll().isVisible(), '“Vote” didn’t bring the poll back');
    },
  },
});

// --- What they read ---

/** How far somebody scrolls, in screens: a little, to the next page, or all the way. */
const SCROLLS = [-30, -1, -0.4, 0.2, 0.4, 0.8, 0.8, 1.5, 3, 30];

export const readOn = onPage({
  name: 'scroll to read on',
  timesPerMeeting: 60,
  // Mostly whatever is in front of them. They stay there, as whatever others change then is where it shows whether a
  // page keeps its reader's place.
  choose: ({ random }) => ({
    tab: random.chance(0.4) ? random.pick(['Agenda', 'Queue', 'Log', 'Help']) : undefined,
    isBeside: random.chance(0.25),
    screens: random.pick(SCROLLS),
  }),
  browser: {
    async 'with the wheel'(hands, { tab, isBeside, screens }) {
      if (tab) await hands.goTo(tab);
      const beside = hands.page.locator('aside').getByRole('group', { name: 'Agenda items' });
      await hands.scroll(screens, isBeside && (await hands.hasAgendaBeside()) ? beside : undefined);
    },
  },
});

// --- What they open to read ---

/** The menus that somebody may look in: each opens it, or gives null if it isn't there to be opened. */
const MENUS = {
  'the app’s menu': (hands) => hands.openAppMenu(),
  'an entry’s menu': (hands, { link, person, random }) => {
    const { queue } = link.state;
    const mine = queue.orderedIds.filter(
      (id) =>
        !queue.entries[id].pending && (isChair(link.state, person.key) || queue.entries[id].userId === person.key),
    );
    return mine.length > 0 ? hands.click(hands.rowMenuOf(random.pick(mine)), 'an entry’s menu') : null;
  },
  'the dock’s menu': (hands, { link, person }) =>
    isChair(link.state, person.key) && link.state.current.agendaItemId
      ? hands.click(hands.dock().getByRole('button', { name: /^(Queue|Chair actions)/ }), 'the dock’s menu')
      : null,
  'the saved topics': (hands, { link, person }) => {
    const { current, queue } = link.state;
    return current.agendaItemId && (!queue.closed || isChair(link.state, person.key))
      ? hands.click(hands.button('Saved topics', hands.entryTypes()), '“Saved”')
      : null;
  },
};

export const lookInMenu = onPage({
  name: 'look in a menu',
  timesPerMeeting: 30,
  choose: ({ random }) => ({
    menu: random.pick(Object.keys(MENUS)),
    lasts: random.duration(SECOND, MINUTE),
  }),
  browser: {
    // What is in it is checked by whoever looks at the page, at every look while it's open.
    async 'and close it again'(hands, { menu, lasts }, context) {
      await hands.clearTheWay();
      if (menu === 'an entry’s menu') await hands.goTo('Queue');
      const opening = MENUS[menu](hands, context);
      if (opening === null) return;
      await opening;
      expectThat(await hands.openMenu().isVisible(), `${menu} didn’t open`);
      await context.look();
      await context.pause(lasts);
      // Something that others did may have closed it.
      if (!(await hands.openMenu().isVisible())) return;
      await hands.escape();
      expectThat(!(await hands.openMenu().isVisible()), `Escape didn’t close ${menu}`);
    },
  },
});

export const lookInManage = onPage({
  name: 'look at who chairs the meeting',
  timesPerMeeting: 2,
  choose: ({ meeting, person, random }) =>
    isChair(meeting, person.key) || person.admin ? { lasts: random.duration(SECOND, MINUTE) } : null,
  browser: {
    // As with a menu, whoever looks at the page checks what is in it.
    async 'in Manage'(hands, { lasts }, context) {
      await hands.goTo('Agenda');
      await hands.clickButton('Manage chairs');
      const dialog = hands.dialog('Chairs');
      await hands.appears(dialog.getByRole('button', { name: 'Done' }));
      await context.look();
      const remove = dialog.getByRole('button', { name: /^Remove chair / }).first();
      if (hands.random.chance(0.5) && (await remove.isVisible())) {
        await hands.click(remove, 'a chair’s “Remove”');
        await hands.clickButton('Cancel', dialog);
      }
      await context.pause(lasts);
      // It goes with the right to use it.
      if (await dialog.isVisible()) await hands.clickButton('Done', dialog);
    },
  },
});

export const share = onPage({
  name: 'copy the meeting’s link',
  timesPerMeeting: 2,
  choose: () => ({}),
  browser: {
    async 'from the menu'(hands, _, { link }) {
      await hands.pickFromAppMenu('Share');
      const dialog = hands.dialog('Invite participants');
      await hands.clickButton('Copy link', dialog);
      const copied = await hands.clipboard();
      const address = `${link.network.origin}/meeting/${link.meetingId}`;
      expectThat(copied === address, `The link that was copied is ${copied}, rather than ${address}`);
      await hands.closeDialog(dialog);
    },
  },
});

/**
 * The lines of `text` with characters in them that keep right-to-left text apart
 * from what is around it on the page: "Text that is copied or exported holds only
 * what people wrote, with nothing added to it."
 */
const marked = (text) => text.split('\n').filter((line) => /[\u2066-\u2069]/.test(line));

export const copyResults = onPage({
  name: 'copy the results of the poll',
  role: 'chair',
  timesPerMeeting: 3,
  choose: ({ meeting }) => (meeting.poll ? {} : null),
  browser: {
    async 'in the poll'(hands, _, { link }) {
      await hands.clickButton('Copy results', await openPoll(hands));
      const copied = await hands.clipboard();
      expectThat(marked(copied).length === 0, `What was copied has characters added to it: ${JSON.stringify(copied)}`);
      const lines = copied.split('\n');
      const { poll } = link.state;
      // It may have just been stopped.
      if (!poll) return;
      const countIn = (line) => Number(/\d+$/.exec(line)?.[0]);
      const isListed = ({ id, emoji, label }) => {
        const count = poll.reactions.filter(({ optionId }) => optionId === id).length;
        return lines.some((line) => line.startsWith(emoji) && line.includes(label) && countIn(line) === count);
      };
      const isRight = lines.length === poll.options.length && poll.options.every(isListed);
      expectThat(isRight, `The results that were copied are wrong: ${lines.join('; ')}`);
      const isInOrder = lines.every((line, i) => i === 0 || countIn(line) <= countIn(lines[i - 1]));
      expectThat(isInOrder, `The results that were copied aren’t in order: ${lines.join('; ')}`);
    },
  },
});

// --- What they set it to do ---

/** Open the preferences in one of the 2 ways. */
async function openPreferences(hands) {
  if (hands.random.chance(0.5)) await hands.press(',');
  else await hands.pickFromAppMenu('Preferences');
  return hands.dialog('Preferences');
}

/**
 * What each theme looks like, on a system that is light, as the pages here are
 * told. Those without `isHighContrast` follow the system in that. The random
 * ones may be light or dark, but "neither is ever in high contrast".
 */
const THEMES = {
  Light: { isDark: false, isHighContrast: false },
  Dark: { isDark: true, isHighContrast: false },
  'High contrast light': { isDark: false, isHighContrast: true },
  'High contrast dark': { isDark: true, isHighContrast: true },
  System: { isDark: false },
  'Inverse system': { isDark: true },
  Random: { isHighContrast: false },
  'Inverse random': { isHighContrast: false },
};

export const chooseTheme = onPage({
  name: 'choose a theme',
  setsPreferences: true,
  timesPerMeeting: 1,
  choose: ({ random }) => ({ theme: random.pick(Object.keys(THEMES)) }),
  browser: {
    async 'in the preferences'(hands, { theme }, { person }) {
      const dialog = await openPreferences(hands);
      await hands.choose(dialog.getByLabel('Theme'), { label: theme }, 'the theme');
      await hands.closeDialog(dialog);
      const drawn = await hands.page.evaluate(() => {
        const root = globalThis.document.documentElement;
        const isDark = globalThis.getComputedStyle(root).colorScheme === 'dark';
        return { isDark, isHighContrast: root.classList.contains('high-contrast') };
      });
      const { isDark = drawn.isDark, isHighContrast = person.needsContrast } = THEMES[theme];
      const looks = (one) => `${one.isHighContrast ? 'high contrast ' : ''}${one.isDark ? 'dark' : 'light'}`;
      const [is, shouldBe] = [drawn, { isDark, isHighContrast }].map(looks);
      expectThat(is === shouldBe, `The ${theme} theme is ${is}, rather than ${shouldBe}`);
    },
  },
});

export const switchOffShortcuts = onPage({
  name: 'do without shortcuts for a while',
  setsPreferences: true,
  timesPerMeeting: 1,
  choose: ({ random }) => ({ key: random.pick(['n', 'p', 'a', 'f', '1', '3', 's', 'u']) }),
  browser: {
    async 'in the preferences'(hands, { key }, context) {
      const before = await openPreferences(hands);
      await hands.click(before.getByRole('switch', { name: 'Keyboard shortcuts' }), 'the switch for shortcuts');
      try {
        await hands.closeDialog(before);
        // Nothing may come of this, which is checked by whoever looks at the page.
        await context.look();
        hands.steps.push(`press ${key}`);
        await hands.page.keyboard.press(key);
        await context.link.rest();
        await context.look({ hasActed: false });
        // Its own key is off as well.
        await hands.pickFromAppMenu('Preferences');
        const after = hands.dialog('Preferences');
        await hands.click(after.getByRole('switch', { name: 'Keyboard shortcuts' }), 'the switch for shortcuts');
        await hands.closeDialog(after);
      } catch (error) {
        // Everybody else takes it that shortcuts are on, as they are by default,
        // so the page that they go on with after this has to have them.
        await hands.page.evaluate(() => localStorage.removeItem('tcq-keyboard-shortcuts-enabled'));
        throw error;
      }
    },
  },
});

/** Press an Export button, and give the text of the file that comes of it. */
async function download(hands, button) {
  const file = await hands.causing('download', () => hands.click(button, '“Export”'));
  hands.steps.push('read the file');
  return readFileSync(await file.path(), 'utf8');
}

export const exportAgenda = onPage({
  name: 'export the agenda',
  role: 'chair',
  timesPerMeeting: 1,
  choose: ({ meeting }) => (meeting.agenda.length > 0 ? {} : null),
  browser: {
    async 'from the Agenda tab'(hands, _, { link, check, site }) {
      await hands.goTo('Agenda');
      const panel = hands.page.getByRole('tabpanel', { name: 'Agenda' });
      const text = await download(hands, hands.button('Export', panel));
      const entries = JSON.parse(text);
      const { agenda, users } = link.state;
      const expected = agenda.map((entry) =>
        entry.kind === 'item'
          ? {
              type: 'topic',
              name: entry.name,
              presenters: entry.presenterIds.length > 0 ? entry.presenterIds.map((id) => users[id].name) : undefined,
              duration: entry.durationMs && entry.durationMs / 60_000,
            }
          : { type: 'session', name: entry.name, capacity: entry.capacity },
      );
      check('the exported agenda is wrong', expected, entries);
      site.share(text, entries);
    },
  },
});

/** What the log says that somebody said, who may have been called before they had written anything. */
const saidBy = ({ type, topic }) => (topic === DEFAULT_TOPICS[type] ? 'not written down' : topic);

export const exportLog = onPage({
  name: 'export the log',
  timesPerMeeting: 1,
  choose: ({ meeting }) => (meeting.current.startedAt === undefined ? null : {}),
  browser: {
    async 'from the Log tab'(hands, _, { link, check, log }) {
      await hands.goTo('Log');
      const panel = hands.page.getByRole('tabpanel', { name: 'Log' });
      const text = await download(hands, hands.button('Export', panel));
      const { participantIds, users } = link.state;
      const [story, people] = text.split('## Participants');
      const names = people.split('\n').flatMap((line) => line.match(/^\| (.+?) \| \d/)?.[1] ?? []);
      // Everybody who has joined has a row, whether or not they have spoken.
      const nameOf = ({ handle, name }) => (handle ? `@${handle}` : name);
      const missing = participantIds.map((id) => nameOf(users[id])).filter((name) => !names.includes(name));
      const { logEndsAt } = link;
      const whole = log();
      // Their page may not have been sent the end of it yet.
      const sent = logEndsAt === undefined ? whole : whole.slice(0, whole.findIndex(({ id }) => id === logEndsAt) + 1);
      const unsaid = sent
        .flatMap(({ conclusion, speakers = [] }) => [conclusion, ...speakers.map(saidBy)])
        .filter((said) => said && !story.includes(said));
      check(
        'the exported log is wrong',
        { missing: [], unsaid: [], marked: [] },
        { missing, unsaid, marked: marked(text) },
      );
    },
  },
});

export const chooseNotifications = onPage({
  name: 'choose what to be notified of',
  setsPreferences: true,
  timesPerMeeting: 2,
  choose({ random, person: { notifications } }) {
    const titles = Object.keys(EVENTS).filter(() => random.chance(0.4));
    return {
      isOn: notifications.isOn ? random.chance(0.8) : true,
      kinds: Object.fromEntries(titles.map((title) => [title, random.chance(0.7)])),
    };
  },
  browser: {
    async 'in the preferences'(hands, { isOn, kinds }, { person }) {
      const { notifications } = person;
      const dialog = await openPreferences(hands);
      const flip = async () => {
        await hands.click(dialog.getByRole('switch', { name: 'Notifications' }), 'the switch for notifications');
        notifications.isOn = !notifications.isOn;
      };
      // Which kinds there are can only be chosen while they're on.
      if (!notifications.isOn) await flip();
      for (const [title, wanted] of Object.entries(kinds)) {
        if (notifications.kinds[title] === wanted) continue;
        const { label } = EVENTS[title];
        await hands.click(dialog.getByRole('checkbox', { name: label }), `“${label}”`);
        notifications.kinds[title] = wanted;
      }
      if (!isOn) await flip();
      await hands.closeDialog(dialog);
    },
  },
});

/** The most topics that somebody can save. */
const MAX_SAVED = 5;

export const saveTopic = onPage({
  name: 'change their saved topics',
  setsPreferences: true,
  timesPerMeeting: 1,
  choose({ random, content, person }) {
    const isFull = person.savedTopics.length >= MAX_SAVED;
    if (!isFull && random.chance(0.7)) {
      const text = random.chance(0.5) ? content.statement(random) : content.topic(random);
      const { topic, eom } = content.read(text);
      // The menu shows the marker as a label, ahead of the topic.
      return { add: { text, type: random.pick(Object.keys(ADDABLE)), says: eom ? `EOM ${topic}` : topic } };
    }
    // Their last one stays, as there has to be something to post.
    return person.savedTopics.length > 1 ? { remove: random.int(0, person.savedTopics.length - 1) } : null;
  },
  browser: {
    async 'in the preferences'(hands, { add, remove }, context) {
      const { person } = context;
      const dialog = await openPreferences(hands);
      const rows = dialog.getByRole('list', { name: 'Saved topics' }).getByRole('listitem');
      if (add) {
        const row = rows.nth(person.savedTopics.length);
        const field = row.getByLabel('Saved topic text');
        const start = () => hands.clickButton('Add saved topic', dialog);
        await start();
        await hands.between(hands.steps);
        await hands.clearTheWay();
        // A poll that opened meanwhile took the focus from the empty row, and the row went.
        if (!(await row.isVisible())) await start();
        await hands.fill(field, add.text, 'the new topic');
        await hands.pressIn(field, 'Enter', 'the new topic');
        // Each change is saved as it's made, so they have it even if they get no further.
        const others = person.savedTopics;
        person.savedTopics = [...others, { ...add, type: 'topic' }];
        await hands.choose(row.getByLabel('Saved topic type'), add.type, 'its type');
        person.savedTopics = [...others, add];
      } else {
        await hands.clickButton('Delete saved topic', rows.nth(remove));
        person.savedTopics = person.savedTopics.toSpliced(remove, 1);
      }
      await hands.closeDialog(dialog);
      const stored = await hands.page.evaluate(
        ([key]) => JSON.parse(globalThis.localStorage.getItem(key)),
        [`tcq:saved-topics:${person.key}`],
      );
      const brief = (topics) => topics?.map(({ text, type }) => ({ text, type }));
      expectThat(
        isDeepStrictEqual(brief(stored), brief(person.savedTopics)),
        `The saved topics are ${JSON.stringify(stored)}, rather than ${JSON.stringify(person.savedTopics)}`,
      );
    },
  },
});
