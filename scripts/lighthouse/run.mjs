#!/usr/bin/env node
//
// Measure how fast TCQ is for somebody taking part in a meeting, with
// Lighthouse.
//
// Each file in `flows/` is something that people do, as a Lighthouse user flow:
// pages that they load, and things that they do once there. This starts what
// would be deployed, runs each flow several times, and saves a Lighthouse
// report of every step to `.lighthouseci/`. Open a report in
// `.lighthouseci/flows/` to see what a flow spent its time on.
//
// Flags:
//   --runs=<n>             Run each flow this many times (default 3). The
//                          summary gives the best of them.
//   --filter=<substring>   Only run flows whose name contains the substring.
//   --port=<port>          Serve the app on this port instead of 3003.
//   --skip-build           Measure the existing build, which must be current.
//   --large-meeting        Use a meeting several times larger than any has
//                          been, to see what slows down as one grows.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { desktopConfig, startFlow } from 'lighthouse';
import { chromium } from 'playwright';
import puppeteer from 'puppeteer-core';
import { startCaddy } from './caddy.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** Where Lighthouse CI looks for reports, under the directory that it is run from. */
const REPORTS_DIR = join(REPO_ROOT, '.lighthouseci');
/** Where the reports that cover a whole flow go, which are for people to read. */
const FLOW_REPORTS_DIR = join(REPORTS_DIR, 'flows');

const { values: flags } = parseArgs({
  options: {
    runs: { type: 'string', default: '3' },
    filter: { type: 'string', default: '' },
    port: { type: 'string', default: '3003' },
    'skip-build': { type: 'boolean', default: false },
    'large-meeting': { type: 'boolean', default: false },
  },
});
const runs = wholeNumber('--runs', flags.runs, 100);
const port = wholeNumber('--port', flags.port, 65535);
const origin = `http://localhost:${port}`;

/** The value given for `flag`, or exit with an error if it isn't a whole number from 1 to `max`. */
function wholeNumber(flag, value, max) {
  const number = Number(value);
  if (Number.isInteger(number) && number >= 1 && number <= max) return number;
  console.error(`${flag} must be a whole number from 1 to ${max}, not "${value}".`);
  process.exit(1);
}

/** What to undo before exiting, latest first. */
const cleanups = [];
function cleanUp() {
  while (cleanups.length > 0) cleanups.pop()();
}
process.on('exit', cleanUp);
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.on(signal, () => process.exit(code));
}

/** Run a command to its end, with its output shown, and resolve with its exit code. */
async function run(command, args) {
  const [code] = await once(spawn(command, args, { cwd: REPO_ROOT, stdio: 'inherit' }), 'exit');
  return code ?? 1;
}

