// Playwright harness for per-screenshot scripts.
//
// `runScreenshot(name, options, scenario)` launches a headless Chromium
// browser at a fixed viewport, calls the supplied scenario with the
// page and ambient context, and writes the resulting PNG to
// `docs/screenshots/<name>.png`, or to another directory given as
// `outDir`, as the Help tab's pictures are. Scenarios that need to manage their
// own screenshot timing (e.g. modal captures using a computed clip
// rect) can opt out of the automatic shot via `scenarioTakesShot: true`
// and call `takeShot(page, { path: outPath, clip })` themselves.
//
// URLs come from `TCQ_SERVER_URL` / `TCQ_CLIENT_URL` env vars; missing
// values default to a standard local dev server. The master script
// sets them when running per-screenshot scripts as child processes
// against its isolated server, on ports 3002 / 5175 unless overridden.

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OUTPUT_DIR = resolve(REPO_ROOT, 'docs/screenshots');

/**
 * Where `help-pictures.mjs` writes the pictures in the Help tab's guide,
 * which the client bundles, rather than the README's screenshots.
 */
export const HELP_PICTURES_DIR = resolve(REPO_ROOT, 'packages/client/src/assets/help');

export function getUrls() {
  return {
    serverUrl: process.env.TCQ_SERVER_URL ?? 'http://localhost:3000',
    clientUrl: process.env.TCQ_CLIENT_URL ?? 'http://localhost:5173',
  };
}

/**
 * Drive the dev user-switcher UI in the nav bar to set the current
 * mock-auth identity. Modelled after `e2e/helpers.ts`'s `switchUser` —
 * the form submission triggers a full page reload that re-authenticates
 * the page with the new session.
 *
 * The page must already be on a TCQ page that renders the nav (i.e.
 * has loaded `/` or a meeting URL first).
 */
export async function switchUser(page, username) {
  // The page's top bar. On a phone, a meeting's bottom tab bar is a second
  // navigation landmark, holding buttons of its own.
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const userMenu = nav.getByRole('combobox');
  // If the form isn't visible (mobile layout, or it auto-collapsed),
  // click the user button to expose it.
  if (!(await userMenu.isVisible())) {
    await nav.getByRole('button').filter({ hasText: /\w/ }).last().click();
  }
  await userMenu.fill(username);
  await userMenu.press('Enter');
  // The form submission triggers a full page reload; wait for the
  // combobox to disappear before continuing.
  await userMenu.waitFor({ state: 'hidden' });
}

/**
 * Run one screenshot scenario.
 *
 * Options:
 *  - viewport:           default { width: 800, height: 800 }
 *  - theme:              the name of a theme, such as 'dark', as the client
 *                        stores it in localStorage, which is set before the
 *                        first navigation (no animation race)
 *  - locale, timezoneId: forwarded to the browser context, for shots that
 *                        show times in the viewer's locale and time zone
 *  - isMobile, hasTouch: forwarded to the browser context, for phone shots;
 *                        with touch the primary pointer is coarse, so the
 *                        page lays itself out as it does on a phone
 *  - deviceScaleFactor:  forwarded to the browser context; 2 draws every
 *                        CSS pixel as 2×2, for pictures shown on high-density
 *                        screens at half their size in pixels
 *  - fixedTime:          freeze the browser's clock at this time (ms since
 *                        the epoch) before the first navigation. A seeded
 *                        meeting is only a second or so old, so live timers
 *                        read `0:01`; a time past the seeded start makes
 *                        them read as if the meeting had been running that
 *                        long. Only the browser's clock moves: times the
 *                        server recorded, such as the log's durations,
 *                        don't change
 *  - scenarioTakesShot:  true if the scenario calls takeShot itself
 *  - clip:               forwarded to takeShot (not used when
 *                        scenarioTakesShot is true)
 *  - outDir:             the directory to write `<name>.png` to; defaults to
 *                        `docs/screenshots`
 *
 * The scenario receives `{ page, context, browser, serverUrl, clientUrl,
 * outPath, switchUser, dryRun }`.
 *
 * When the `TCQ_SCREENSHOTS_DRY_RUN` env var is `1`, the runner skips
 * the final `takeShot` call so no PNG is written. Scenarios that take
 * their own screenshots must check the passed `dryRun` flag. Use dry-run
 * to validate seeding and rendering paths from a test suite without
 * committing changed images.
 */
