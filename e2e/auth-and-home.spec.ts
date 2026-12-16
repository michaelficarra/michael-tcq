import { test, expect, blockOtherSites, type Page } from './fixtures.js';
import {
  waitForHomePage,
  createMeeting,
  switchUser,
  goToAgendaTab,
  addAgendaItem,
  addSession,
  startMeeting,
  advanceAgenda,
  resumeMeeting,
  openMeeting,
  openManageChairs,
  openNewMeeting,
  openSecondContext,
  expectNavTabsLevelWith,
  freshUsername,
  expectTabUnderlined,
} from './helpers.js';

test.describe('Authentication / Login', () => {
  test('mock auth auto-logs in as default user', async ({ page }) => {
    await waitForHomePage(page);
    // The user's name, in the nav, is the button for their menu. (The home
    // page's Admin tab has the same name, but isn't a button.)
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Admin', exact: true }),
    ).toBeVisible();
  });

  test('unauthenticated users see the login page', async ({ page }) => {
    // Sign out first to clear mock auth
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();
    // In mock-auth (dev) mode the single login button is the distinct teal
    // "Enter dev mode" button rather than a real provider button.
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();
  });

  test('after logout, visiting / shows the login page', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Explicitly navigate to / again
    await page.goto('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();
  });

  test('visiting /auth/github re-authenticates after logout', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Re-authenticate via the mock auth flow
    await page.goto('/auth/github');
    await waitForHomePage(page);
    await expect(
      page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Admin', exact: true }),
    ).toBeVisible();
  });

  test('logging in from a meeting deep-link returns to that meeting', async ({ page }) => {
    // Create a meeting while logged in so we have a real id, then sign out
    // and deep-link back to it — the LoginPage should preserve the URL so
    // clicking the dev-mode login button returns us to the same meeting page
    // instead of the home page.
    const id = await createMeeting(page);
    await page.goto('/auth/logout');
    await page.waitForURL('/');

    await page.goto(`/meeting/${encodeURIComponent(id)}`);
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();

    await page.getByRole('link', { name: 'Enter dev mode' }).click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    // The meeting itself, on the Queue tab, which is the default.
    await expect(page.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'No agenda yet' })).toBeVisible();
  });

  test("a signed-out visitor at a meeting's link sees which meeting it is, and that it is live", async ({
    page,
    browser,
  }) => {
    // This page stays in the meeting, which keeps it live.
    const id = await createMeeting(page, { title: 'TC39 112th plenary' });
    await expect(page.getByTitle('Connected — 1 active participant connection')).toBeVisible();

    const context = await browser.newContext();
    try {
      await blockOtherSites(context);
      const visitor = await context.newPage();
      await visitor.goto('/auth/logout');
      await visitor.waitForURL('/');
      await visitor.goto(`/meeting/${encodeURIComponent(id)}`);
      await expect(visitor.getByRole('heading', { level: 1, name: 'TC39 112th plenary' })).toBeVisible();
      await expect(visitor.getByTitle('1 active participant connection')).toContainText('Live(1)');
      await expect(visitor.getByText('Welcome to TCQ')).toHaveCount(0);

      await visitor.getByRole('link', { name: 'Enter dev mode' }).click();
      await expect(visitor.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a signed-out visitor at a link to no meeting is told before signing in', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await page.goto('/meeting/no-such-meeting');
    const heading = page.getByRole('heading', { level: 1, name: 'There’s no meeting called “no-such-meeting”' });
    await expect(heading).toBeVisible();

    // Signing in leads to the same news, now with a way to correct the ID.
    await page.getByRole('link', { name: 'Enter dev mode' }).click();
    await expect(page.getByRole('textbox', { name: 'Meeting link or ID' })).toHaveValue('no-such-meeting');
    await expect(heading).toBeVisible();
  });

  for (const viewport of [
    { width: 1280, height: 640 },
    { width: 390, height: 700 },
  ]) {
    test(`the sign-in buttons are there from the start, and stay put as the meeting’s name arrives, in a ${viewport.width}px window`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto('/auth/logout');
      await page.waitForURL('/');
      // As many as TCQ supports, to leave the least room for the text above them.
      const providers = ['GitHub', 'ORCID', 'Discord', 'Google', 'Microsoft'];
      await page.route('**/api/auth/providers', (route) =>
        route.fulfill({ json: { providers: providers.map((label) => ({ id: label.toLowerCase(), label })) } }),
      );
      const button = page.getByRole('link', { name: 'Sign in with GitHub' });

      for (const [heading, answer] of [
        ['TC39 plenary', { json: { title: 'TC39 plenary', liveConnections: 12 } }],
        ['The 112th meeting of TC39, held remotely', { json: { title: 'The 112th meeting of TC39, held remotely' } }],
        ['There’s no meeting called', { status: 404 }],
        ['Welcome to TCQ', { status: 503 }],
      ] as const) {
        let answerNow!: () => void;
        const mayAnswer = new Promise<void>((resolve) => (answerNow = resolve));
        await page.route(
          '**/api/meetings/*/preview',
          async (route) => {
            await mayAnswer;
            await route.fulfill(answer);
          },
          { times: 1 },
        );
        await page.goto('/meeting/brave-otters-swim-quickly');
        await expect(page.getByText('Loading the meeting’s name…')).toBeVisible();
        await expect(button).toBeVisible();
        const before = await button.boundingBox();

        answerNow();
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
        expect(await button.boundingBox()).toEqual(before);
      }
    });
  }

  test('the sign-in page fits the narrowest phones without scrolling sideways', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await page.goto(`/meeting/${'a'.repeat(200)}`);
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeVisible();
    expect(await page.getByRole('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

/**
 * Regression coverage for #57 — "dual y scroll".
 *
 * The app is a fixed-height shell: <html>, <body> and #root are all pinned,
 * and each page owns exactly one internal <main> scroller. When a page sized
 * itself with `min-h-screen` (100vh) it exceeded #root's 100dvh on any browser
 * with retracting chrome, spilled out, and produced a second document-level
 * scrollbar alongside the inner one.
 *
 * jsdom performs no layout, so these invariants can only be checked in a real
 * browser — the unit suite in packages/client/src/App.test.tsx guards the
 * classes, and these guard the actual behaviour.
 *
 * Caveat worth knowing before trusting these: the 100vh/100dvh divergence
 * itself is NOT reproducible here. It needs retracting browser chrome, which
 * no Playwright engine emulates — headless, the two units always resolve
 * equal. So what these cover is the *consequences* that are reproducible: the
 * shell pins overflow so the document can never scroll, and each page keeps a
 * working internal scroller. The "root uses h-dvh, not min-h-screen" half of
 * the fix is guarded by the unit test instead.
 */
test.describe('Full-height page scrolling', () => {
  // True when the document itself has somewhere to scroll — i.e. a
  // document-level scrollbar, which this app must never produce.
  const documentScrolls = (page: Page) =>
    page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollHeight > root.clientHeight || document.body.scrollHeight > document.body.clientHeight;
    });

  test('nothing that spills out of a page can make the document scroll', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();

    // Put something far outside the page, and have scripts scroll to it, which
    // CSS that only hides a scrollbar still allows.
    const scrolled = await page.evaluate(() => {
      const root = document.getElementById('root')!;
      const spill = document.createElement('div');
      spill.style.cssText = 'position: absolute; top: 5000px; left: 5000px; width: 10px; height: 10px';
      root.append(spill);
      spill.scrollIntoView();
      window.scrollTo(5000, 5000);
      return [root, document.body, document.documentElement].flatMap((el) => [el.scrollLeft, el.scrollTop]);
    });
    expect(scrolled).toEqual([0, 0, 0, 0, 0, 0]);
    expect(await documentScrolls(page)).toBe(false);
  });

  test('the login card stays reachable when it overflows a short viewport', async ({ page }) => {
    await page.goto('/auth/logout');
    await page.waitForURL('/');
    // Short enough that the card genuinely exceeds the available height, so
    // the internal scroller has to engage.
    await page.setViewportSize({ width: 600, height: 200 });
    await expect(page.getByText('Welcome to TCQ')).toBeVisible();

    const main = page.getByRole('main');
    // The <main> — not the document — absorbs the overflow.
    const overflows = await main.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(overflows).toBe(true);
    expect(await documentScrolls(page)).toBe(false);

    // And all of it can be scrolled to: the top as well as the bottom, which
    // centring it in the scroller would leave above where scrolling can reach.
    await main.evaluate((el) => (el.scrollTop = 0));
    await expect(page.getByRole('heading', { name: 'Welcome to TCQ' })).toBeInViewport({ ratio: 1 });
    await main.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(page.getByRole('link', { name: 'Enter dev mode' })).toBeInViewport({ ratio: 1 });
  });

  test('the home page does not produce a document-level scrollbar', async ({ page }) => {
    // Same shell invariant on an authenticated route.
    await waitForHomePage(page);
    await page.setViewportSize({ width: 600, height: 400 });
    await expect(joinField(page)).toBeVisible();

    expect(await documentScrolls(page)).toBe(false);
  });
});

/** The home page's field for joining a meeting by link or ID. */
function joinField(page: Page) {
  return page.getByRole('textbox', { name: 'Meeting link or ID' });
}

/** The home page's button that opens the Create meeting popover, whose own button has the same name. */
function newMeetingButton(page: Page) {
  return page.locator('button[aria-haspopup="dialog"]', { hasText: 'Create meeting' });
}

test.describe('Home Page', () => {
  test('joins or creates a meeting from one row', async ({ page }) => {
    await waitForHomePage(page);
    const join = page.getByRole('button', { name: 'Join' });
    await expect(join).toBeVisible();
    await expect(newMeetingButton(page)).toBeVisible();
    // The title is asked for only once Create meeting is pressed.
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // The field, Join, and Create meeting share one row.
    const [field, joinBox, newBox] = await Promise.all(
      [joinField(page), join, newMeetingButton(page)].map((locator) => locator.boundingBox()),
    );
    for (const box of [joinBox, newBox]) {
      expect(box!.y).toBeCloseTo(field!.y, 1);
      expect(box!.height).toBeCloseTo(field!.height, 1);
    }
    expect(newBox!.x).toBeGreaterThan(joinBox!.x);
  });

  test('on a phone, Create meeting moves below the field without widening the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForHomePage(page);
    const join = page.getByRole('button', { name: 'Join' });
    const [field, joinBox, newBox] = await Promise.all(
      [joinField(page), join, newMeetingButton(page)].map((locator) => locator.boundingBox()),
    );
    expect(newBox!.y).toBeGreaterThanOrEqual(field!.y + field!.height);
    // All 3 are as tall as fields are on phones.
    expect(joinBox!.height).toBeCloseTo(field!.height, 1);
    expect(newBox!.height).toBeCloseTo(field!.height, 1);
    // It spans the row, beneath the field and Join.
    expect(newBox!.x).toBeCloseTo(field!.x, 0);
    const main = page.getByRole('main');
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  // Hiding the user's name is enough for the first, but not for an admin, who
  // has an extra tab, in the narrowest window.
  for (const { width, user } of [
    { width: 360, user: 'a-participant-with-a-long-github-login' },
    { width: 320, user: 'admin' },
  ]) {
    test(`in a ${width}px window, the top bar fits, and its menu opens, for ${user}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await waitForHomePage(page);
      await switchUser(page, user);
      const nav = page.getByRole('navigation', { name: 'Main navigation' });

      // Checked before the menu, as a bar that can scroll sideways closes the
      // menu only a moment after it opens, once its button has scrolled.
      await expect.poll(() => nav.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

      await nav.getByRole('button', { name: 'Open menu' }).click();
      await page.getByRole('menuitem', { name: 'Preferences' }).click();
      await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();

      // Whatever is hidden, screen readers still get.
      await expect(nav.getByRole('button', { name: user })).toHaveCount(1);
      await expect(nav.getByText('TCQ', { exact: true })).toHaveCount(1);
    });
  }

  test('Join opens the meeting a pasted link points to', async ({ page, baseURL }) => {
    const id = await createMeeting(page);
    await waitForHomePage(page);
    await page
      .getByRole('textbox', { name: 'Meeting link or ID' })
      .fill(`${baseURL}/meeting/${encodeURIComponent(id)}#agenda`);
    await page.getByRole('button', { name: 'Join' }).click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    await expect(page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();
  });

  test.describe('Create meeting popover', () => {
    test('opens with its title field focused', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await expect(newMeetingButton(page)).toHaveAttribute('aria-expanded', 'true');
      await expect(popover.getByLabel('Title')).toBeFocused();
      await expect(popover.getByText('You’ll be its first chair, and can rename it later.')).toBeVisible();
    });

    test('sits below its button, lined up with its right edge', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      const [button, box] = await Promise.all([newMeetingButton(page).boundingBox(), popover.boundingBox()]);
      expect(box!.y).toBeGreaterThan(button!.y + button!.height);
      expect(box!.x + box!.width).toBeCloseTo(button!.x + button!.width, 0);
    });

    test('Enter in the title field creates the meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await popover.getByLabel('Title').fill('E2E plenary');
      await popover.getByLabel('Title').press('Enter');
      await page.waitForURL(/\/meeting\/[^#]+#agenda$/);
      await expect(page.getByRole('navigation').getByText('E2E plenary')).toBeVisible();
    });

    test('Esc closes it and returns focus to Create meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await page.keyboard.press('Escape');
      await expect(popover).toHaveCount(0);
      await expect(newMeetingButton(page)).toBeFocused();
      await expect(newMeetingButton(page)).toHaveAttribute('aria-expanded', 'false');
    });

    test('Cancel closes it and returns focus to Create meeting', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await popover.getByRole('button', { name: 'Cancel' }).click();
      await expect(popover).toHaveCount(0);
      await expect(newMeetingButton(page)).toBeFocused();
    });

    test('clicking outside it closes it', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await page.getByRole('main').click({ position: { x: 5, y: 5 } });
      await expect(popover).toHaveCount(0);
    });

    test('pressing Create meeting again closes it rather than reopening it', async ({ page }) => {
      await waitForHomePage(page);
      const popover = await openNewMeeting(page);
      await newMeetingButton(page).click();
      await expect(popover).toHaveCount(0);
    });

    test('opens with an empty title each time', async ({ page }) => {
      await waitForHomePage(page);
      let popover = await openNewMeeting(page);
      await popover.getByLabel('Title').fill('Abandoned');
      await popover.getByRole('button', { name: 'Cancel' }).click();
      popover = await openNewMeeting(page);
      await expect(popover.getByLabel('Title')).toHaveValue('');
    });
  });

  test('the active-tab underline slides to align with the selected tab', async ({ page }) => {
    await waitForHomePage(page);
    const tabs = page.getByRole('tablist', { name: 'Home views' });
    await expectTabUnderlined(tabs, 'Home');
    await page.getByRole('tab', { name: 'Help' }).click();
    await expectTabUnderlined(tabs, 'Help');
  });

  test('the user guide is laid out as on a meeting’s Help tab', async ({ page }) => {
    const id = await createMeeting(page);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      /** Where the guide's title is across the window, with the guide open at `url`. */
      const titleAt = async (url: string) => {
        await page.goto(url);
        const { x, width } = (await page.getByRole('heading', { name: 'How to use TCQ' }).boundingBox())!;
        return { x, width };
      };
      expect(await titleAt('/#help')).toEqual(await titleAt(`/meeting/${id}#help`));
    }
  });

  test('the tab labels sit level with the logo and the user name', async ({ page }) => {
    await waitForHomePage(page);

    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expectNavTabsLevelWith(page, [
      nav.getByText('TCQ', { exact: true }),
      nav.getByRole('button', { name: 'Admin', exact: true }),
    ]);
  });

  // Tabs are rendered as <a href="#…"> so that the browser's "open in new
  // tab" gestures work on them; the React onClick handler only intercepts a
  // plain left-click. This uses Ctrl/Cmd-click, which every engine Playwright
  // drives opens in a new tab. Middle-click needs nothing more from the app
  // than the link itself, and headless WebKit follows it in the same tab.
  test('Ctrl/Cmd-clicking a tab opens that view in a new browser tab without changing the current one', async ({
    page,
    context,
  }) => {
    await waitForHomePage(page);

    const newPagePromise = context.waitForEvent('page');
    await page.getByRole('tab', { name: 'Help' }).click({ modifiers: ['ControlOrMeta'] });
    const newPage = await newPagePromise;
    await newPage.waitForLoadState();

    // The new tab lands on the Help view (via hash → tab init in HomePage).
    await expect(newPage).toHaveURL(/#help$/);
    await expect(newPage.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');

    // The original tab is unaffected — still on Home.
    await expect(page.getByRole('tab', { name: 'Home' })).toHaveAttribute('aria-selected', 'true');

    await newPage.close();
  });
});