/** Start the compiled server with mock users and nothing saved, and resolve with its port, which the system picks. */
async function startServer() {
  const dataDir = mkdtempSync(join(tmpdir(), 'tcq-lighthouse-'));
  cleanups.push(() => {
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      // Left in the temporary folder, it does no harm.
    }
  });
  const server = spawn(process.execPath, ['packages/server/dist/index.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, NODE_ENV: 'test', DATA_DIR: join(dataDir, 'meetings'), PORT: '0', K_REVISION: 'lighthouse' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  // Asked to stop, it would first save the meetings, which nobody needs.
  cleanups.push(() => server.kill('SIGKILL'));
  return new Promise((listening, failed) => {
    server.once('exit', (code) => failed(new Error(`The server stopped with code ${code}.`)));
    // Read to the end, as a server whose log nobody reads comes to a stop once the pipe is full.
    createInterface({ input: server.stdout }).on('line', (line) => {
      if (line.includes('"server_listening"')) listening(JSON.parse(line).port);
    });
  });
}

// --- What a flow is measured on ---------------------------------------------

/**
 * The devices that flows take place on, as Lighthouse defines them. `phone` is
 * a mid-range one on a slow mobile connection.
 *
 * Page loads are measured as fast as this machine goes, and Lighthouse works
 * out from that how long the device would take (`simulate`), which varies least
 * from run to run. It can't do so for `interact`, which slows the browser down
 * for real instead (`devtools`).
 */
const DEVICES = {
  phone: {
    config: undefined,
    viewport: { width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true },
  },
  desktop: { config: desktopConfig, viewport: { width: 1350, height: 940, deviceScaleFactor: 1 } },
};

const LIGHTHOUSE_FLAGS = {
  onlyCategories: ['performance'],
  // Nothing here reads it, and it makes up most of a report.
  disableFullPageScreenshot: true,
  logLevel: 'error',
};

/** How long to keep measuring after an interaction, for what it set off to finish, in ms. */
const SETTLE_MS = 750;

/** Run `flow` once, in a browser of its own making, and resolve with Lighthouse's report of it. */
async function runFlow(browser, flow, meeting, signInTo) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  try {
    const { config, viewport } = DEVICES[flow.device];
    // As Lighthouse sets it for each step, so that nothing is laid out again in between.
    await page.setViewport(viewport);
    const userFlow = await startFlow(page, { name: flow.name, config, flags: LIGHTHOUSE_FLAGS });

    const useSession = async (cookie) => {
      const [name, value] = cookie.split(/=(.*)/);
      await context.setCookie({ name, value, domain: 'localhost', path: '/', httpOnly: true });
    };

    await flow.run({
      page,
      meeting,
      /** Act as `username` from here on. */
      signIn: async (username) => useSession(await signInTo(origin, username)),
      /** Act as nobody, whom the server would otherwise sign in as its default mock user. */
      signOut: async () => {
        const res = await fetch(`${origin}/auth/logout`, { redirect: 'manual' });
        await useSession(res.headers.getSetCookie()[0].split(';')[0]);
      },
      /** Measure loading the page at `path`. The first in a flow starts with nothing cached. */
      navigate: (step, path) => userFlow.navigate(`${origin}${path}`, { name: step }),
      /** Measure loading the same page again, with what the browser has kept of it. */
      reload: (step) => userFlow.navigate(() => page.reload(), { name: step }),
      /** Measure what `action` does on the page, until it resolves and the page has settled. */
      interact: async (step, action) => {
        await userFlow.startTimespan({ name: step, throttlingMethod: 'devtools' });
        await action();
        await new Promise((done) => setTimeout(done, SETTLE_MS));
        await userFlow.endTimespan();
      },
    });

    const result = await userFlow.createFlowResult();
    // Lighthouse reports on a step that it couldn't measure, with nothing in the report.
    const unmeasured = result.steps.find(({ lhr }) => lhr.runtimeError);
    if (unmeasured) throw new Error(`${unmeasured.name}: ${unmeasured.lhr.runtimeError.message}`);
    return { result, html: await userFlow.generateReport() };
  } catch (err) {
    // What the page looked like is the quickest way to tell which step it stopped at, and why.
    const path = join(FLOW_REPORTS_DIR, `${flow.name}-failed.png`);
    await page.screenshot({ path }).catch(() => {});
    throw new Error(`The ${flow.name} flow failed. ${path} shows where.`, { cause: err });
  } finally {
    await context.close();
  }
}

// --- Reports ----------------------------------------------------------------

/**
 * Save the report of each step for Lighthouse CI, which takes files with names
 * of this form, and groups them by address to find the runs of the same thing.
 * The address of a meeting is different every time, and several steps share it,
 * so each step is given one of its own, in a domain that can't exist.
 */
function saveReports(flow, number, { result, html }) {
  writeFileSync(join(FLOW_REPORTS_DIR, `${flow.name}-${number}.html`), html);
  for (const [i, { name, lhr }] of result.steps.entries()) {
    const address = stepAddress(flow.name, name);
    writeFileSync(
      join(REPORTS_DIR, `lhr-${Date.now()}-${i}.json`),
      JSON.stringify({ ...lhr, requestedUrl: address, finalUrl: address }),
    );
  }
}

function stepAddress(flowName, step) {
  return `https://tcq.invalid/${flowName}/${step}`;
}

const kilobytes = (bytes) => (bytes === undefined ? '' : `${(bytes / 1000).toFixed(1)} kB`);
const milliseconds = (ms) => (ms === undefined ? '' : `${Math.round(ms)} ms`);

