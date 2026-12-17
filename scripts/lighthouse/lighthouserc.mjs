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
 * The limits on sizes and requests are about 5% above what was measured, or 5 kB
 * and 1 request for a step that loads next to nothing. These are the same in
 * every run, however busy the machine, so going over one always means that
 * something changed. Those on shift are just above the most in any run. Times do
 * depend on the machine, so theirs have more room.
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
 * - `requests`: how many requests it makes, which include those for avatars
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
    requests: 18,
    shift: 0.03,
    firstPaint: 1200,
    mainPaint: 4500,
    blocking: 100,
  },

  'participant/open-meeting': {
    start: 137,
    scripts: 378,
    styles: 24,
    total: 410,
    requests: 36,
    shift: 0.01,
    firstPaint: 1200,
    mainPaint: 5000,
    blocking: 150,
  },
  'participant/add-topic': { scripts: 5, total: 5, requests: 2, shift: 0.01, blocking: 100, response: 100 },
  // Over 0.1, but nothing moves that anyone can see. The participant has scrolled
  // down the queue to the topic they added. As the entry at its top is called,
  // the browser keeps what is on the screen where it was, and only the top of the
  // queue's box moves, above it.
  'participant/vote': { scripts: 5, total: 5, requests: 3, shift: 0.11, blocking: 100, response: 100 },
  'participant/open-log': { scripts: 5, total: 5, requests: 28, shift: 0.05, blocking: 250, response: 400 },
  'participant/reload': {
    scripts: 5,
    styles: 5,
    total: 12,
    requests: 48,
    shift: 0.01,
    firstPaint: 900,
    mainPaint: 1600,
    blocking: 200,
  },

  'chair/home': {
    start: 137,
    scripts: 282,
    styles: 24,
    total: 309,
    requests: 18,
    shift: 0.01,
    firstPaint: 400,
    mainPaint: 1000,
    blocking: 50,
  },
  'chair/open-meeting': { scripts: 104, total: 110, requests: 23, shift: 0.01, blocking: 100, response: 100 },
  'chair/next-speaker': { scripts: 5, total: 5, requests: 3, shift: 0.04, blocking: 50, response: 100 },
  'chair/create-poll': { scripts: 100, total: 100, requests: 2, shift: 0.01, blocking: 50, response: 100 },
  'chair/advance-agenda': { scripts: 5, total: 5, requests: 2, shift: 0.01, blocking: 50, response: 150 },
};

const BYTES_PER_KB = 1000;

/**
 * How each limit is checked: Lighthouse's audit, or one that `run.mjs` adds,
 * what to multiply the limit by for its units, and how to treat the runs of a
 * step.
 *
 * For what hardly varies, the middle run counts, and going over the limit fails
 * the check. For times it is the best run, as the others were only slowed by
 * whatever else the machine was doing. Going over one of those is a warning, as
 * their limits were set on a laptop, not from CI's own runs.
 */
const CHECKS = {
  start: ['start-up-size', BYTES_PER_KB, 'error', 'median'],
  scripts: ['resource-summary:script:size', BYTES_PER_KB, 'error', 'median'],
  styles: ['resource-summary:stylesheet:size', BYTES_PER_KB, 'error', 'median'],
  total: ['resource-summary:total:size', BYTES_PER_KB, 'error', 'median'],
  requests: ['resource-summary:total:count', 1, 'error', 'median'],
  shift: ['cumulative-layout-shift', 1, 'error', 'median'],
  firstPaint: ['first-contentful-paint', 1, 'warn', 'optimistic'],
  mainPaint: ['largest-contentful-paint', 1, 'warn', 'optimistic'],
  blocking: ['total-blocking-time', 1, 'warn', 'optimistic'],
  response: ['interaction-to-next-paint', 1, 'warn', 'optimistic'],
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
            const [audit, unit, level, aggregationMethod] = CHECKS[measure];
            return [audit, [level, { maxNumericValue: limit * unit, aggregationMethod }]];
          }),
        ),
      })),
    },
  },
};
