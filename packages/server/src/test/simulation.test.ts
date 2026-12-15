/**
 * Tests for `scripts/simulate`, which simulates whole meetings to find what is
 * wrong with TCQ. What matters is that it finds things, so most of these plant
 * a fault in the server or in the pages (see `serverFaults.mjs` and
 * `pageFaults.mjs`) and see that somebody notices. They run the script itself,
 * with few people and little fuel.
 */

import { execFile, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cleanInlineMarkdown, extractPlainText, splitEomMarker, stripUnsupportedMarkdown } from '@tcq/shared';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { REASONS, unexplained } = await import(
  new URL('../../../../scripts/simulate/footprints.mjs', import.meta.url).href
);
const { Engine } = await import(new URL('../../../../scripts/simulate/engine.mjs', import.meta.url).href);
const { reloadPage } = await import(new URL('../../../../scripts/simulate/actions/views.mjs', import.meta.url).href);
const { pictureOf } = await import(new URL('../../../../scripts/simulate/observe/pages.mjs', import.meta.url).href);
const { Attendance } = await import(new URL('../../../../scripts/simulate/attendance.mjs', import.meta.url).href);
const { look } = await import(new URL('../../../../scripts/simulate/observe/page.mjs', import.meta.url).href);
const { readLayout } = await import(new URL('../../../../scripts/simulate/observe/layout.mjs', import.meta.url).href);
const { Shows, formatted, repeatMark } = await import(
  new URL('../../../../scripts/simulate/observe/shows.mjs', import.meta.url).href
);
const { reading, RULES } = await import(new URL('../../../../scripts/simulate/room.mjs', import.meta.url).href);
const { EOM_MARKERS } = await import(new URL('../../../../scripts/simulate/people/content.mjs', import.meta.url).href);
const { AGENDA, QUEUE_TOPICS, STATEMENTS } = (await import(
  new URL('../../../../scripts/lib/sampleContent.mjs', import.meta.url).href
)) as {
  AGENDA: Record<string, { name: string }[]>;
  QUEUE_TOPICS: Record<string, string[]>;
  STATEMENTS: string[];
};
const { unexpected } = await import(
  new URL('../../../../scripts/simulate/observe/notifications.mjs', import.meta.url).href
);
const { Pastime } = await import(new URL('../../../../scripts/simulate/pastime.mjs', import.meta.url).href);
const { PageNetwork } = await import(new URL('../../../../scripts/simulate/pageNetwork.mjs', import.meta.url).href);
const { ServerProcess } = await import(new URL('../../../../scripts/simulate/serverProcess.mjs', import.meta.url).href);
const { Random } = await import(new URL('../../../../scripts/simulate/random.mjs', import.meta.url).href);

interface Line {
  n?: number;
  op?: string;
  phase?: string;
  what?: string;
  who?: string;
  now?: number;
  why?: string;
  isOutcome?: true;
  together?: number[];
  role?: 'chair' | 'participant';
  params?: { currentAgendaItemId?: string | null; continuation?: object; nextItemId?: string; picks?: object };
}

interface Run {
  exitCode: number;
  output: string;
  /** Where the action log is, and what it has after its 1st line. */
  path: string;
  lines: Line[];
  /** What was noticed, 1 for each problem. */
  problems: string[];
}

/**
 * How long 1 meeting may take, and 1 test. A meeting takes about a minute at
 * most, but many times that while the computer is busy with something else.
 */
const MEETING_TIMEOUT_MS = 280_000;
const TEST_TIMEOUT_MS = 600_000;

/** Where these tests write their meetings, which are kept only if one fails, to find out why. */
const written = mkdtempSync(join(tmpdir(), 'tcq-simulations-'));
let hasFailed = false;
afterEach(({ task }) => {
  hasFailed ||= task.result?.state === 'fail';
});
afterAll(() => {
  if (!hasFailed) rmSync(written, { recursive: true });
});

/** Run the script until the meeting has ended. `whenStarted` is given its process once it's under way. */
async function simulate(
  args: Record<string, string | number>,
  whenStarted?: (script: ChildProcess) => void,
): Promise<Run> {
  const script = ['--import', 'tsx', 'scripts/simulate/run.mjs'];
  // Those with no value are switches.
  const given = Object.entries(args).map(([name, value]) => (value === '' ? `--${name}` : `--${name}=${value}`));
  const { exitCode, output } = await new Promise<{ exitCode: number; output: string }>((resolve, reject) => {
    const running = execFile(
      process.execPath,
      [...script, `--folder=${written}`, ...given],
      { cwd: root, timeout: MEETING_TIMEOUT_MS },
      (error, stdout, stderr) => {
        // Whatever it had yet to say is lost, so its output can't be judged. One
        // that the test stops itself looks the same, but says everything.
        if (error?.killed && !whenStarted)
          reject(new Error(`The meeting was stopped after ${MEETING_TIMEOUT_MS / 1000} s`));
        else resolve({ exitCode: error ? Number(error.code) : 0, output: stdout + stderr });
      },
    );
    if (whenStarted) running.stdout?.once('data', () => setTimeout(whenStarted, 3_000, running));
  });
  const path = output.match(/Everything that happened is in (.*)/)?.[1] ?? '';
  return {
    exitCode,
    output,
    path,
    lines: path ? readLines(path).slice(1) : [],
    problems: output.match(/^✗ .*/gm) ?? [],
  };
}

