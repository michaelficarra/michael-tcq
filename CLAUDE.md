# TCQ

A real-time queueing tool for agenda-driven meetings with a large number of participants. Monorepo with three workspaces: `packages/shared`, `packages/server`, `packages/client`.

## Getting started

Read `docs/PRD.md` to understand the product requirements and expected behaviour.

## Commands

| Task                   | Command                |
| ---------------------- | ---------------------- |
| Dev server (both)      | `npm run dev`          |
| Build all              | `npm run build`        |
| Type-check all         | `npm run typecheck`    |
| Lint all               | `npm run lint`         |
| Format (write)         | `npm run format`       |
| Format (check)         | `npm run format:check` |
| Unit/integration tests | `npm test`             |
| E2E tests (Playwright) | `npm run test:e2e`     |
| Regenerate screenshots | `npm run screenshots`  |
| Check performance      | `npm run lighthouse`   |
| Simulate a meeting     | `npm run simulate`     |
| Full CI check locally  | `npm run ci`           |

The root lint and typecheck also cover `e2e/`, and lint covers `scripts/`. To run them for one workspace:

```
npm run typecheck -w packages/shared
npm run lint -w packages/client
npm test -w packages/server
```

## Validation

After making changes, verify by running (in this order):

1. `npm run typecheck`
2. `npm run format` (writes fixes — check for diffs)
3. `npm run lint`
4. `npm test`

Do **not** run e2e tests routinely — only when changing or adding e2e specs.

## Screenshots

The README's "Screenshots" section embeds images from `docs/screenshots/`. Whenever a task involves a **significant UI change** — visual tweaks to the home page, queue, agenda, log, help tab, polls, dark mode, the high contrast themes, presentation mode, keyboard-shortcuts dialog, preferences dialog, sessions list, phone layout, or any other surface shown in the README — regenerate the relevant screenshots and commit the updated PNGs alongside the code change:

```
npm run screenshots
```

The same command regenerates the pictures in the Help tab's user guide, in `packages/client/src/assets/help/`, so regenerate those too when a change alters what they show: the Queue tab's now card and queue, or the entry buttons along the bottom of the page (`--filter=help-pictures`).

The master script spawns its own isolated server on ports 3002 / 5175 (clear of `npm run dev`'s and the e2e suite's), runs every per-screenshot Playwright script in `scripts/screenshots/`, and finishes with a lossless `oxipng` pass. Use `--filter=<name>` to regenerate just the affected shots when iterating; do a full run before committing.

If either port is taken, for example by a screenshot run in another worktree, the script exits; pass `--server-port=<port>` and `--client-port=<port>` to pick a free pair. The script's Vite keeps its own cache, so it starts alongside `npm run dev` in the same checkout, but its rebuild of `packages/shared` restarts that server. Pass `--skip-shared-build` to leave it undisturbed; the existing build must be current.

CI runs `npm run screenshots -- --dry-run` (the `screenshots-dry-run` job in `.github/workflows/ci.yml`) on every pull request and every push to `main`, so the harness catches REST / Socket protocol drift even when nobody has run the regen manually. If that job fails, fix `scripts/screenshots/seed.mjs` alongside whatever protocol change broke it.

Trivial changes — backend-only work, dev tooling, refactors that don't touch rendered output, doc edits, or text tweaks that don't shift layout — do **not** require a screenshot refresh.

See [`scripts/screenshots/README.md`](scripts/screenshots/README.md) for how the scripts are structured and how to add a new one.

## Important Files

Keep these up to date alongside code changes:

