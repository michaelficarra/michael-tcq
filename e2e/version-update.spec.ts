import { test, expect, type Locator, type Page, type WebSocketRoute } from './fixtures.js';
import { AA, contrast } from './contrast.js';
import { addAgendaItem, createMeeting } from './helpers.js';

/**
 * What a redeploy does to an open meeting page. Installing a deploy restarts
 * the server, so the page's connection drops, and the server that answers when
 * it reconnects reports a new revision (`K_REVISION`). The page then says that
 * a new version is available, and reloads after a short grace period.
 *
 * The test server can't restart under the other tests' feet, so `interceptServer`
 * stands between the page and the server, and changes the revision in what the
 * server sends.
 */

/** The revision the test server reports (see `playwright.config.ts`). */
const REVISION = 'tcq-test-baseline';
/** The revision reported after a redeploy, of the same length so that it can be swapped in place. */
const NEXT_REVISION = 'tcq-test-redeploy';

/** The connection between the page and the server, which a test can interrupt. */
async function interceptServer(page: Page) {
  let revision = REVISION;
  const connections: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    connections.push(ws);
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const text = Buffer.from(message).toString('latin1');
      const changed = text.replace(REVISION, revision);
      ws.send(changed === text ? message : Buffer.from(changed, 'latin1'));
    });
  });

  /** Drop the page's connection, and wait until it has made another. */
  async function restart() {
    const dropped = connections.splice(0);
    await Promise.all(dropped.map((ws) => ws.close()));
    await expect.poll(() => connections.length).toBeGreaterThan(0);
  }

  return {
    restart,
    redeploy: () => {
      revision = NEXT_REVISION;
      return restart();
    },
  };
}

const banner = (page: Page): Locator => page.getByRole('alert').filter({ hasText: 'A new version of TCQ' });

test.describe('New version', () => {
  test('a redeploy is announced, and the page reloads by itself', async ({ page }) => {
    const server = await interceptServer(page);
    await createMeeting(page);

    const reloaded = page.waitForEvent('load');
    await server.redeploy();
    await expect(banner(page)).toContainText(/Reloading in \d+ seconds?/);
    await reloaded;

    // The reloaded page is up to date.
    await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('"Reload now" reloads the page at once', async ({ page }) => {
    const server = await interceptServer(page);
    await createMeeting(page);
    await server.redeploy();

    // It runs along the top of the page, from edge to edge.
    await expect(banner(page)).toBeVisible();
    const box = (await banner(page).boundingBox())!;
    expect(box).toMatchObject({ x: 0, y: 0, width: page.viewportSize()!.width });

    // The usual teal focus ring would barely show on the banner's amber.
    const reloadNow = banner(page).getByRole('button', { name: 'Reload now' });
    expect(await contrast(reloadNow, 'focus ring')).toBeGreaterThanOrEqual(AA.nonText);

    const reloaded = page.waitForEvent('load');
    await reloadNow.click();
    await reloaded;
  });

  test('a page from before a redeploy reloads when part of it has gone', async ({ page }) => {
    // The home page doesn't load the meeting page until it's needed, by when
    // a redeploy has replaced it.
    let removed = 0;
    await page.route(
      /\/MeetingPage\b/,
      (route) => {
        removed++;
        return route.fulfill({ status: 404 });
      },
      { times: 1 },
    );
    await createMeeting(page);
    expect(removed).toBe(1);
  });

  test('reconnecting to the same server announces nothing', async ({ page }) => {
    const server = await interceptServer(page);
    await createMeeting(page);
    await server.restart();

    // The server reports its revision before it accepts anything, so once the
    // new item is on the agenda, the page has compared the two.
    await addAgendaItem(page, 'After the restart');
    await expect(banner(page)).toHaveCount(0);
  });
});