/**
 * The server learns that a page has left a meeting a moment later, so the home
 * page that replaced it may still count its own connection. The home page asks
 * again every 10 seconds, so expectations about who is connected wait longer.
 */
const UNTIL_REFRESHED = { timeout: 15_000 };

/** One of the home page's lists of meetings. */
function meetingList(page: Page, name: 'In progress' | 'Coming up' | 'Concluded') {
  return page.getByRole('region', { name });
}

test.describe('Lists of meetings', () => {
  test('are hidden for a user with no associated meetings', async ({ page }) => {
    await waitForHomePage(page);
    // The lists are empty from the moment the user changes, so wait for the
    // server to say what is in them.
    const answered = page.waitForResponse(async (response) => {
      if (!response.url().endsWith('/api/my-meetings')) return false;
      return (await response.json()).length === 0;
    });
    await switchUser(page, freshUsername());
    await answered;
    for (const list of ['In progress', 'Coming up', 'Concluded'] as const) {
      await expect(meetingList(page, list)).toHaveCount(0);
    }
  });

  test('have a meeting the user just left, linked to it', async ({ page }) => {
    // Default mock auth user ('admin') is the chair of the new meeting, so
    // their UserKey lands in `meeting.users` and the lists surface it. Left
    // untitled, the meeting's link is named by its unique ID.
    const id = await createMeeting(page, { title: '' });
    await waitForHomePage(page);
    const link = meetingList(page, 'Coming up').getByRole('link', { name: id });
    await expect(link).toBeVisible(UNTIL_REFRESHED);
    await link.click();
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
    expect(page.url()).toContain(`/meeting/${encodeURIComponent(id)}`);
  });

  test("open a meeting that nobody is in from its row's Rejoin button", async ({ page }) => {
    // A user of this test's own, so meetings that parallel tests create don't
    // join the lists and shift the row as it's clicked.
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    const id = await createMeeting(page, { title: '' });
    await waitForHomePage(page);
    const rejoin = meetingList(page, 'Coming up')
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: id }) })
      .getByText('Rejoin');
    // The button is drawn under the title link's overlay, which takes the
    // click; forcing skips Playwright's refusal to click a covered element.
    await rejoin.click({ force: true });
    await page.waitForURL(`**/meeting/${encodeURIComponent(id)}`);
  });

  test('show when a meeting nobody has open was last active', async ({ page }) => {
    await waitForHomePage(page);
    // Created over REST, so nobody ever joins it.
    const res = await page.request.post('/api/meetings', { data: { chairs: [{ handle: 'admin' }] } });
    expect(res.ok()).toBe(true);
    const { id } = await res.json();

    await waitForHomePage(page);
    const row = meetingList(page, 'Coming up')
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: id }) });
    await expect(row.locator('time')).toBeVisible();
    await expect(row).not.toContainText('Live');
  });

  test('say that a meeting is live, with its connection count, while anyone has it open', async ({ page, browser }) => {
    const id = await createMeeting(page, { title: '' });
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      // Leaving the meeting leaves the second context as its only connection.
      await waitForHomePage(page);
      const row = meetingList(page, 'Coming up')
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      await expect(row).toContainText('Live · 1 connected', UNTIL_REFRESHED);
      await expect(row.getByText('Chair', { exact: true })).toBeVisible();
      await expect(row).toContainText('Rejoin');
      await expect(row).not.toContainText('Now:');
      await expect(row.locator('time')).toHaveCount(0);
    } finally {
      await second.context.close();
    }
  });

  test("show a live meeting's agenda item under discussion", async ({ page, browser }) => {
    const id = await createMeeting(page, { title: '' });
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers for **Stage 4**');
    await startMeeting(page);
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      await waitForHomePage(page);
      const row = meetingList(page, 'In progress')
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      await expect(row).toContainText('Now: Iterator helpers for Stage 4');
    } finally {
      await second.context.close();
    }
  });

  test("give a live meeting's title the whole row on a phone, with its status beside Rejoin", async ({
    page,
    browser,
  }) => {
    const id = await createMeeting(page, { title: '' });
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers');
    await startMeeting(page);
    const second = await openSecondContext(browser, id);
    try {
      await expect(second.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      await page.setViewportSize({ width: 390, height: 844 });
      await waitForHomePage(page);
      const row = meetingList(page, 'In progress')
        .getByRole('listitem')
        .filter({ has: page.getByRole('link', { name: id }) });
      const title = row.getByRole('link', { name: id });
      const status = row.getByText('Live · 1 connected');
      const now = row.getByText('Now: Iterator helpers');
      const rejoin = row.getByText('Rejoin');
      await expect(status).toBeVisible(UNTIL_REFRESHED);

      // Retried, as the page takes a moment to lay itself out anew.
      await expect(async () => {
        const [statusBox, nowBox, rejoinBox] = await Promise.all(
          [status, now, rejoin].map((locator) => locator.boundingBox()),
        );
        const middle = (box: typeof statusBox) => box!.y + box!.height / 2;
        expect(statusBox!.y).toBeGreaterThanOrEqual(nowBox!.y + nowBox!.height);
        expect(Math.abs(middle(statusBox) - middle(rejoinBox))).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 5_000 });

      // A wider window moves the status up beside the title.
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(async () => {
        const [statusBox, titleBox, nowBox] = await Promise.all(
          [status, title, now].map((locator) => locator.boundingBox()),
        );
        expect(statusBox!.y + statusBox!.height).toBeLessThanOrEqual(nowBox!.y);
        expect(statusBox!.y).toBeLessThan(titleBox!.y + titleBox!.height);
        expect(statusBox!.y + statusBox!.height).toBeGreaterThan(titleBox!.y);
      }).toPass({ timeout: 5_000 });
    } finally {
      await second.context.close();
    }
  });

  test('tag a meeting Presenter for whoever presents in it, and leave it untagged for someone who only joined', async ({
    page,
    browser,
  }) => {
    // Long enough that, on a phone, its tag may not fit beside it. The
    // browser projects share a server, so each finds its own row by link.
    const id = await createMeeting(page, { title: 'ECMA-262 editors’ call' });
    const linkTo = (p: Page) => p.locator(`a[href="/meeting/${id}"]`);
    await goToAgendaTab(page);
    await addAgendaItem(page, 'Iterator helpers', 'homepresenter');
    const attendee = await openSecondContext(browser, id, { asUser: 'homeattendee' });
    try {
      await expect(attendee.page.getByRole('tabpanel', { name: 'Queue' })).toBeVisible();

      // The chair still has the meeting open, so it's live.
      await waitForHomePage(attendee.page);
      const row = meetingList(attendee.page, 'Coming up')
        .getByRole('listitem')
        .filter({ has: linkTo(attendee.page) });
      await expect(row).toContainText('Live · 1 connected', UNTIL_REFRESHED);
      await expect(row.getByText(/^(Chair|Presenter)$/)).toHaveCount(0);
    } finally {
      await attendee.context.close();
    }

    await waitForHomePage(page);
    await switchUser(page, 'homepresenter');
    const row = meetingList(page, 'Coming up')
      .getByRole('listitem')
      .filter({ has: linkTo(page) });
    const tag = row.getByText('Presenter', { exact: true });
    await expect(tag).toBeVisible(UNTIL_REFRESHED);
    await expect(row.getByText('Chair', { exact: true })).toHaveCount(0);

    // On a phone the tag sits beside the title or, when it doesn't fit, on a
    // line of its own, flush with the title.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(async () => {
      const [titleBox, tagBox] = await Promise.all([linkTo(page).boundingBox(), tag.boundingBox()]);
      if (tagBox!.y >= titleBox!.y + titleBox!.height) {
        expect(tagBox!.x).toBeCloseTo(titleBox!.x, 0);
      } else {
        expect(tagBox!.x).toBeGreaterThan(titleBox!.x + titleBox!.width);
      }
    }).toPass({ timeout: 5_000 });
  });

  test('move a meeting from Coming up to In progress, through a pause, and on to Concluded', async ({
    page,
    context,
  }) => {
    // A user of this test's own, so that these are the only meetings listed.
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    const other = await createMeeting(page, { title: 'Next plenary' });
    const id = await createMeeting(page, { title: 'This plenary' });
    await addSession(page, 'Opening session', 60);
    await addAgendaItem(page, 'Iterator helpers');
    await addSession(page, 'Closing session', 60);
    await addAgendaItem(page, 'Closing remarks');

    const home = await context.newPage();
    /** The home page's lists, each as its heading and the IDs of its meetings. */
    const lists = async () => {
      await waitForHomePage(home);
      await expect(home.getByRole('region').first()).toBeVisible();
      return home.evaluate(() =>
        Array.from(document.querySelectorAll('main section'), (section) => [
          section.querySelector('h2')!.textContent,
          ...Array.from(section.querySelectorAll('a'), (link) => link.getAttribute('href')!.replace('/meeting/', '')),
        ]),
      );
    };

    // The chair has it open, so it comes before the other.
    expect(await lists()).toEqual([['Coming up', id, other]]);

    const underWay = [
      ['In progress', id],
      ['Coming up', other],
    ];
    await startMeeting(page);
    expect(await lists()).toEqual(underWay);

    // Between sessions no item is current, as before the start, but the meeting goes on.
    expect(await advanceAgenda(page)).toBe(true);
    expect(await lists()).toEqual(underWay);

    // Over once its last item is, even while the chair still has it open.
    await resumeMeeting(page);
    await advanceAgenda(page);
    await expect(page.getByRole('heading', { name: 'This meeting has concluded' })).toBeVisible();
    expect(await lists()).toEqual([
      ['Coming up', other],
      ['Concluded', id],
    ]);
    await expect(meetingList(home, 'Concluded')).not.toContainText('Live');
  });
});