export async function runScreenshot(name, options, scenario) {
  const dryRun = process.env.TCQ_SCREENSHOTS_DRY_RUN === '1';
  const outDir = options.outDir ?? OUTPUT_DIR;
  if (!dryRun) mkdirSync(outDir, { recursive: true });
  const { serverUrl, clientUrl } = getUrls();
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 800, height: 800 },
    // Emulate prefers-reduced-motion so entry/exit animations (e.g. the modal
    // <dialog> fade/scale) settle instantly — otherwise a shot can land
    // mid-animation, capturing a half-faded dialog with no backdrop.
    reducedMotion: 'reduce',
    locale: options.locale,
    timezoneId: options.timezoneId,
    isMobile: options.isMobile,
    hasTouch: options.hasTouch,
    deviceScaleFactor: options.deviceScaleFactor,
  });
  try {
    if (options.fixedTime !== undefined) {
      // Freezes `Date` but leaves the page's timers running. Frozen before
      // any page script runs, so every time the page reads, including
      // Socket.IO's ping deadlines, comes from the same clock.
      await context.clock.setFixedTime(options.fixedTime);
    }
    if (options.theme) {
      await context.addInitScript((theme) => {
        // Setting the localStorage key before any page script runs
        // guarantees the dark class is applied on the first paint —
        // no flash of light-mode chrome to race the screenshot.
        try {
          localStorage.setItem('tcq-theme-preference', theme);
        } catch {
          // localStorage can throw in some sandboxed contexts; falling
          // back to light mode is acceptable for a screenshot.
        }
      }, options.theme);
    }
    const page = await context.newPage();
    const outPath = resolve(outDir, `${name}.png`);
    await scenario({
      page,
      context,
      browser,
      serverUrl,
      clientUrl,
      // In dry-run mode the scenario still receives outPath (so it can
      // log it / use it in log lines) but is expected to honour the
      // dryRun flag and skip its own takeShot call.
      outPath,
      dryRun,
      switchUser: (...args) => switchUser(page, ...args),
    });
    if (!options.scenarioTakesShot && !dryRun) {
      await takeShot(page, { path: outPath, clip: options.clip });
    }
    console.log(`${dryRun ? '✓ (dry-run)' : '✓'} ${name}${dryRun ? '' : ` → ${outPath}`}`);
  } finally {
    await browser.close();
  }
}

/**
 * Take a picture of `page` once it has finished drawing. `options` are those
 * of `page.screenshot`.
 *
 * Avatars come from their providers, so they can arrive well after the text
 * beside them: wait for every image in view, and fail if one never comes,
 * rather than picture a blank. An image out of view may be lazy, and so never
 * load. Transitions, such as a dialog's backdrop fading in, are taken to their
 * end.
 */
export async function takeShot(page, options) {
  await page.waitForFunction(async () => {
    const inView = [...document.images].filter((img) => {
      const { top, right, bottom, left } = img.getBoundingClientRect();
      return img.checkVisibility() && bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
    });
    // `decode` resolves once an image can be drawn. It rejects for one that
    // failed to load, which the silhouette is about to replace: look again.
    const decoded = await Promise.allSettled(inView.map((img) => img.decode()));
    return decoded.every(({ status }) => status === 'fulfilled');
  });
  await page.screenshot({ animations: 'disabled', ...options });
}

/**
 * Wait until `poll`, the running poll's card or dialog, takes votes. It holds
 * them for its first moments on the page, with its options greyed out.
 */
export async function waitUntilVotable(poll) {
  await poll.locator('button[aria-pressed][aria-disabled="false"]').first().waitFor();
}

/**
 * Compute a clip rectangle for `locator` suitable for passing to
 * `page.screenshot`. Adds an optional padding (default 0) around the
 * element's bounding box so the captured PNG has a little breathing
 * room around modals. Returns null if the element isn't visible.
 */
export async function clipFor(locator, padding = 0) {
  const box = await locator.boundingBox();
  if (!box) return null;
  return {
    x: Math.max(0, Math.floor(box.x - padding)),
    y: Math.max(0, Math.floor(box.y - padding)),
    width: Math.ceil(box.width + padding * 2),
    height: Math.ceil(box.height + padding * 2),
  };
}