/** The columns of the summary: each a heading, what to read from a report, and how to write it. */
const COLUMNS = [
  ['Scripts', (lhr) => resources(lhr, 'script')?.transferSize, kilobytes],
  ['Styles', (lhr) => resources(lhr, 'stylesheet')?.transferSize, kilobytes],
  ['Total', (lhr) => resources(lhr, 'total')?.transferSize, kilobytes],
  ['Requests', (lhr) => resources(lhr, 'total')?.requestCount, String],
  ['FCP', (lhr) => lhr.audits['first-contentful-paint']?.numericValue, milliseconds],
  ['LCP', (lhr) => lhr.audits['largest-contentful-paint']?.numericValue, milliseconds],
  ['TBT', (lhr) => lhr.audits['total-blocking-time']?.numericValue, milliseconds],
  ['INP', (lhr) => lhr.audits['interaction-to-next-paint']?.numericValue, milliseconds],
  ['CLS', (lhr) => lhr.audits['cumulative-layout-shift']?.numericValue, (shift) => shift?.toFixed(3) ?? ''],
];

function resources(lhr, type) {
  return lhr.audits['resource-summary']?.details?.items.find((item) => item.resourceType === type);
}

/** A Markdown table of the best of each step's runs, which other work on this machine has slowed the least. */
function summarise(reports) {
  const rows = [];
  for (const [step, lhrs] of reports) {
    const cells = COLUMNS.map(([, read, write]) => {
      const values = lhrs.map(read).filter((value) => value !== undefined);
      return write(values.length > 0 ? Math.min(...values) : undefined);
    });
    rows.push([step, ...cells]);
  }
  const table = [['Step', ...COLUMNS.map(([heading]) => heading)], COLUMNS.map(() => '---:'), ...rows];
  table[1].unshift('---');
  return table.map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

// --- The run ----------------------------------------------------------------

if (!flags['skip-build'] && (await run('npm', ['run', 'build'])) !== 0) process.exit(1);

// Imported only now, as they use `@tcq/shared`, which has to be built.
const { buildMeeting } = await import('./meeting.mjs');
const { signIn } = await import('../lib/meetingClient.mjs');

const flows = [];
for (const file of readdirSync(new URL('flows/', import.meta.url)).sort()) {
  const { default: flow } = await import(new URL(`flows/${file}`, import.meta.url));
  if (flow.name.includes(flags.filter)) flows.push(flow);
}
if (flows.length === 0) {
  console.error(`No flow has "${flags.filter}" in its name.`);
  process.exit(1);
}

rmSync(REPORTS_DIR, { recursive: true, force: true });
mkdirSync(FLOW_REPORTS_DIR, { recursive: true });

const serverPort = await startServer();
try {
  cleanups.push(await startCaddy(port, serverPort));
} catch (err) {
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(`Port ${port} is already in use. Pick a free one with --port=<port>.`);
  process.exit(1);
}

// The flows change their meetings, so each run of each has its own. They are
// built together, as most of the time that it takes is spent waiting for the
// server's rate limit.
console.log(`Building ${flows.length * runs} meetings…`);
const size = flags['large-meeting'] ? 'large' : 'standard';
const meetings = await Promise.all(
  Array.from({ length: flows.length * runs }, async (_, i) => {
    const chair = await buildMeeting(origin, size, `chair-${i}`);
    return { chair, path: `/meeting/${chair.meetingId}` };
  }),
);

const browser = await puppeteer.launch({
  executablePath: chromium.executablePath(),
  args: [
    // GitHub's runners don't let this browser set its sandbox up. It only opens our own pages.
    '--no-sandbox',
    // Nothing but this machine can be reached, so that no measurement depends on other sites. The
    // app asks them only for avatars.
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  ],
});
cleanups.push(() => browser.process()?.kill());

// A browser can take a long time over its first page, which nothing should be measured by.
const warmUp = await browser.newPage();
await warmUp.goto(origin);
await warmUp.close();

/** The reports of each step, by its name in the summary. */
const reports = new Map();
for (let number = 1; number <= runs; number++) {
  for (const flow of flows) {
    console.log(`${flow.name}, run ${number} of ${runs}`);
    const report = await runFlow(browser, flow, meetings.pop(), signIn);
    saveReports(flow, number, report);
    for (const { name, lhr } of report.result.steps) {
      const step = `${flow.name}/${name}`;
      reports.set(step, [...(reports.get(step) ?? []), lhr]);
    }
  }
}

console.log(`\n${summarise(reports)}\n`);
process.exit(0);