test.describe('Admin Tab', () => {
  // Default mock-auth user is "admin" and `.env.test` sets ADMIN_USERNAMES=admin,
  // so the test browser starts logged in as an admin. Switching to any other
  // login (e.g. "testuser") gives us a non-admin to exercise the hidden case.

  test('clicking Admin tab shows Active meetings and Diagnostics panels', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveAttribute('aria-selected', 'true');
    // The two panels (with their renamed headers — no "Admin —" prefix) replace the Home tab's content
    await expect(page.getByRole('heading', { name: 'Active meetings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Diagnostics' })).toBeVisible();
    await expect(joinField(page)).not.toBeVisible();
  });

  test("Active meetings lists each meeting's last activity alongside its last connection", async ({ page }) => {
    const id = await createMeeting(page);
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();

    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: id }) });
    await expect(row).toBeVisible();
    const columns = await page.getByRole('columnheader').allTextContents();
    expect(columns).toContain('Last connection');
    // Creating the meeting counts as activity, so it has a time there.
    await expect(row.getByRole('cell').nth(columns.indexOf('Last activity')).locator('time')).toBeVisible();
  });

  test('a window too narrow for every column of Active meetings can scroll to Delete', async ({ page }) => {
    const id = await createMeeting(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();

    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: id }) });
    const remove = row.getByRole('button', { name: 'Delete' });
    await row.getByRole('link', { name: id }).hover();
    await expect(remove).not.toBeInViewport();
    // By hand, as `click` would scroll even what its reader can't.
    await page.mouse.wheel(400, 0);
    await expect(remove).toBeInViewport({ ratio: 1 });
    // Only the table scrolls, and not the page.
    expect(await page.getByRole('main').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test('losing admin status while on Admin tab falls back to Home', async ({ page }) => {
    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    await expect(page.getByRole('heading', { name: 'Active meetings' })).toBeVisible();
    // Switching user triggers a full page reload, so the new HomePage instance
    // initialises with activeTab='home'. (If the fallback ever needs to handle
    // an in-place admin downgrade, the useEffect in HomePage covers it too.)
    await switchUser(page, 'testuser');
    await expect(page.getByRole('tab', { name: 'Admin' })).toHaveCount(0);
    await expect(joinField(page)).toBeVisible();
  });
});