/** A page that shows `html`, which has a tab, how far what is in view in that has moved since the last look, and a way to scroll it. */
async function openTab(browser: Browser, html: string) {
  const page = await browser.newPage();
  // Only a page with an address has anywhere to keep preferences, which a look reads.
  await page.route('**', (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto('http://example.com');
  await page.setContent(html);
  // What every page of a simulated meeting has from the start.
  await page.evaluate(() => Object.assign(globalThis, { [Symbol.for('simulation.notifications')]: () => [] }));
  return {
    page,
    jumped: async (): Promise<number> => (await look(page)).own.scrolled[0].jumpedBy,
    scrollTo: (top: number) =>
      page.evaluate((to) => (document.querySelector('[data-tab-scroller]')!.scrollTop = to), top),
  };
}

/** How many seeds may be tried before somebody has to have noticed a fault. */
const TRIES = 5;

/**
 * Run 1 seed after another, from `seed` on, until the 1st thing that somebody
 * notices is what `says` describes, and give the last run either way.
 */
async function simulateUntil(says: RegExp, { seed, ...args }: { seed: number } & Record<string, string | number>) {
  for (let tries = 1; ; tries++) {
    const run = await simulate({ ...args, seed: seed + tries - 1, 'until-noticed': '' });
    const first = run.output.match(/^✗ .*\n.*/m)?.[0] ?? '';
    if (says.test(first) || tries === TRIES) return { ...run, first };
  }
}

const readLines = (path: string) =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

/** A meeting of few people, with nobody in a browser. */
const small = { 'api-participants': 8, 'browser-participants': 0, fuel: 300 };

/** Whether there are a browser and a current build of the client, as `npm run simulate` makes, for somebody to use. */
function canUseBrowser(): boolean {
  const page = join(root, 'packages/client/dist/index.html');
  if (!existsSync(chromium.executablePath()) || !existsSync(page)) return false;
  const builtAt = statSync(page).mtimeMs;
  return ['client', 'shared'].every((name) => {
    const source = join(root, 'packages', name, 'src');
    return readdirSync(source, { recursive: true, encoding: 'utf8' }).every(
      (file) => statSync(join(source, file)).mtimeMs < builtAt,
    );
  });
}

/** Whether the chairs moved on from the last agenda item once the fuel had run out. */
const hasConcluded = (lines: Line[]) =>
  lines.some(({ what, why }) => what === 'move on to the next agenda item' && why === 'winding up');

/** The lines from before the fuel ran out, which nothing but the seed decides. */
const beforeTheEnd = (lines: Line[]) =>
  lines.slice(
    0,
    lines.findIndex(({ phase }) => phase === 'winding up'),
  );

describe.concurrent('the meeting simulation', { timeout: TEST_TIMEOUT_MS }, () => {
  it('notices nothing when nothing is wrong, and concludes the meeting', async () => {
    const { exitCode, problems, lines } = await simulate({ ...small, seed: 4 });
    expect(problems).toEqual([]);
    expect(exitCode).toBe(0);
    expect(hasConcluded(lines)).toBe(true);
  });

  it('pauses between sessions, and puts unfinished items off until later, with their queues', async () => {
    const { problems, lines } = await simulate({ ...small, fuel: 900, seed: 2 });
    expect(problems).toEqual([]);
    const steps = lines.flatMap(({ what, params = {} }) =>
      what === 'move on to the next agenda item' ? [params] : [],
    );
    // With no item to move on from, it's the meeting that starts, once, or resumes.
    expect(steps.filter(({ currentAgendaItemId }) => currentAgendaItemId === null).length).toBeGreaterThan(1);
    expect(steps.some(({ continuation }) => continuation !== undefined)).toBe(true);
    expect(lines.some(({ what }) => what === 'change the queue saved with an agenda item')).toBe(true);
  });

  it('has chairs choose what comes next and what to import, and presenters correct conclusions', async () => {
    const { problems, lines } = await simulate({ ...small, fuel: 1800, seed: 2 });
    expect(problems).toEqual([]);
    const done = (name: string | RegExp) => lines.filter(({ what = '' }) => what.match(name));
    expect(done('move on to the next agenda item').some(({ params }) => params?.nextItemId)).toBe(true);
    const ways = done(/^import an agenda/).map(({ params }) => Object.keys(params?.picks ?? {})[0]);
    expect(new Set(ways).size).toBeGreaterThan(1);
    expect(done('correct a conclusion in the Log').some(({ role }) => role === 'participant')).toBe(true);
  });

  it('does the same again for the same seed, and something else for another', async () => {
    const [first, again, other] = await Promise.all([2, 2, 3].map((seed) => simulate({ ...small, seed })));
    expect(again.lines).toEqual(first.lines);
    expect(other.lines).not.toEqual(first.lines);
  });

  it('carries on with the same meeting when given more fuel', async () => {
    const [short, long] = await Promise.all([300, 450].map((fuel) => simulate({ ...small, fuel, seed: 2 })));
    const shared = beforeTheEnd(short.lines);
    expect(beforeTheEnd(long.lines).slice(0, shared.length)).toEqual(shared);
    expect(long.lines.length).toBeGreaterThan(short.lines.length);
  });

  it('ends the meeting and lists a problem once, however often it happens', async () => {
    const { exitCode, output, lines } = await simulate({
      ...small,
      seed: 5,
      fault: 'a new entry joins at the end, whatever its type',
    });
    expect(exitCode).toBe(1);
    expect(output).toMatch(/\d+× the meeting isn’t as it should be \(queue:add\)/);
    expect(output.match(/the meeting isn’t as it should be \(queue:add\)/g)).toHaveLength(1);
    expect(hasConcluded(lines)).toBe(true);
  });

  it('goes on until Ctrl+C when there is no end to the fuel, and then ends the meeting properly', async () => {
    const { exitCode, output, lines } = await simulate({ ...small, fuel: 0, seed: 4 }, (script) => {
      // With `npm run`, it comes from the terminal, and from npm as well.
      script.kill('SIGINT');
      script.kill('SIGINT');
      setTimeout(() => script.kill('SIGINT'), 50);
    });
    expect(output).toMatch(/Ending the meeting/);
    expect(exitCode).toBe(0);
    expect(lines.filter(({ phase }) => phase).at(-1)).toMatchObject({ phase: 'winding up' });
  });

  it('says how to come to a problem again from its seed', async () => {
    const fault = 'a new entry joins at the end, whatever its type';
    const { output, problems } = await simulate({ ...small, seed: 5, fault });
    const [, given] = output.match(/^ {2}again +npm run simulate -- (--seed=5 .*)$/m) ?? [];
    // Without one, what comes next would be a whole meeting of the default length.
    expect(given).toBeDefined();
    const args = [...(given ?? '').matchAll(/--([\w-]+)=('[^']*'|\S*)/g)].map(([, name, value]) => [name, value]);
    const again = await simulate(Object.fromEntries(args.map(([name, value]) => [name, value.replaceAll("'", '')])));
    expect(Number(Object.fromEntries(args).fuel)).toBeLessThan(small.fuel);
    expect(again.problems[0]).toBe(problems[0]);
  });

  it('repeats what its log says, whole or in part', async () => {
    const fault = 'a new entry joins at the end, whatever its type';
    const whole = await simulate({ ...small, seed: 5, fault });
    const again = await simulate({ replay: whole.path });
    expect(again.exitCode).toBe(1);
    expect(again.problems).toEqual(whole.problems);
    expect(again.lines).toEqual(whole.lines);

    // Looking at something changes nothing, so the problem is still there without it.
    const [header, ...lines] = readLines(whole.path);
    const kept = lines.filter(({ what }: Line) => !/^(read a tab|look at)/.test(what ?? ''));
    expect(kept.length).toBeLessThan(lines.length);
    const shortened = join(dirname(whole.path), 'shortened.jsonl');
    writeFileSync(shortened, [header, ...kept].map((line) => JSON.stringify(line)).join('\n'));
    const part = await simulate({ replay: shortened });
    expect(part.exitCode).toBe(1);
    expect(part.problems[0]).toBe(whole.problems[0]);
  });

  it.each([
    [{ fuel: 'lots' }, /--fuel has to be a whole number/],
    [{ 'api-participants': 1 }, /--api-participants has to be at least 2/],
    [{ colour: 'teal' }, /colour/],
    [{ replay: 'nowhere.jsonl' }, /can’t be read/],
    [{ replay: 'nowhere.jsonl', seed: 1 }, /A replay takes these from its log/],
  ])('refuses to start with %o', async (args: Record<string, string | number>, says) => {
    const { exitCode, output } = await simulate(args);
    expect(exitCode).toBe(2);
    expect(output).toMatch(says);
  });

  it('gives the PRD’s own words for everything that may change on a page by itself', () => {
    const plain = (text: string) =>
      text.replace(/[*_`]/g, '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').toLowerCase();
    const prd = plain(readFileSync(join(root, 'docs/PRD.md'), 'utf8'));
    const parts = REASONS.flatMap((reason: string) => reason.split(/\s*\[[^\]]*\]\s*/)).filter(Boolean);
    expect(parts.length).toBeGreaterThan(10);
    expect(parts.filter((part: string) => !prd.includes(plain(part)))).toEqual([]);
  });

  // The simulation reads markdown by itself, so whoever adds sample text in a form that it doesn't know finds out here.
  it('reads everything that its people may write as TCQ does', () => {
    const names = Object.values(AGENDA).flatMap((items) => items.map(({ name }) => name));
    const topics = Object.values(QUEUE_TOPICS).flat();
    const saved = (text: string) => {
      const cleaned = cleanInlineMarkdown(text);
      return cleaned.ok ? cleaned.value : `refused: ${cleaned.reason}`;
    };

    const texts = [...names, ...topics, ...STATEMENTS].map(saved);
    expect(texts.map((text) => formatted(text, 'UTC'))).toEqual(texts.map((text) => extractPlainText(text)));
    expect(names.map(stripUnsupportedMarkdown).filter((name, i) => !reading(names[i]).test(name))).toEqual([]);

    expect(topics.filter((topic) => splitEomMarker(saved(topic)).eom)).toEqual([]);
    const marked = STATEMENTS.flatMap((topic) =>
      EOM_MARKERS.map(([mark]: [(text: string) => string]) => [topic, splitEomMarker(saved(mark(topic)))]),
    );
    expect(marked.filter(([topic, read]) => !read.eom || read.topic !== topic)).toEqual([]);
  });

  it('expects the current item to stay in view as the agenda beside the queue gets shorter', () => {
    const state = {
      agenda: [{ id: 'current', kind: 'item', name: 'Current item' }],
      current: { agendaItemId: 'current', topicSpeakers: [] },
      queue: { orderedIds: [], entries: {}, closed: false },
      users: {},
      chairIds: [],
    };
    // Where the current item is in the list, which has been moved by as much since the last look.
    const page = (height: number, least: number, top: number, jumpedBy = 0) => ({
      ...{ dialogs: [], menus: [], messages: [], fields: [], stored: {}, editedPlaces: [], tab: 'Queue' },
      beside: { height, least, top, bottom: top + 100 },
      scrolled: [{ name: 'Agenda items', top: 500 - top, jumpedBy }],
    });
    const before = page(600, 600, 400);
    const situation = {
      ...{ was: state, is: state, now: 0, ageOf: () => 0, mayCorrect: () => false },
      ...{ closedPoll: null, closedEditors: new Map(), deleting: [], deletingFromAgenda: [], savingQueueFor: [] },
    };
    const wrong = (after: object, then: object = before) =>
      unexplained(then, after, situation).map(({ path }: { path: string }) => path);

    expect(wrong(page(500, 500, 400))).toEqual([]);
    expect(wrong(page(450, 450, 400))).toEqual(['beside']);
    expect(wrong(page(450, 450, 314, -86))).toEqual([]);
    // It may have got taller again by the next look, and then keeps its place.
    expect(wrong(page(600, 450, 314, -86))).toEqual([]);
    expect(wrong(page(600, 600, 314, -86))).toEqual(['scrolled.Agenda items']);
    // Nobody who had scrolled away from it is taken back.
    expect(wrong(page(450, 450, 700), page(600, 600, 700))).toEqual([]);
    expect(wrong(page(450, 450, 314, -386), page(600, 600, 700))).toEqual(['scrolled.Agenda items']);
    // With no room for all of it, its start is in view.
    expect(wrong(page(120, 120, 44, -356))).toEqual([]);
    expect(wrong(page(120, 120, 90, -310))).toEqual(['beside']);
  });

  it('expects a presented queue to say who is next, and several points of order to leave out organisations', () => {
    const point = (id: number) => ({
      id: `${id}`,
      userId: 'alice',
      reason: `Reason ${id}`,
      raisedAt: '',
      supporters: [],
    });
    const shows = (points: number, shown: number) =>
      new Shows({
        state: {
          agenda: [{ id: 'current', kind: 'item', name: 'Current item' }],
          current: { agendaItemId: 'current', topicSpeakers: [] },
          queue: { orderedIds: ['next'], entries: { next: { id: 'next', type: 'topic', topic: '', userId: 'alice' } } },
          pointsOfOrder: Array.from({ length: points }, (_, i) => point(i)),
          users: { alice: { name: 'Alice', organisation: 'Example' } },
          chairIds: [],
        },
        viewer: 'bob',
        zone: 'UTC',
        tab: 'Queue',
        layout: { isPresenting: true, isPhone: false, width: 1920 },
        isWriting: () => false,
        shown,
      });
    expect(shows(3, 0).presented).toHaveLength(1);
    const isOrganisationShown = (points: number) =>
      JSON.stringify(shows(points, 1).pointsOfOrder.rows).includes('(Example)');
    expect([1, 2, 3, 4].map(isOrganisationShown)).toEqual([true, false, false, false]);
  });

  it.skipIf(!canUseBrowser())(
    'expects the tab bar to stay for the keyboard’s focus, and not to return for it',
    async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.setContent(
          '<div id="holder"><nav aria-label="Meeting sections"><button>Queue</button><button>Log</button></nav></div>',
        );
        const stow = (isStowed: boolean) =>
          page.evaluate((is) => document.getElementById('holder')!.toggleAttribute('data-stowed', is), isStowed);
        const rules = async () => (await page.evaluate<{ rule: string }[]>(readLayout)).map(({ rule }) => rule);
        await rules();

        // A tab that was pressed has the focus, which browsers take for the keyboard's once any key is pressed.
        await page.getByText('Queue').click();
        await stow(true);
        await page.keyboard.press('u');
        expect(await page.evaluate(() => document.querySelector('nav :focus-visible') !== null)).toBe(true);
        expect(await rules()).toEqual([]);
        // It should have come back for this.
        await page.keyboard.press('Tab');
        expect(await rules()).toEqual(['is out of sight with the focus in it']);

        // Nor should it go while the focus is the keyboard's, however that came to be.
        await stow(false);
        await page.getByText('Queue').click();
        await page.keyboard.press('u');
        expect(await rules()).toEqual([]);
        await stow(true);
        expect(await rules()).toEqual(['is out of sight with the focus in it']);
      } finally {
        await browser.close();
      }
    },
  );

  it.skipIf(!canUseBrowser())(
    'lets a list scroll by itself in a card that stays in view as the page scrolls',
    async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        const rows = (name: string) => Array.from({ length: 30 }, (_, i) => `<li>${name} ${i}</li>`).join('');
        const withCard = (position: string) =>
          page.setContent(`
          <style>li { height: 40px }</style>
          <div style="height: 400px; overflow: auto">
            <div style="display: flex">
              <div style="position: ${position}; top: 0; align-self: flex-start; overflow: hidden">
                <nav aria-label="Contents" style="max-height: 300px; overflow-y: auto"><ol>${rows('Section')}</ol></nav>
              </div>
              <ol>${rows('Topic')}</ol>
            </div>
          </div>`);
        const rules = async () => (await page.evaluate<{ rule: string }[]>(readLayout)).map(({ rule }) => rule);

        await withCard('sticky');
        expect(await rules()).toEqual([]);
        await withCard('static');
        expect(await rules()).toEqual(['scrolls inside something that scrolls']);
      } finally {
        await browser.close();
      }
    },
  );

  it.skipIf(!canUseBrowser())('expects a menu to open beside its button, whatever it loses later', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent(`
        <button aria-controls="menu" style="position: fixed; top: 300px; left: 100px">Actions</button>
        <div id="menu" role="menu" popover style="inset: auto; left: 100px; margin: 0; border: 0; padding: 0">
          <div role="menuitem" style="height: 50px">Edit</div>
          <div role="menuitem" style="height: 50px">Delete</div>
        </div>`);
      const rules = async () => (await page.evaluate<{ rule: string }[]>(readLayout)).map(({ rule }) => rule);
      /** Close the menu, and open it with its top at `top`. The page is told of each only a moment later. */
      const open = (top: number) =>
        page.evaluate(async (at) => {
          const menu = document.getElementById('menu')!;
          const isTold = () => new Promise((resolve) => menu.addEventListener('toggle', resolve, { once: true }));
          if (menu.matches(':popover-open')) {
            menu.hidePopover();
            await isTold();
          }
          menu.style.top = `${at}px`;
          menu.showPopover();
          await isTold();
        }, top);

      // It's above its button, from before the first look at the page. Then its row is moved, which shows it again where
      // it was, but not its button.
      await open(200);
      expect(await rules()).toEqual([]);
      await page.evaluate(async () => {
        const menu = document.getElementById('menu')!;
        document.querySelector('button')!.style.top = '250px';
        menu.remove();
        document.body.append(menu);
        menu.showPopover();
        await new Promise((resolve) => menu.addEventListener('toggle', resolve, { once: true }));
      });
      expect(await rules()).toEqual([]);

      // An item can't be deleted once it's the current one, so the menu gets shorter.
      await page.evaluate(() => (document.querySelector('button')!.style.top = '300px'));
      await open(200);
      expect(await rules()).toEqual([]);
      await page.evaluate(() => document.querySelector('[role=menuitem]:last-child')!.remove());
      expect(await rules()).toEqual([]);

      await open(200);
      expect(await rules()).toEqual(['is away from what opened it']);
    } finally {
      await browser.close();
    }
  });

  it.skipIf(!canUseBrowser())('tells the Log from its contents list, which scrolls by itself', async () => {
    const browser = await chromium.launch();
    try {
      const rows = (name: string) => Array.from({ length: 30 }, (_, i) => `<li>${name} ${i}</li>`).join('');
      const { page, jumped, scrollTo } = await openTab(
        browser,
        `
        <style>li { height: 40px } nav { position: sticky; top: 0; height: 300px; overflow: auto }</style>
        <div role="tabpanel">
          <div data-tab-scroller style="display: flex; height: 400px; overflow: auto">
            <nav aria-label="Contents"><ol>${rows('Section')}</ol></nav>
            <ol>${rows('Topic')}</ol>
          </div>
        </div>`,
      );
      await scrollTo(200);
      await jumped();

      // It follows what is being read.
      await page.evaluate(() => (document.querySelector('nav')!.scrollTop = 200));
      expect(await jumped()).toBe(0);

      // It stays in view as the Log scrolls.
      await scrollTo(320);
      expect(await jumped()).toBe(-120);
    } finally {
      await browser.close();
    }
  });

  it.skipIf(!canUseBrowser())('goes by what can be seen of a tab, not by what is under the lines over it', async () => {
    const browser = await chromium.launch();
    try {
      const rows = Array.from({ length: 10 }, (_, i) => `<li>Topic ${i}</li>`).join('');
      const { page, jumped, scrollTo } = await openTab(
        browser,
        `
        <style>ol, ul { margin: 0 } li { height: 40px } ul { position: absolute; inset: 0 0 auto; height: 100px }</style>
        <div role="tabpanel" style="position: relative">
          <div><ul data-points-of-order-overlay><li>Point of Order</li></ul></div>
          <div data-tab-scroller style="height: 400px; overflow: auto"><ol aria-label="Queued speakers">${rows}</ol><div style="height: 800px"></div></div>
        </div>`,
      );
      // The last 2 topics are all under the lines, and then 1 of them partly shows.
      await scrollTo(320);
      await jumped();
      await scrollTo(280);
      expect(await jumped()).toBe(0);
      await scrollTo(240);
      expect(await jumped()).toBe(40);

      // What is under the lines stays where it is as 1 of them goes, and all that shows moves up.
      await scrollTo(80);
      await jumped();
      await page.evaluate(() => document.querySelectorAll('ol > li')[3].remove());
      // Nothing above it has changed, but the browser may have scrolled to keep what shows where it was.
      await scrollTo(81);
      expect(await jumped()).toBe(-41);
    } finally {
      await browser.close();
    }
  });

  it.skipIf(!canUseBrowser())(
    'lets a section of the Log make way for what comes after one whose end is in view',
    async () => {
      const browser = await chromium.launch();
      try {
        const { page, jumped, scrollTo } = await openTab(
          browser,
          `
        <style>h3 { height: 40px; margin: 0 }</style>
        <div role="tabpanel">
          <div data-tab-scroller style="height: 400px; overflow: auto; overflow-anchor: none">
            <section data-contents-section="first"><h3>Item 1</h3><div id="turns" style="height: 500px"></div></section>
            <div id="between" style="height: 20px"></div>
            <section data-contents-section="second"><h3>Item 2</h3><div style="height: 2000px"></div></section>
          </div>
        </div>`,
        );
        const setHeight = (id: string, height: number) =>
          page.evaluate(({ id, height }) => void (document.getElementById(id)!.style.height = `${height}px`), {
            id,
            height,
          });

        // The last 8px of the first section are in view. A heading then takes the place of the line after it.
        await scrollTo(532);
        await jumped();
        await setHeight('between', 60);
        expect(await jumped()).toBe(0);
        // Something is added to the first section, out of sight.
        await setHeight('turns', 530);
        expect(await jumped()).toBe(30);
      } finally {
        await browser.close();
      }
    },
  );

  it.skipIf(!canUseBrowser())('expects a row that is being dragged to stay where it is, and no other to', async () => {
    const browser = await chromium.launch();
    try {
      const rows = Array.from(
        { length: 20 },
        (_, i) => `<li><span role="button" aria-roledescription="sortable" tabindex="0">Item ${i}</span></li>`,
      );
      const { page, jumped } = await openTab(
        browser,
        `
        <style>ol { margin: 0 } li { height: 40px }</style>
        <div role="tabpanel">
          <div data-tab-scroller style="height: 400px; overflow: auto">
            <ol aria-label="Agenda items">${rows.join('')}</ol>
          </div>
        </div>`,
      );
      /** How far things are taken to have moved as another chair moves item 10 up by 5 places, and the page follows it. */
      const follow = async (isHeld: boolean, isHandleInView = true) => {
        const move = (by: number, pressed: boolean) =>
          page.evaluate(
            ({ by, pressed, isHandleInView }) => {
              const handle = [...document.querySelectorAll<HTMLElement>('[role=button]')].find(
                (one) => one.textContent === 'Item 10',
              )!;
              const row = handle.closest('li')!;
              const others = [...row.parentElement!.children].filter((one) => one !== row);
              others[10 - by].before(row);
              if (pressed) handle.setAttribute('aria-pressed', 'true');
              else handle.removeAttribute('aria-pressed');
              if (!isHandleInView) handle.style.cssText = 'position: relative; top: -800px';
              handle.focus({ preventScroll: true });
              document.querySelector('[data-tab-scroller]')!.scrollTop = 300 - by * 40;
            },
            { by, pressed, isHandleInView },
          );
        await move(0, isHeld);
        await jumped();
        await move(5, isHeld);
        return jumped();
      };
      expect(await follow(false)).toBe(200);
      expect(await follow(true)).toBe(0);
      // They have scrolled away from what they were doing, though not from the whole of its row.
      expect(await follow(true, false)).toBe(200);
    } finally {
      await browser.close();
    }
  });

  it.skipIf(!canUseBrowser())(
    'expects the presenters who do not fit beside an item’s name to be left out',
    async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        const rules = async (name: string, heading = 'agenda-item-heading') => {
          await page.setContent(`
          <style>
            #line { display: flex; flex-wrap: wrap; width: 400px; height: 20px; line-height: 20px; overflow: hidden }
            p { margin: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden }
          </style>
          <section>
            <h2 id="${heading}">Agenda item</h2>
            <div><div id="line"><p>${name}</p><div>Alice, and somebody else who presents it</div></div></div>
          </section>`);
          return (await page.evaluate<{ rule: string }[]>(readLayout)).map(({ rule }) => rule);
        };
        expect(await rules('A name that is far too long for the only line that there is. '.repeat(3))).toEqual([]);
        expect(await rules('A name that fits on the line, but leaves no room')).toEqual([]);
        // Nothing else is left out like that.
        expect(await rules('A name that fits on the line, but leaves no room', 'speaking-heading')).toEqual([
          'is cut off',
        ]);
      } finally {
        await browser.close();
      }
    },
  );

  it.skipIf(!canUseBrowser())('expects right-to-left text to leave what is around it in order', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const rules = async (html: string, options: string[] = []) => {
        await page.setContent(`<style>p { width: 60px; white-space: nowrap }</style>${html}`);
        return (await page.evaluate<{ rule: string }[], string[]>(readLayout, options)).map(({ rule }) => rule);
      };
      const INTO = 'runs from right to left into what is around it';
      const SAYS = 'مرحبا 3';

      // An element, or characters in a string, may keep it apart.
      expect(await rules(`<div>${SAYS} · 2 items</div>`)).toEqual([INTO]);
      expect(await rules(`<div><span>${SAYS}</span> · 2 items</div>`)).toEqual([INTO]);
      expect(await rules(`<div><bdi>${SAYS}</bdi> · 2 items</div>`)).toEqual([]);
      expect(await rules(`<div>\u2068${SAYS}\u2069 · 2 items</div>`)).toEqual([]);
      expect(await rules(`<div dir="auto">${SAYS}</div>`)).toEqual([]);
      expect(await rules(`<div style="unicode-bidi: plaintext">${SAYS}</div>`)).toEqual([]);

      // What is in a tooltip, unless it only repeats its element, or a list, has nothing but those characters.
      expect(await rules(`<div title="${SAYS} (@alice)">Alice</div>`)).toEqual([INTO]);
      expect(await rules(`<div title="${SAYS}"><bdi>${SAYS}</bdi></div>`)).toEqual([]);
      // Nor does one that is an option of the poll have anything else in it, beside the option's emoji and votes.
      expect(await rules(`<div title="${SAYS}">👍 1</div>`)).toEqual([INTO]);
      expect(await rules(`<div title="${SAYS}">👍 1</div>`, [SAYS])).toEqual([]);
      expect(await rules(`<select><option>After “${SAYS}”</option></select>`)).toEqual([INTO]);
      expect(await rules(`<select><option>After “\u2068${SAYS}\u2069”</option></select>`)).toEqual([]);

      // It is cut short at its end, which is on the left.
      const long = SAYS.repeat(5);
      const cut = (inner: string) => `<p style="overflow: hidden; text-overflow: ellipsis">${inner}</p>`;
      expect(await rules(cut(`<bdi>${long}</bdi>`))).toEqual(['is cut short at its beginning']);
      expect(await rules(cut(`<bdi>${long}</bdi>`).replace('<p', '<p dir="auto"'))).toEqual([
        'is cut short at its beginning',
      ]);
      expect(await rules(cut(long).replace('<p', '<p dir="auto"'))).toEqual([]);
      // Only what the cut falls in has lost anything, such as whatever is in brackets after a name.
      expect(await rules(cut(`<bdi>${SAYS}</bdi> (an organisation)`))).toEqual([]);
      expect(await rules(cut(`<bdi>${long}</bdi> (an organisation)`))).toEqual(['is cut short at its beginning']);

      // "A field takes that direction as the text is typed."
      const typed = async (field: string) => {
        await page.setContent(field);
        await page.locator('input').fill(SAYS);
        return (await page.evaluate<{ rule: string }[]>(readLayout)).map(({ rule }) => rule);
      };
      expect(await typed('<input type="text">')).toEqual(['is written in the wrong direction']);
      expect(await typed('<input type="text" dir="auto">')).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  // Each has a seed that comes to what the fault takes before long. A change to the
  // simulation makes every seed a different meeting, so the next few are tried as
  // well. If nobody notices in any of them, something may no longer be checked.
  it.each([
    // Failures to do the job.
    ['a new entry is not broadcast', 1, /a client has something else than the server/],
    ['a conclusion is lost', 2, /isn’t as it should be/],
    ['a vote is counted twice', 1, /isn’t as it should be/],
    ['an import loses its last row', 4, /isn’t as it should be/],
    ['an agenda that is read leaves out its last row', 1, /the response is wrong/],
    ['whatever is chosen to come next, the agenda decides', 1, /isn’t as it should be/],
    ['presenters cannot correct conclusions', 4, /isn’t as it should be/],
    ['an edit is never answered', 1, /the answer was wrong/],
    ['nobody is told that an author has lost their connection', 2, /a client has something else than the server/],
    ['a poll goes on once its item has ended', 2, /isn’t as it should be/],
    ['a correction does not reach the agenda', 3, /isn’t as it should be/],
    ['polls do not count as using the meeting', 1, /the time of the last activity is wrong/],
    ['a wrong time is given to a finished item', 2, /isn’t as it should be/],
    ['a topic finished once its author has been called does not reach the log', 1, /isn’t as it should be/],
    ['the next session starts as soon as one has ended', 1, /isn’t as it should be/],
    ['what is left of the queue is not put off with its item', 1, /isn’t as it should be/],
    // Side effects.
    ['an entry is added twice', 1, /isn’t as it should be/],
    ['an edit changes somebody else’s topic', 3, /isn’t as it should be/],
    ['an undo loses the +1s', 48, /isn’t as it should be/],
    ['a saved queue comes back without its +1s', 8, /isn’t as it should be/],
    ['a saved queue stays with its item once that has started', 1, /isn’t as it should be/],
    ['a paused meeting loses its place as the agenda is rearranged', 5, /isn’t as it should be/],
    ['a concluded meeting that is given another item pauses from then', 8, /isn’t as it should be/],
    ['a +1 reopens the queue', 9, /isn’t as it should be/],
    ['the queue stays closed after the agenda moves on', 3, /isn’t as it should be/],
    ['editing an agenda item forgets its conclusion', 36, /isn’t as it should be/],
    ['moving an agenda item renames the one after it', 6, /isn’t as it should be/],
    ['a new chair loses their place in the queue', 3, /isn’t as it should be/],
    ['a poll ending withdraws the poll requests', 3, /isn’t as it should be/],
    ['a vote closes the queue of another meeting', 1, /isn’t as it should be/],
    ['points of order are taken down as the agenda moves on', 2, /isn’t as it should be/],
    ['a new reason keeps the +1s of the old one', 5, /isn’t as it should be/],
    ['a correction changes the conclusion of another item', 3, /isn’t as it should be/],
    ['a poll request is shown to everybody', 1, /a client has something else than the server/],
    [
      'points of order are shown to everybody once the meeting has concluded',
      2,
      /a client has something else than the server/,
    ],
    ['anybody can correct a conclusion', 1, /it should have been refused/],
    ['the log says something else to those who are there', 5, /a client has another log than the server/],
    ['everybody is told of a refusal', 5, /somebody was told of an/],
    ['moving an agenda item logs an error', 6, /the server logged an error/],
    // Races.
    ['Next speaker does not check who was speaking', 4, /./],
    ['Next agenda item does not check which item was current', 1, /it should have been refused/],
    ['a chair’s rights are never checked again', 2, /./],
    // Waits.
    ['an import forgets what was done while it waited', 5, /isn’t as it should be/],
    ['a queue is saved with an item that has started meanwhile', 4, /the time of the last activity is wrong/],
    ['a save does not wait for an earlier one', 2, /an older copy of the meeting was saved over a newer one/],
  ])('notices that %s', async (fault, seed, says) => {
    const { exitCode, first } = await simulateUntil(says, { ...small, fuel: 1500, seed, fault });
    expect(first).toMatch(says);
    expect(exitCode).toBe(1);
  });

  // The focus may be dropped for other reasons, so those faults say what has to have been done.
  it.skipIf(!canUseBrowser()).each([
    ['a draft is cleared when the queue changes', 6, /while they did nothing, their page changed its fields/],
    ['whoever is called loses what they were typing', 10, /while they did nothing, their page changed its fields/],
    [
      'a poll takes the focus as it opens',
      13,
      /start a poll.*\n.*while they did nothing, their page changed its focus/,
    ],
    [
      'a point of order takes the focus as it is raised',
      17,
      /raise a point of order.*\n.*while they did nothing, their page changed its focus/,
    ],
    ['the results of a poll go at once', 3, /while they did nothing, their page changed its poll/],
    ['a dialog closes when the queue changes', 6, /while they did nothing, their page changed its dialogs/],
    [
      'the focus is dropped when the queue changes',
      8,
      /(queue a|call the next).*\n.*while they did nothing, their page changed its focus/,
    ],
    [
      'the page scrolls to the top when the agenda changes',
      3,
      /while they did nothing, their page changed its scrolled/,
    ],
    ['a form opens when the agenda changes', 14, /while they did nothing, their page changed its fields/],
    ['what is ticked in an import changes as time passes', 19, /their page changed its|wrong about: import agenda/],
    ['the page is too wide', 3, /something on the page scrolls sideways/],
    ['something lies over the buttons', 3, /something on the page is covered/],
    ['a list of suggestions lies over its own field', 14, /something on the page is covered by its own suggestions/],
    ['a menu lies away from its button', 1, /something on the page is away from what opened it/],
    ['an open menu goes with its button', 43, /something on the page has moved since it opened/],
    ['the tabs stay away once they have gone', 2, /something on the page is out of sight|bring the tabs back/],
    [
      'nothing stands in for the cards that have scrolled away',
      9,
      /something on the page has scrolled away with nothing to stand in for it/,
    ],
    [
      'the agenda beside the queue stays where it was as the current item changes or is moved',
      54,
      /while they did nothing, their page changed its beside/,
    ],
  ])('notices in a browser, and only there, that %s', async (fault, seed, says) => {
    const meeting = { ...small, 'browser-participants': 1, fuel: 900, seed, fault };
    const { exitCode, first, path } = await simulateUntil(says, meeting);
    expect(first).toMatch(says);
    expect(exitCode).toBe(1);

    // Everybody does the same again, with nobody in a browser. They may come to
    // something else that is wrong, but not to this.
    const [header, ...lines] = readLines(path);
    const people = header.people.map((person: object) => ({ ...person, client: 'api' }));
    const changed = join(dirname(path), 'without-a-browser.jsonl');
    writeFileSync(changed, [{ ...header, people }, ...lines].map((line) => JSON.stringify(line)).join('\n'));
    const { exitCode: exitCodeWithout, output } = await simulate({ replay: changed });
    expect(exitCodeWithout).not.toBe(2);
    expect(output).not.toMatch(says);
  });

  it('doesn’t take the server’s word for what it had before somebody left', async () => {
    // Who is connected, as the server knows it and as the simulation does.
    const onServer = new Map([['alice', [0, 0]]]);
    const traffic = new Map(onServer);
    const server = {
      held: new Map(),
      lines: [],
      progress: () =>
        Promise.resolve({ open: [], running: [], storing: 0, logged: 0, traffic: Object.fromEntries(onServer) }),
      snapshot() {
        const copy = [...onServer.keys()];
        // Alice leaves while the copy is on its way, which the server hears of a little later.
        traffic.clear();
        setTimeout(() => onServer.clear(), 20);
        return Promise.resolve(copy);
      },
    };
    const engine = new Engine({ server });
    engine.links.add({ traffic, person: { name: 'Alice' } });
    expect((await engine.settle()).meetings).toEqual([]);
  });

  it.each([
    ['the same tab, where the address names it', '/meeting/a#log', false, 'Log'],
    ['the Queue, where the address names none', '/meeting/a', false, 'Queue'],
    ['the Log, where the address names none and the meeting has concluded', '/meeting/a', true, 'Log'],
  ])('expects a page that loads again to show %s', async (_, address, hasConcluded, tab) => {
    const compared: unknown[][] = [];
    // It has its tabs before it has the meeting, and draws that only once it has had its turn.
    let shown = 'Log';
    const link = {
      page: { evaluate: () => Promise.resolve({ tab: shown, address, stored: {} }) },
      state: { current: { startedAt: '2035-01-01T10:00:00Z', ...(!hasConcluded && { agendaItemId: 'current' }) } },
      reload() {
        shown = 'whichever comes first';
        return Promise.resolve();
      },
    };
    const hands = {
      steps: [],
      rest() {
        shown = tab;
        return Promise.resolve();
      },
    };
    const context = {
      link,
      depart: () => Promise.resolve(),
      waitFor: (promise: Promise<void>) => promise,
      check: (...args: unknown[]) => compared.push(args),
    };
    await reloadPage.browser['by reloading it'](hands, {}, context);
    const kept = { tab, address, stored: {} };
    expect(compared).toEqual([[expect.any(String), kept, kept]]);
  });

  it('marks a time that the viewer’s clocks show twice as they go back', () => {
    const at = (iso: string) => Date.parse(iso);
    // Lord Howe Island's go back from 02:00 to 01:30 at 15:00 UTC.
    expect(repeatMark(at('2035-03-31T14:40Z'), 'Australia/Lord_Howe')).toBe(' (first)');
    expect(repeatMark(at('2035-03-31T15:10Z'), 'Australia/Lord_Howe')).toBe(' (second)');
    expect(repeatMark(at('2035-03-31T14:20Z'), 'Australia/Lord_Howe')).toBe('');
    expect(repeatMark(at('2035-03-31T15:40Z'), 'Australia/Lord_Howe')).toBe('');
    // As the log gives times.
    expect(repeatMark('2035-03-31T15:10:00.000Z', 'Australia/Lord_Howe')).toBe(' (second)');
    // New York's go back from 02:00 to 01:00 at 06:00 UTC, which is no change in UTC or Kolkata.
    expect(repeatMark(at('2035-11-04T05:30Z'), 'America/New_York')).toBe(' (first)');
    expect(repeatMark(at('2035-11-04T06:30Z'), 'America/New_York')).toBe(' (second)');
    for (const zone of ['UTC', 'Asia/Kolkata']) expect(repeatMark(at('2035-11-04T05:30Z'), zone)).toBe('');
    // Clocks that go forward skip times, and repeat none.
    expect(repeatMark(at('2035-03-11T06:30Z'), 'America/New_York')).toBe('');
  });

  // Another chair may have just started the poll from it, which is why the server says so.
  it('takes either reason for refusing to approve a poll request that has gone while a poll is running', () => {
    const meeting = { poll: { options: [] }, pollRequests: [], chairIds: ['github:1'] };
    const { refused } = RULES['poll:approveRequest']({ meeting }, { id: 'gone' }, { key: 'github:1', chair: true });
    expect('Couldn’t approve the request, as a poll is running. Close that one first.').toMatch(refused);
    expect('Couldn’t create the poll, as the request just changed.').toMatch(refused);
  });

  it('pairs each notification with what it can only be for', () => {
    const title = 'You’re up next';
    const shown = ['No concerns here', 'Clarifying question'].map((body) => ({ title, body }));
    // What somebody is still writing is due without its topic, which would fit either.
    const written = { title, says: 'No concerns here' };
    const unwritten = { title, says: '' };
    for (const due of [
      [unwritten, { ...written, may: true }],
      [{ ...unwritten, may: true }, written],
      [unwritten, written],
    ]) {
      expect(unexpected(due, shown)).toEqual([]);
    }

    expect(unexpected([written], shown)).toMatchObject([{ path: 'extra', actual: `${title}: Clarifying question` }]);
    expect(unexpected([written, unwritten], shown.slice(0, 1))).toMatchObject([{ path: 'missing' }]);
    // One that has to come goes before one that only may.
    expect(unexpected([{ ...written, may: true }, unwritten], shown.slice(0, 1))).toEqual([]);
  });

  it('reports what went wrong on a page even if it can’t be drawn', async () => {
    const page = {
      screenshot: () => Promise.reject(new Error('Timeout 20000ms exceeded.')),
      content: () => Promise.resolve('<!doctype html>'),
    };
    await expect(pictureOf(page)).resolves.toEqual({ 'page.html': '<!doctype html>' });
  });

  it('lets no time pass once nobody is left who waits for any', async () => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => (resolve = done));
    let looks = 0;
    const engine = {
      now: 0,
      nextWait: Infinity,
      isBetweenAttempts: true,
      async until() {
        // Alice has her answer while everything comes to rest for the 2nd time, and has nothing more to do.
        if (++looks !== 2) return;
        resolve();
        await answered;
        pastime.finish();
      },
      advanceTo(time: number) {
        this.now = time;
        return Promise.resolve();
      },
    };
    const pastime = new Pastime(engine, 1);
    const answered = pastime.waitFor(promise);
    await answered;
    await pastime.still;
    expect(engine.now).toBe(0);
  });

  it('doesn’t go on from something until whatever that set off has come to rest', async () => {
    // Saving starts just as the promise settles, after everything had come to rest.
    let resolve = () => {};
    const promise = new Promise<void>((done) => (resolve = done));
    let storing = 0;
    let hasLooked = false;
    const server = {
      held: new Map(),
      lines: [],
      progress: () => Promise.resolve({ open: [], running: [], storing, logged: 0, traffic: {} }),
      snapshot() {
        if (!hasLooked) {
          hasLooked = true;
          queueMicrotask(() => {
            storing = 1;
            resolve();
            setTimeout(() => (storing = 0), 50);
          });
        }
        return Promise.resolve([]);
      },
    };
    const engine = new Engine({ server });
    await engine.until(promise);
    expect(storing).toBe(0);
  });

  it('waits for a page that reloads for a new version to connect, however many attempts that takes', async () => {
    // The page says that there is a new version, loads it 10 s later, and connects only at its 2nd attempt, 1 s after that.
    const link = {
      get connected() {
        return engine.now < 10_000 || engine.now >= 11_000;
      },
      get isOutdated() {
        return engine.now < 10_000;
      },
    };
    const engine = {
      now: 0,
      departures: [],
      until: (promise: Promise<unknown>) => promise,
      advanceTo(now: number) {
        engine.now = now;
        return Promise.resolve();
      },
    };
    const person = { name: 'Reader', usesBrowser: true, links: [link] };
    const problems: object[] = [];
    const attendance = new Attendance({
      engine,
      server: { version: 'new' },
      pages: { look: () => Promise.resolve() },
      people: [person],
      report: (problem: object) => problems.push(problem),
    });
    await attendance.recover(person);
    expect(link.connected).toBe(true);
    expect(problems).toEqual([]);
  });

  // The system gives a server that listens on every address a port that another program may already have on 127.0.0.1
  // alone, and that program would then answer in its place.
  it('runs its server where no other program can answer instead', async () => {
    const simulated = await ServerProcess.start({
      now: () => Date.UTC(2035, 0, 1),
      admins: '',
      agendaHosts: [],
      random: new Random('ports'),
    });
    const other = createServer();
    try {
      other.listen(Number(new URL(simulated.url).port), '127.0.0.1');
      await expect(once(other, 'listening')).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      other.close();
      await simulated.stop();
    }
  });

  // A page's clock can go from before its 1st attempt to after it has given up on that and tried again, all at once.
  it('keeps the connection that a page is using when an attempt that it gave up on is answered last', async () => {
    const handshakes: ServerResponse[] = [];
    const closed: (string | null)[] = [];
    const server = createServer((req, res) => {
      const id = new URL(req.url ?? '', 'http://server').searchParams.get('sid');
      if (id === null) handshakes.push(res);
      else if (req.method === 'POST') {
        closed.push(id);
        res.end('ok');
      }
      // Otherwise it's asking for what comes next, and nothing does.
    });
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const routes: ((route: object) => Promise<void>)[] = [];
      const context = {
        on() {},
        route: (_: unknown, handle: (route: object) => Promise<void>) => routes.push(handle),
        routeWebSocket() {},
      };
      const network = new PageNetwork({ url }, 'alice');
      await network.attach(context);
      const page = {};
      const attempt = () => {
        const request = {
          url: () => `${url}/socket.io/?transport=polling`,
          method: () => 'GET',
          frame: () => ({ page: () => page }),
          allHeaders: () => Promise.resolve({}),
          failure: () => null,
        };
        // The route for polling is added last.
        return routes.at(-1)!({
          request: () => request,
          fulfill: () => Promise.resolve(),
          abort: () => Promise.resolve(),
        });
      };
      const attempts: Promise<void>[] = [];
      for (let i = 0; i < 2; i++) {
        const asked = once(server, 'request');
        attempts.push(attempt());
        await asked;
      }
      handshakes[1].end('0{"sid":"in use"}');
      await attempts[1];
      handshakes[0].end('0{"sid":"given up on"}');
      await attempts[0];
      expect(closed).toEqual(['given up on']);
      expect([...network.traffic.keys()]).toEqual(['in use']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('stops early, and says so, when the meeting can’t go on', async () => {
    const { exitCode, output } = await simulate({
      ...small,
      seed: 2,
      fuel: 900,
      fault: 'the server never starts again',
    });
    expect(exitCode).toBe(2);
    expect(output).toMatch(/had to stop early/);
  });
});
