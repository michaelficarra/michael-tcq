/**
 * What every spec imports in place of `@playwright/test`: the same, but for
 * browsers that can reach nothing outside this machine, and that have opened a
 * page before the first test.
 */

import { test as base, type BrowserContext } from '@playwright/test';

export * from '@playwright/test';

/**
 * Refuse whatever a page asks of other sites, so that no test depends on them.
 * The app itself asks only for avatars, and shows a stand-in for any that fail
 * to load. A test that needs an answer can add a route of its own, which takes
 * precedence. `test` does this for its own context; call it for any other.
 */
export async function blockOtherSites(context: BrowserContext): Promise<void> {
  // The app is served over plain HTTP.
  await context.route(/^https:/, (route) => route.abort());
}

/**
 * How long a browser may take to open its first page. WebKit has taken 28
 * seconds on a fresh GitHub runner, where nothing had used it yet.
 */
const FIRST_PAGE_TIMEOUT_MS = 120_000;

export const test = base.extend<object, object>({
  // Playwright gives a browser as long as it needs to launch, but the time that
  // it takes to open a page comes out of the test's own. Opening one here, in a
  // fixture with a timeout to itself, keeps the first test from paying for
  // whatever the browser does only once.
  browser: [
    async ({ browser }, use) => {
      const page = await browser.newPage();
      await page.close();
      await use(browser);
    },
    { scope: 'worker', timeout: FIRST_PAGE_TIMEOUT_MS },
  ],
  context: async ({ context }, use) => {
    await blockOtherSites(context);
    await use(context);
  },
});