test.describe('Admin soft-delete and restore', () => {
  // Each test starts as the default mock-auth user 'admin' (an admin via
  // .env.test's ADMIN_USERNAMES) and creates a fresh meeting so the
  // delete/restore cycle is independent from anything else on the list.

  test('deleting a meeting tells whoever has it open', async ({ page, browser }) => {
    const id = await createMeeting(page);
    const participant = await openSecondContext(browser, id, { asUser: 'alice' });
    try {
      const res = await page.request.delete(`/api/admin/meetings/${id}`);
      expect(res.ok()).toBe(true);
      await expect(participant.page.getByRole('heading', { name: `There’s no meeting called “${id}”` })).toBeVisible();
    } finally {
      await participant.context.close();
    }
  });

  test('Join brings in someone who was told there was no meeting, once it has been restored', async ({ page }) => {
    const id = await createMeeting(page);
    expect((await page.request.delete(`/api/admin/meetings/${id}`)).ok()).toBe(true);
    const missing = page.getByRole('heading', { name: `There’s no meeting called “${id}”` });
    await expect(missing).toBeVisible();

    expect((await page.request.post(`/api/admin/meetings/${id}/restore`)).ok()).toBe(true);
    await page.getByRole('button', { name: 'Join' }).click();
    await expect(missing).toBeHidden();
    await expect(page.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
  });

  test("soft-deleted meeting disappears from the home page's meeting lists", async ({ page }) => {
    // Left untitled, the meeting's link is named by its unique ID.
    const id = await createMeeting(page, { title: '' });
    // A meeting that stays, whose link shows that the lists have loaded.
    const res = await page.request.post('/api/meetings', { data: { chairs: [{ handle: 'admin' }] } });
    const { id: keptId } = await res.json();

    // The newly-created meeting surfaces in the lists while live.
    await waitForHomePage(page);
    await expect(meetingList(page, 'Coming up').getByRole('link', { name: id })).toBeVisible(UNTIL_REFRESHED);

    // Soft-delete via the admin panel.
    await page.getByRole('tab', { name: 'Admin' }).click();
    const adminRow = page.getByRole('row').filter({ hasText: id });
    await adminRow.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(adminRow.getByRole('button', { name: 'Restore' })).toBeVisible();

    // Back on Home, the deleted meeting is gone from the lists.
    await page.getByRole('tab', { name: 'Home' }).click();
    await expect(meetingList(page, 'Coming up').getByRole('link', { name: keptId })).toBeVisible();
    await expect(page.getByRole('link', { name: id })).toHaveCount(0);
  });

  test('Restore brings a soft-deleted meeting back to live state', async ({ page }) => {
    const id = await createMeeting(page);

    await waitForHomePage(page);
    await page.getByRole('tab', { name: 'Admin' }).click();
    const row = page.getByRole('row').filter({ hasText: id });

    // Delete
    await row.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row.getByRole('button', { name: 'Restore' })).toBeVisible();

    // Restore — single-click, no confirmation since the action is reversible.
    await row.getByRole('button', { name: 'Restore' }).click();

    // Row reverts: link reinstated, Delete button back, Restore gone.
    await expect(row.getByRole('link', { name: id })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Delete' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Restore' })).toHaveCount(0);

    // And the meeting is joinable again — the meeting page now loads
    // through to the live view (default tab is Queue) instead of falling
    // through to the not-found UI.
    await page.goto(`/meeting/${id}`);
    await expect(page.getByRole('heading', { name: 'No agenda yet' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /There’s no meeting/ })).toHaveCount(0);
  });
});

