/**
 * What every spec imports in place of `@playwright/test`: the same, but for
 * browsers that can reach nothing outside this machine.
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

export const test = base.extend({
  context: async ({ context }, use) => {
    await blockOtherSites(context);
    await use(context);
  },
});
