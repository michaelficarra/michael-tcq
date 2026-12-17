/**
 * What each step of each flow may cost, which `npm run lighthouse` has
 * Lighthouse CI check.
 *
 * If a change goes over a limit, first see why: compare the step's report in
 * `.lighthouseci/flows/` with one from before. A page that now loads code it
 * doesn't use is a mistake to fix. Raise a limit only for a cost that the
 * change is worth, and in the same commit, so that whoever reviews the change
 * sees what it costs. Lower one once a step costs much less than it allows, or
 * the saving can be lost again without anyone noticing.
 *
 * Every limit has some room above what was measured, so that nothing fails for
 * having come out a little different this time. Sizes are within 1 kB of each
 * other in every run, however busy the machine, so about 5% is plenty, or 5 kB
 * for a step that loads next to nothing. Requests have 3 to spare, as the home
 * page asks for the user's meetings again every so often, which a slow machine
 * gives it longer to do. Layout shift has about 0.01 or more, as how text wraps
 * depends on the fonts installed.
 *
 * Times have the most, as some of GitHub's machines are almost twice as fast as
 * others. Each limit is above the slowest of the 42 runs in the first 14 jobs
 * there, though only the best of a job's 3 runs counts. `response` has 1.5 times
 * what the slowest job measured, and `blocking`, which varies the most, 2 times,
 * but neither is under 100 ms. So what they catch has become 2 to 3 times as
 * slow, or worse. A new browser can move them as well: Chrome 160 takes 18% less
 * time than 159 to run the same scripts.
 */

/**
 * The limits for each step, by its flow and name:
 *
 * - `start`: what has to be downloaded before the page can draw anything,
 *   compressed, in kB. Code that `App.tsx` comes to import, directly or not,
 *   adds to this, on every page, even if it would have been downloaded later
 *   anyway. How long it takes shows in `firstPaint` less than it should, as
 *   Lighthouse takes scripts of type `module` not to hold the page up.
 * - `scripts`, `styles`, and `total`: everything the browser downloads, likewise
 * - `requests`: how many requests it makes to TCQ
 * - `shift`: how far what is already on the page moves (Cumulative Layout
 *   Shift), where Lighthouse calls more than 0.1 too much
 * - `firstPaint` and `mainPaint`: when anything appears, and when the largest
 *   thing in view does (First and Largest Contentful Paint), in ms
 * - `blocking`: how long the page is too busy to respond (Total Blocking Time), in ms
 * - `response`: how long the page takes to show a response to a press or a key
 *   (Interaction to Next Paint), in ms
 */
export const BUDGETS = {
  'newcomer/sign-in': {
    start: 137,
    scripts: 375,
    styles: 24,
    total: 402,
    requests: 20,
    shift: 0.03,
    firstPaint: 1200,
    mainPaint: 4500,
    blocking: 175,
  },

  'participant/open-meeting': {
    start: 137,
    scripts: 378,
    styles: 24,
    total: 410,
    requests: 21,
    shift: 0.01,
    firstPaint: 1200,
    mainPaint: 5000,
    blocking: 550,
  },
  'participant/add-topic': { scripts: 5, total: 5, requests: 3, shift: 0.01, blocking: 300, response: 100 },
  // The shift is 0.02 in CI but 0.1 on a Mac, though nothing moves that anyone can
  // see. The participant has scrolled down the queue to the topic they added. As
  // the entry at its top is called, the browser keeps what is on the screen where
  // it was, and only the top of the queue's box moves, above it.
  'participant/vote': { scripts: 5, total: 5, requests: 3, shift: 0.12, blocking: 350, response: 100 },
  'participant/open-log': { scripts: 5, total: 5, requests: 4, shift: 0.06, blocking: 350, response: 225 },
  'participant/reload': {
    scripts: 5,
    styles: 5,
    total: 12,
    requests: 21,
    shift: 0.01,
    firstPaint: 900,
    mainPaint: 1600,
    blocking: 400,
  },

  'chair/home': {
    start: 137,
    scripts: 282,
    styles: 24,
    total: 309,
    requests: 19,
    shift: 0.01,
    firstPaint: 400,
    mainPaint: 1000,
    blocking: 100,
  },
  'chair/open-meeting': { scripts: 104, total: 110, requests: 8, shift: 0.02, blocking: 250, response: 100 },
  'chair/next-speaker': { scripts: 5, total: 5, requests: 3, shift: 0.05, blocking: 100, response: 100 },
  'chair/create-poll': { scripts: 100, total: 100, requests: 4, shift: 0.01, blocking: 100, response: 125 },
  'chair/advance-agenda': { scripts: 5, total: 5, requests: 3, shift: 0.02, blocking: 100, response: 200 },
};

const BYTES_PER_KB = 1000;

/**
 * How each limit is checked: Lighthouse's audit, or one that `run.mjs` adds,
 * what to multiply the limit by for its units, and which of a step's runs counts.
 *
 * For what hardly varies between runs, that is the middle one. For times it is
 * the best, as the others were only slowed by whatever else the machine was
 * doing.
 */
const CHECKS = {
  start: ['start-up-size', BYTES_PER_KB, 'median'],
  scripts: ['resource-summary:script:size', BYTES_PER_KB, 'median'],
  styles: ['resource-summary:stylesheet:size', BYTES_PER_KB, 'median'],
  total: ['resource-summary:total:size', BYTES_PER_KB, 'median'],
  requests: ['app-requests', 1, 'median'],
  shift: ['cumulative-layout-shift', 1, 'median'],
  firstPaint: ['first-contentful-paint', 1, 'optimistic'],
  mainPaint: ['largest-contentful-paint', 1, 'optimistic'],
  blocking: ['total-blocking-time', 1, 'optimistic'],
  response: ['interaction-to-next-paint', 1, 'optimistic'],
};

/**
 * The address that the reports of a step are saved under. Lighthouse CI groups
 * reports by address to find the runs of the same thing, but a meeting's is
 * different every time, and several steps share it. So each step is given one
 * of its own, in a domain that can't exist.
 */
export function stepAddress(step) {
  return `https://tcq.invalid/${step}`;
}

/** Lighthouse CI's own configuration, made from the above. */
export default {
  ci: {
    assert: {
      assertMatrix: Object.entries(BUDGETS).map(([step, limits]) => ({
        matchingUrlPattern: `^${RegExp.escape(stepAddress(step))}$`,
        assertions: Object.fromEntries(
          Object.entries(limits).map(([measure, limit]) => {
            const [audit, unit, aggregationMethod] = CHECKS[measure];
            return [audit, ['error', { maxNumericValue: limit * unit, aggregationMethod }]];
          }),
        ),
      })),
    },
  },
};