test.describe('Mock Auth User Switcher', () => {});

// ---------------------------------------------------------------------------
// Admin — chair-list editing and diagnostics content
// ---------------------------------------------------------------------------

test.describe('Admin chair-list bypass and diagnostics', () => {
  test('admin edits the chair list of a meeting they are not a chair of', async ({ page }) => {
    // Create the meeting as a non-admin; admin will never be made a chair.
    await waitForHomePage(page);
    await switchUser(page, freshUsername());
    const meetingId = await createMeeting(page);

    // Switch back to admin (default ADMIN_USERNAMES entry).
    await waitForHomePage(page);
    await switchUser(page, 'admin');
    await openMeeting(page, meetingId);
    await goToAgendaTab(page);
    // Admin should be able to manage the chairs even though they are not a
    // chair — admin bypasses the chair-only gate.
    const dialog = await openManageChairs(page);
    await dialog.getByLabel('Add a chair').fill('carol');
    await dialog.getByLabel('Add a chair').press('Enter');
    await expect(dialog.getByRole('button', { name: 'Remove chair carol' })).toBeVisible();
  });

  test('admin self-removes as the last chair (leaves chair list empty)', async ({ page }) => {
    await waitForHomePage(page);
    // Admin creates the meeting, so admin starts as the sole chair.
    const meetingId = await createMeeting(page);
    await openMeeting(page, meetingId);
    await goToAgendaTab(page);

    // Admins are allowed to remove themselves even when they are the last
    // chair (the regular-chair "must remain ≥1" rule does not apply).
    const dialog = await openManageChairs(page);
    await dialog.getByRole('button', { name: 'Remove chair admin' }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click();

    // Chair list should be empty — but the chairs heading itself remains,
    // and the admin can still manage the chairs.
    await expect(dialog.getByRole('button', { name: /^Remove chair/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).not.toBeVisible();
    const agendaPanel = page.getByRole('tabpanel', { name: 'Agenda' });
    await expect(agendaPanel.getByRole('heading', { name: 'Chairs' })).toBeVisible();
    await expect(agendaPanel.getByRole('group', { name: 'Chairs' }).getByRole('img')).toHaveCount(0);
    await expect(agendaPanel.getByRole('button', { name: 'Manage chairs' })).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Dismissing a menu
//
// Every menu is a `popover="auto"` element, opened and closed by code that they
// share. Dismissal by Esc or a click outside comes from the platform (these
// can't be exercised in jsdom, so they live here). Clicking the trigger again
// guards against the auto-popover race where the trigger's light dismiss closes
// the menu and the same click would reopen it.
// ---------------------------------------------------------------------------

test('Escape, a click outside, and the menu button again each dismiss the menu', async ({ page }) => {
  await waitForHomePage(page);
  const trigger = page.getByRole('button', { name: 'Open menu' });
  const signOut = page.getByRole('menuitem', { name: 'Sign out' });
  for (const dismiss of [() => page.keyboard.press('Escape'), () => page.mouse.click(8, 300), () => trigger.click()]) {
    await trigger.click();
    await expect(signOut).toBeVisible();
    await dismiss();
    await expect(signOut).toHaveCount(0);
  }
});