- **`README.md`** — notable new features. Also update the **Tech Stack** section whenever a significant dependency changes — not just application dependencies (a swapped framework, real-time transport, validation library, test runner, etc.) but also infrastructure ones (host/VM, container OS, reverse proxy, TLS provider, datastore, registry, process manager, deploy tooling). Keep it terse and high-level; omit incidental libraries. The section annotates each dependency with its major version (e.g. "React 19", "Vite 8", "Caddy 2") — when a dependency crosses a major version boundary (in a `package.json`, the `Dockerfile`, or the deploy config), bump the number in the prose to match.
- **`docs/PRD.md`** — any user-facing functionality change, described in enough detail to reproduce. Do not be overly prescriptive about incidental things like styling, size, or positioning.
- **`packages/client/src/components/HelpPanel.tsx`** — the Help tab's user guide, which newcomers read in full before their first meeting. When a user-facing change alters something the guide describes, update the guide in the same change, so that it never tells readers something the app no longer does. It covers what most users need to know, or would learn after a couple of days of use, not every detail, so a new feature needs a mention only at that level. Its picture of the Queue tab has numbered badges that its numbered list explains: when the controls in the picture change, regenerate the picture (see **Screenshots**), then check that the list still matches it.
- **`docs/ARCHITECTURE.md`** — architectural changes.
- **`docs/CONTRIBUTING.md`** — development process changes.
- **`docs/DESIGN.md`** — read it before adding or restyling anything in the client. Controls and styles come from `packages/client/src/components/ui/` and the names in `packages/client/src/index.css`; when nothing there fits, add an option there, with a comment on when to use it. Update the guide only when a choice moves, or for a rule that neither TypeScript nor ESLint can check.
- **`packages/client/eslint.config.js`** — refuses the classes that a shared style replaces. When adding such a style, add what it replaces to `REPLACED_CLASSES`, with a message that names the new one.
- **`eslint.config.mjs`** — refuses words that people shouldn't read in the app, such as “Failed to”, in every package. When `docs/DESIGN.md` settles on a word, and the one it replaces is never right, add that one to `REPLACED_WORDS`, with a message that says what to write instead.
- **`docs/TESTING.md`** — when adding/removing a test suite or changing a runner, environment, or test-file location.
- **`docs/DEPLOYMENT.md`** — deployment process changes. The recommended and manual paths must stay in sync: any new provisioning step (API, IAM binding, resource) needs to appear in both the manual walkthrough and the bootstrap logic in `scripts/setup.sh`. Keep its "Security Model" section accurate when changing who or what can deploy.
- **`scripts/setup.sh`** — provisioning and configuration; must mirror the manual steps in `docs/DEPLOYMENT.md`. Keep its phases idempotent so re-runs after a partial failure just resume. A new server setting needs adding to `RUNTIME_ENV_KEYS` in `scripts/lib/common.sh`, or it is neither stored nor deployed; a new deploy setting to `DEPLOY_ENV_KEYS` there and to the key list in `.github/workflows/deploy.yml`.
- **`scripts/deploy.sh`** and **`scripts/lib/common.sh`** — deploys one commit on `main`; run by `.github/workflows/deploy.yml` and, as a fallback, locally. It never handles secret values: the VM reads them from Secret Manager itself.
- **`.github/workflows/deploy.yml`** — the only way production is deployed, so treat changes to it as security-sensitive. Only this workflow may use the `production` environment; no workflow may use `pull_request_target` or `workflow_run` to run code from a pull request; secrets never go into GitHub; third-party actions are pinned to commit SHAs. The Workload Identity Federation condition in `scripts/setup.sh` names this file, so renaming it breaks deploys until setup is re-run.
- **`scripts/lib/meetingClient.mjs`** — the client with which the seed, screenshot, simulation, and load-test scripts take part in meetings: it signs people in, joins them to a meeting as the app does, and keeps up with it using `followMeeting` and `applyDelta` from `@tcq/shared`. Keep it in sync with changes to `/api/meetings`, `/api/dev/switch-user`, and how the app's client connects (`useSocketConnection`). Its event pacing must stay below the per-user Socket.IO event rate limit (`RATE_LIMITS.socketEvents`). A new script that needs people in a meeting uses it rather than Socket.IO directly. Its tests are in `packages/server/src/test/meetingClient.test.ts`.
- **`scripts/simulate/`** — the meeting simulation, which reports anything that a simulated participant finds wrong (see its [README](scripts/simulate/README.md)). It knows what should happen from models of its own, written from the PRD, so it has to change along with any user-facing behaviour: a new or changed action needs its rule in `room.mjs` (or `httpRules.mjs`) and both of its drivers, API and browser, in `actions/`; anything new that a page shows needs `observe/page.mjs` and `observe/shows.mjs`; and anything that may now change on a page whose owner is doing nothing needs its reason in `footprints.mjs`. Never loosen an expectation to get a clean run unless the PRD says that what happened is right. Its preload patches the server from outside, so it also depends on `MeetingManager`, `RateLimiter`, and how the server makes outbound requests. Its tests are in `packages/server/src/test/simulation.test.ts`.
- **`scripts/seed-meeting.mjs`** — seeds a meeting with sample TC39 members, agenda items, sessions, a speaker, and queue entries for development/demo. Keep in sync with changes to the Socket.IO events it sends (`agenda:add`, `agenda:setPrologue`, `agenda:setEpilogue`, `session:add`, `meeting:nextAgendaItem`, `queue:add`, `queue:next`, `queue:support`).
- **`svgo.config.mjs`** — SVGO config for the build-time SVG optimiser. Consumed by an inline Vite plugin in `packages/client/vite.config.ts` that optimises every SVG in the build output at `closeBundle`. Source SVGs are left as-is — only build artefacts get optimised, so there's nothing to remember when adding a new asset.
- **`scripts/regenerate-screenshots.mjs`** and **`scripts/screenshots/`** — master orchestrator plus per-screenshot Playwright scripts that regenerate every image in the README's "Screenshots" section. Keep `scripts/screenshots/seed.mjs` in sync with changes to the Socket.IO event names/payloads in `packages/shared/src/messages.ts` that it sends, and `home-page.mjs` with `/api/my-meetings`. The master script uses ports 3002 / 5175 by default — reserved for screenshots; don't reuse them.
- **`scripts/lighthouse/`** — measures how fast the app is, with Lighthouse user flows, and checks it against the limits in `lighthouserc.mjs`; the `lighthouse` job in `.github/workflows/ci.yml` runs it. When it fails, find out what the change made slower before touching a limit. Raise one only for a cost that the change is worth, in the same commit, and say so; lower one when a change saves much. When a change alters what the flows press or wait for, update `flows/`, and when the proxy in front of the server changes (the Caddyfile in `scripts/setup.sh`), update its stand-in, `caddy.mjs`. It uses port 3003.
- **`scripts/load-test/`** — Node-based load harness (virtual Socket.IO clients, plenary + stress scenarios, per-stage breaking-point report). Multi-process: `run.mjs` is the parent (chair + diagnostics), `worker.mjs` hosts ~100 participants per process. Each scenario file exports `startChairBehavior` and `startParticipantBehavior` separately. Keep the scenario emit shapes in sync with changes to `ClientToServerEvents` in `packages/shared/src/messages.ts`. The harness depends on the `/api/admin/diagnostics` shape — touch it and update `serverProbe.mjs` accordingly.
- **`.github/workflows/ci.yml`** — development process changes.
- **`CLAUDE.md`** - development process changes or project structure changes.

