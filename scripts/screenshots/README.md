# README Screenshot Scripts

Playwright-driven scripts that regenerate every image referenced from the project [`README.md`](../../README.md) "Screenshots" section. Each script seeds a fresh meeting via the same REST + Socket.IO protocol as [`scripts/seed-meeting.mjs`](../seed-meeting.mjs), drives the browser to the relevant page or modal, and writes the resulting PNG to [`docs/screenshots/`](../../docs/screenshots/).

One script, `help-pictures.mjs`, instead regenerates the pictures in the Help tab's user guide (see [The Help tab's pictures](#the-help-tabs-pictures)).

## Running

Regenerate every screenshot in one go (spawns an isolated server + client on ports 3002 / 5175):

```sh
npm run screenshots
```

…or call the master script directly:

```sh
node scripts/regenerate-screenshots.mjs
```

Useful flags:

| Flag                   | Effect                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--use-running-server` | Skip the spawn. Assumes a dev server is already on `localhost:3000` / `5173` (`npm run dev`). **For iteration only.** The dev-mode data store is persistent, so prior meetings will appear in the meeting lists on `home-page.png`. Commit-ready runs must omit this flag so the harness uses its own fresh-data store.                                                                                            |
| `--server-port=<port>` | Spawn the server on this port instead of 3002, or, with `--use-running-server`, look for it there instead of on 3000. See [Port allocation](#port-allocation).                                                                                                                                                                                                                                                     |
| `--client-port=<port>` | Spawn the Vite client on this port instead of 5175, or, with `--use-running-server`, look for it there instead of on 5173.                                                                                                                                                                                                                                                                                         |
| `--skip-shared-build`  | Use `packages/shared/dist` as it stands instead of rebuilding it first. The harness gives its Vite client its own cache directory, so it starts alongside `npm run dev` from the same checkout, but the rebuild restarts that server. The existing build must be current.                                                                                                                                          |
| `--filter=<substring>` | Only run scripts whose filename contains the substring. E.g. `--filter=poll` for `active-poll.mjs`, `create-poll.mjs`, and `mobile-poll.mjs`.                                                                                                                                                                                                                                                                      |
| `--skip-compress`      | Skip the post-step `oxipng` lossless compression pass. Useful for fast iteration; commit-ready runs should leave it enabled.                                                                                                                                                                                                                                                                                       |
| `--dry-run`            | Run each script's seeding + rendering paths but skip writing the PNG and skip `oxipng`. Used by the `screenshots-dry-run` CI job to catch protocol drift without producing committable artefacts. Implemented via `TCQ_SCREENSHOTS_DRY_RUN=1` passed through to child processes; scenarios that take their own screenshots gate the `takeShot` call on the `dryRun` flag from `runScreenshot`'s scenario callback. |

Run a single screenshot standalone against `npm run dev`:

```sh
# In one terminal:
npm run dev

# In another:
node scripts/screenshots/queue-chair.mjs
```

Standalone runs use the defaults `localhost:3000` / `5173`, matching `scripts/seed-meeting.mjs`. The master script overrides these via `TCQ_SERVER_URL` / `TCQ_CLIENT_URL` when invoking children.

## When to regenerate

`CLAUDE.md` instructs agents to regenerate the screenshots whenever a task involves a significant UI change. The rule of thumb: if you changed something a maintainer would see while skimming the README, regenerate. Tiny text-only tweaks that don't affect layout are exempt.

## Port allocation

| Pair        | Used by                                       |
| ----------- | --------------------------------------------- |
| 3000 / 5173 | Local development (`npm run dev`)             |
| 3001        | Playwright e2e tests (`playwright.config.ts`) |
| 3002 / 5175 | This screenshot harness                       |
| 3003        | Lighthouse (`npm run lighthouse`)             |

Do not reuse 3002 / 5175 elsewhere. The master script exits if anything already listens on either port, since that process would answer in place of the server or client it spawns. When another run legitimately holds them, such as a screenshot run in another worktree, pick a free pair:

```sh
npm run screenshots -- --server-port=3012 --client-port=5185
```

## File layout

```
scripts/
  regenerate-screenshots.mjs          # master orchestrator
  screenshots/
    README.md                         # this file
    seed.mjs                          # REST + Socket helpers (no Playwright)
    lib.mjs                           # Playwright runner + clip helpers
    <name>.mjs                        # one per screenshot
```

Output: `docs/screenshots/<name>.png`, except for `help-pictures.mjs` (see [The Help tab's pictures](#the-help-tabs-pictures)).

## The Help tab's pictures

`help-pictures.mjs` writes the pictures in the Help tab's user guide (`packages/client/src/components/HelpPanel.tsx`) to `packages/client/src/assets/help/`, which the client bundles. The guide has 1 picture, of the Queue tab, in each theme: `queue-light.png`, `queue-dark.png`, `queue-high-contrast-light.png`, and `queue-high-contrast-dark.png`. Each pictures the now card, a short queue, and the entry buttons along the bottom, taken at twice its size in CSS pixels so that it stays sharp on high-density screens.

Before taking each picture, the script draws numbered badges on the edges of the parts that the guide's “What’s happening now” section explains in a numbered list: the agenda item, the speaker, who is up next, and the entry buttons. The badges are placed from where those parts are drawn, so they follow the layout, but their order is the list's: if you change one, change the other.

It also writes `sizes.json` beside the pictures, holding their size in CSS pixels, which the guide gives its images as their width and height, so that the page doesn't shift as they load. Every theme's picture must be the same size, and the script fails if they aren't.

Each picture costs upkeep whenever the controls it shows change, so add one only where the guide can't do without it.

## How to add a new screenshot

1. Add a new entry to the README's `## Screenshots` section pointing to `docs/screenshots/<name>.png` with a one-sentence caption.
2. Create `scripts/screenshots/<name>.mjs` modelled after an existing script. The standard shape is:

```js
#!/usr/bin/env node
// Top-of-file comment explaining what the shot demonstrates and why
// the chosen height makes sense.
import { getUrls, runScreenshot } from './lib.mjs';
import { populate } from './seed.mjs';

const { serverUrl, clientUrl } = getUrls();

const { meetingId, chair } = await populate(serverUrl, {
  chairs: ['bakkot' /* …other TC39 usernames… */],
  agenda: [/* … */],
  // start, queue, sessions, runPoll, advance*, etc.
});

try {
  await runScreenshot('<name>', { viewport: { width: 800, height: NNN } }, async ({ page, switchUser }) => {
    // Switch off the default `admin` mock user — admin has special
    // admin powers and the name "Admin", which shouldn't appear in
    // README screenshots. Pick a realistic TC39 user appropriate for
    // the screenshot's perspective (chair vs participant).
    await page.goto(`${clientUrl}/`);
    await switchUser('bakkot');
    await page.goto(`${clientUrl}/meeting/${encodeURIComponent(meetingId)}#queue`);
    // …drive the UI to the state you want to capture…
  });
} finally {
  chair.close();
}
```

For modal captures, set `scenarioTakesShot: true`, compute the dialog's clip rect via `clipFor(panel)` (the modal's inner panel, not the backdrop), and call `takeShot(page, { path: outPath, clip })` yourself — gated on `!dryRun`. See `help-pictures.mjs` for an example of a scenario that takes its own shots.

3. Pick the height to fit the interesting content snugly. Every screenshot in the README is **800px** wide except the phone shots, `queue-phone.png` and `mobile-poll.png`, which are **390px** wide, with `isMobile` and `hasTouch` set, so that the page lays itself out as it does on a phone, and 3 that need a wider window: `meeting-log.png` and `sessions.png`, which are **1100px** wide, for the lists beside the minutes and the agenda, and `agenda-beside-queue.png`, which is **1280px** wide, for the agenda beside the queue. Heights range from about 450px to 1125px. Don't use `fullPage`; we want polished, scrollable-page-aware crops.

4. Run `npm run screenshots -- --filter=<name>` to verify your new shot looks right, then re-run the full set for the final commit.

## Module API

### `../lib/meetingClient.mjs` (no Playwright)

The client with which this repository's scripts take part in meetings. Its comments describe each function in full.

- `assertServerRunning(serverUrl)` — bail out early if `/api/health` doesn't respond.
- `createMeeting(serverUrl, { chairs, title })` — returns the meeting id. `title` is optional.
- `joinMeeting(serverUrl, meetingId, username)` — signs somebody in and joins them to a meeting. Returns a client, whose `getState()` is the meeting as it is now, and whose `act(event, payload, change)` sends an event and resolves with what the delta named `change` carries once it arrives, or rejects with the server's reason for refusing. `close()` leaves.

### `seed.mjs` (no Playwright)

Each function but `populate` takes a `chair`: a client that is in the meeting, and has seen the change by the time the function resolves.

- `addQueueEntryAs(chair, username, payload)` — has `username` join, add a queue entry, and leave. Resolves with the `queue:added` delta, whose `entry` carries the new entry's id.
- `reactToPollAs(chair, username, optionId)` — same pattern, for `poll:react`.
- `supportQueueEntryAs(chair, username, entryId)` — same pattern, for a `queue:support` +1 on an EOM entry.
- `raisePointOfOrderAs(chair, username, reason)` — same pattern, for a `pointOfOrder:raise`, already written. Resolves with the `pointOfOrder:raised` delta, whose `pointOfOrder` carries its id.
- `supportPointOfOrderAs(chair, username, id)` — same pattern, for a +1 on it.
- `advanceSpeaker(chair)` and `advanceAgenda(chair, conclusion)` — have `chair` call the next speaker, or move on to the next agenda item.
- `populate(serverUrl, spec)` — high-level meeting builder. Accepts a title, chairs, agenda, sessions, prologue/epilogue, queue entries (each optionally +1'd by a list of `supporters`), replies or clarifying questions to the topic on the floor, points of order (each optionally +1'd, likewise), pending poll requests, advancement counts, and an optional poll, which runs before the agenda advances. Items advanced past can each be given a conclusion (`conclusions`) and the time they took (`tookMinutes`), since in a seeded meeting each takes about a second. Returns `{ meetingId, chair }`, with `chair` still in the meeting.

### `lib.mjs` (Playwright)

- `getUrls()` — reads `TCQ_SERVER_URL` / `TCQ_CLIENT_URL`, falling back to the dev-server defaults.
- `switchUser(page, username)` — drives the dev user-switcher UI to change the mock-auth identity. Same as `e2e/helpers.ts`'s `switchUser`.
- `runScreenshot(name, options, scenario)` — launches Chromium, applies the viewport, runs the scenario, takes the screenshot. Options: `viewport`, `theme` (the name of a theme, such as `'dark'` or `'high-contrast-light'`, written to localStorage before the first navigation), `locale` and `timezoneId` (forwarded to the browser context, so times in a shot don't depend on the machine), `isMobile` and `hasTouch` (forwarded to the browser context, for phone shots), `deviceScaleFactor` (forwarded to the browser context; `2` takes a shot at twice its size in CSS pixels), `outDir` (where to write `<name>.png`, in place of `docs/screenshots/`), `fixedTime` (freezes the browser's clock at that time before the first navigation, so that live timers read as if the seeded meeting had been running for a while; times the server recorded, such as the log's durations, don't change), `scenarioTakesShot`, `clip`.
- `takeShot(page, options)` — takes the screenshot, with the options of Playwright's `page.screenshot`, once every image in view has loaded and with every transition at its end. `runScreenshot` calls it, so a script needn't wait for avatars itself; a scenario that takes its own shots calls it in place of `page.screenshot`.
- `clipFor(locator, padding)` — returns a clip rectangle covering the locator's bounding box plus `padding` on each side.
- `waitUntilVotable(poll)` — waits until a running poll takes votes. It holds them for its first moments on the page, with its options greyed out.
- `HELP_PICTURES_DIR` — `packages/client/src/assets/help/`, where `help-pictures.mjs` writes.

## Keep in sync

Like [`scripts/seed-meeting.mjs`](../seed-meeting.mjs), these scripts depend directly on the REST + Socket.IO protocol. Whenever you change:

- meeting REST endpoints (`/api/meetings`, `/api/dev/switch-user`, `/api/my-meetings`),
- Socket.IO event names or payload shapes in [`packages/shared/src/messages.ts`](../../packages/shared/src/messages.ts), or
- how a client joins a meeting and follows it,

update `scripts/screenshots/seed.mjs`, for the events that it sends, `scripts/screenshots/home-page.mjs`, for `/api/my-meetings`, or `scripts/lib/meetingClient.mjs`, for everything else, alongside the code change. The same advice that's already in `CLAUDE.md`'s "Important Files" entry for `seed-meeting.mjs` applies here verbatim.