## Testing

Every feature should come with tests. Features that impact the PRD should also have end-to-end Playwright tests in `e2e/`. See [`docs/TESTING.md`](docs/TESTING.md) for a breakdown of the suites — what each covers, why it exists, and which files belong to it.

## Abuse Limits

Anyone can sign in and create a meeting, which makes them its chair, so restricting a feature to chairs doesn't stop abuse. Every feature must bound what one user can make the server do or store. When adding or changing a feature:

- **Client input.** Give every string and array that a new or changed schema in `packages/shared/src/messages.ts` accepts a maximum from `packages/shared/src/limits.ts`, and add a boundary case for it to `packages/server/src/limits.test.ts`. Use the same constant in the client, as a `maxLength` or in the `unavailable` reason of an `ActionButton` at the cap. The largest payload a schema accepts must fit in `MAX_SENT_MESSAGE_BYTES`; add it to the message sizes there too. Agenda imports bypass the schemas, so a new imported field also needs a check in `importLimitError`.
- **Socket events.** The limits middleware in `packages/server/src/socket.ts` rate-limits every event. Add an event that adds content to a meeting to `CONTENT_ADDING_EVENTS`, so the meeting size budget applies to it. Refuse an event sent with an ack through the ack alone, as `answerTo` does, so the client must show an ack's error itself, and one sent without by an `error` event. An event that carries something its sender typed takes an ack: send it with the client's `useSubmission`, so that a refusal never loses the text.
- **Meeting state.** Anything that grows a meeting needs a per-meeting cap in `MeetingManager.capacityError`, checked before the mutation, and must keep the meeting document within Firestore's 1 MiB and 40,000-index-entry limits. Bulk additions are accepted or refused whole.
- **Meeting IDs.** Find a meeting by an ID that a client sent through `MeetingLookups.find` or `findForRequest`, so that the lookup spends the budget of those that find nothing. Anything that answers differently for a meeting that exists, as a 404 does, otherwise lets someone guess at meeting IDs. Have a meeting's log read on someone's behalf through `MeetingLookups.loadLog`, which counts the reads from the store that they cause.
- **REST endpoints.** An endpoint that creates persistent state, fetches a URL, or spends provider quota needs a per-user `RateLimiter` (`packages/server/src/rateLimit.ts`), checked after authorisation and validation and just before the expensive work.
- **Outbound requests.** Fetch a user-supplied URL only through `fetchPublicText`. Give every provider call `AbortSignal.timeout(PROVIDER_TIMEOUT_MS)`, and resolve names to users through `resolveUser.ts`, so that lookups spend the lookup budget.
- **Server-side caches** keyed by anything a user controls need a size or age bound.

Choose each value using the margins in the **Abuse Limits** section of `docs/ARCHITECTURE.md`, test every new limit, and list user-visible limits in the PRD's **Limits** section.
