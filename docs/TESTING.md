# Testing

TCQ runs three test suites under `npm run ci`. Each one sits at a different layer of the stack and catches a different class of bug. Choosing the right layer for a given test matters — the layers have different speed, different fidelity, and (importantly) different things they cannot reliably synthesise. A test written at the wrong layer either runs slower than it needs to, or never sees the bug it was meant to catch, or flakes for reasons unrelated to the application.

| Suite                   | Runner                                  | Location                                 |
| ----------------------- | --------------------------------------- | ---------------------------------------- |
| Server unit/integration | Vitest in Node                          | `packages/server/src/**/*.test.ts`       |
| Client component/unit   | Vitest in jsdom + React Testing Library | `packages/client/src/**/*.test.{ts,tsx}` |
| End-to-end browser      | Playwright (Chromium, Firefox, WebKit)  | `e2e/*.spec.ts`                          |

Running and debugging the suites is documented in [`CONTRIBUTING.md`](CONTRIBUTING.md). This document covers what belongs where and why.

## Server unit/integration

Tests in this suite import server modules directly. For tests that need wire coverage, the setup spins up a real `SocketIOServer` on a random port and connects a real `socket.io-client` — handler code runs end-to-end including framing and msgpack, but without an HTTP application or persistent storage (the data store is in-memory). This is the bulk of the test mass: socket handlers, the meeting model, parsers, logging middleware, error handling. What only `index.ts` sets up is tested by starting the server in a process of its own (`spawnServer`): `shutdown.test.ts` checks that it saves when stopped and carries on where it left off when started again, and `production.test.ts` checks its session cookie, its security headers, its trust in the reverse proxy, which pages it opens connections for, and where it listens, when run as it is deployed.

It is also where distributed-systems behaviour is tested. The in-process harness can drive faults nothing higher in the stack can synthesise reliably:

- A `clientSurrogate` mirrors the production hook's gap-detection and resync logic, with single-shot fault-injection hooks for dropping, delaying, reordering, or partitioning incoming deltas.
- An `emitInParallel(...thunks)` helper fires N socket emits in the same microtask tick, so the actual JS event-loop interleaving determines server-side ordering rather than a sequenced "A then B" simulation.

Most files live directly in `packages/server/src/`, one per source file under test. Self-tests for the test helpers themselves (`clientSurrogate.test.ts`, `concurrency.test.ts`) live alongside their helpers under `packages/server/src/test/`.

Real-world TC39 agenda fixtures live verbatim under `packages/server/src/test/fixtures/agendas/<year>-<month>.md` (kept byte-identical to upstream via `.prettierignore`); their parser snapshots sit next to them as `<year>-<month>.parsed.json` and are produced by the fixture-based block in `parseAgenda.test.ts`. Update by re-running `curl ... -o ...` for the fixture and `vitest -u` for the snapshot — review the diff manually before committing, since the parser's re-serialisation can produce CommonMark-canonical escape forms that look different but render identically.

A corpus of queue topics marked EOM, one per way of writing the marker, lives in `packages/server/src/test/fixtures/eom/corpus.json` alongside near-misses that must not count. Its cases are real topics from meeting logs, plus synthetic ones (noted as such) for forms and edge cases the logs lack; `eom.test.ts` checks every case both as typed and in the escaped form the server stores. When someone finds a new way of writing EOM in a meeting log, add a case for it there.

The shared markdown subsystem (validator, lenient stripper, trees for drawing, plain-text extractor), the shared EOM parser, the shared queue-ordering rules (where an entry's type fits, where a type change moves it, and which moves a participant may make), and the shared rules for a meeting's place on its agenda (what is behind it, what comes next, and where it pauses) are exercised by `packages/server/src/markdown.test.ts`, `packages/server/src/eom.test.ts`, `packages/server/src/queueOrder.test.ts`, and `packages/server/src/agendaPosition.test.ts` — the shared package has no test runner of its own, so its unit tests live in the server workspace, where Vitest is already configured, and the rest of it is exercised by the server and client suites that import it.

A few tests assert types rather than behaviour, with Vitest's `expectTypeOf`, such as those in `socket.test.ts` that keep the server from sending a meeting, a poll request, or a list of points of order that it hasn't filtered for its viewer. They do nothing when run: `npm run typecheck` checks them, as it does every test file.

## Client component/unit

Tests in this suite render React trees in jsdom via React Testing Library. They cover components, hooks, contexts, formatting helpers, and keyboard-shortcut wiring — everything user-facing on the client side that isn't a page-level interaction.

Three things are worth calling out because they aren't visible from the file layout:

- **Component tests use `TestMeetingProvider`** rather than mounting a real socket. They render with a fixed `MeetingState` fixture and assert on what's drawn. That's the right shape for almost every UI test — components don't need a network to be tested.
- **The production socket hook has its own tests.** `useSocketConnection.test.tsx` drives the hook against a small `mockSocket` (an EventEmitter-backed Socket.IO stand-in) so React-specific behaviour the surrogate cannot simulate is verified directly: synchronous cursor reseed in the same JS turn as the bootstrap `state` event, listener cleanup on unmount, `userKey`-driven socket rebuild, window `offline`/`online` integration. What both do with the messages themselves, such as noticing a missed delta, is the same code, `followMeeting` in the shared package.
- **Zoned date-times are resolved both ways.** Browsers with `Temporal` resolve date-times in user text natively and the rest use a hand-written `Date` fallback, so `zonedDateTime.test.ts` runs the corpus in `packages/client/src/test/fixtures/zoned-date-times/corpus.json` through each and expects the same answers. Node has shipped `Temporal` since version 26, so the native path runs under Vitest too, and a guard test fails if `Temporal` goes missing. Add a case to the corpus for any form or edge case the two might treat differently.

## End-to-end browser

Playwright builds TCQ, starts the compiled server (port 3001) against a temporary data directory, and drives Chromium, Firefox, and WebKit at the client that it serves, much as in production. Each spec aligns with a claim from `PRD.md`; the project convention (see `CLAUDE.md`) is that any PRD-affecting change comes with an e2e spec.

This is the only suite that exercises real cross-client propagation. `multi-context.spec.ts` opens a second `BrowserContext` and verifies broadcast convergence (one context mutates, the other observes), the connection count, mock-user identity propagation, the disconnected indicator, taking part from a network that blocks WebSockets, a page catching up on what it missed while its connection was cut, and a new queue entry waiting for an author who loses theirs. Playwright's `setOffline` doesn't reliably close an open WebSocket in every browser, so a test that cuts a connection does it with `interceptSocket` (`helpers.ts`), which stands between the page and the server.

One distributed scenario is intentionally **not** tested here, and is documented inline in the spec:

- **Simultaneous-action races.** By the time the second context's click handler runs, the broadcast from the first click can already have arrived and updated its local state, so the second emit goes out with the new precondition rather than the stale one the test is trying to construct. The server's precondition guard is exercised directly in the server suite via `emitInParallel`, where both emits provably leave before either side can see the other.

E2E tests are slow (running across three browsers) and brittle by their nature. They are for what only the full stack can demonstrate, not for behaviour the lower layers already pin down.

## Where does a distributed-systems test belong?

When something looks like a distributed concern — ordering, drops, delays, concurrency, reconnection — the answer is usually _not_ e2e. The suites split as follows:

| Concern                                                                               | Layer       | Why                                                                                                                                            |
| ------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Per-frame ordering — out-of-order, dropped, or delayed deltas; partitioned delivery   | Server unit | Only the in-process surrogate can synthesise individual wire frames precisely.                                                                 |
| Concurrent client-to-server emits — race on `queue:next`, storm of `queue:add`        | Server unit | `emitInParallel` produces real interleaving; e2e clicks can't, because broadcast feedback within a single click handler invalidates the setup. |
| The production hook's React behaviour — cursor sync, listener cleanup, socket rebuild | Client unit | jsdom + `mockSocket` lets you drive the hook directly; the surrogate doesn't simulate React.                                                   |
| Real cross-context propagation through the full stack                                 | E2E         | Only the full stack can prove that what one browser does is observable in another.                                                             |

## Meeting simulation

Out of the default `npm test` path: `npm run simulate` simulates a whole meeting, from a seed, and reports anything that somebody in it notices is wrong. The suites above check the behaviours that somebody thought of, 1 at a time. The simulation is for what nobody thought of: features that meet, people who act at the same moment, and above all side effects, where an action does its job and changes something else as well. It runs the real server, with people who use the API and others who use the real app in Chromium, and expects that everything that changed is explained by something that happened.

Run it after a change to how a meeting's state changes, to how pages keep up with it, or to what they show. Many short runs find more than 1 long one. A problem that it finds is best turned into a test at the layer above that suits it, once its action log has been cut down to the few actions that matter. See [`scripts/simulate/README.md`](../scripts/simulate/README.md) for how to run it, read a report, and add to it.

Its own tests are in `packages/server/src/test/simulation.test.ts`, within `npm test`. Most of them plant a fault, in the server or in the pages, and check that somebody notices. Those for the pages need Playwright's Chromium, and a build of the client that is newer than its source (`npm run build`). Without both, as in CI's unit test job, they are skipped.

## Load testing

Out of the default `npm test` path: a Node-based load harness lives under `scripts/load-test/`. It spawns N virtual Socket.IO participants against a locally running dev server, ramps up in stages, and reports the per-stage breaking point (latency, RSS, persistence dirty backlog, client error rate). Realistic-plenary and adversarial-stress scenarios are both included. Run it before each plenary or after any change to the broadcast/persistence path. See `scripts/load-test/README.md` for the prerequisites (the server must be started with `ADMIN_USERNAMES=load-admin` so the harness can poll diagnostics) and the CLI flags.

## Lighthouse: how fast the app is

Also outside `npm test`: `npm run lighthouse` measures how fast TCQ is for somebody taking part in a meeting, and fails if any part of that costs more than the limits in `scripts/lighthouse/lighthouserc.mjs`. CI runs it on every pull request and every push to `main`. The other suites pass however slow the app is, and nobody notices a page that loads code it doesn't use.

Each file in `scripts/lighthouse/flows/` is a [Lighthouse user flow](https://web.dev/articles/lighthouse-user-flows), made of page loads and of things done once there:

| Flow          | Device  | What it does                                                                                                        |
| ------------- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `newcomer`    | Phone   | Follows a meeting's link while signed out                                                                           |
| `participant` | Phone   | Opens the meeting, adds a topic, sees the next speaker called and votes in a poll, opens the Log, and reloads       |
| `chair`       | Desktop | Opens the home page and a meeting from it, calls the next speaker, opens Create poll, and advances to the next item |

Each takes place in a meeting midway through a plenary, with a real TC39 agenda, a log, and a queue (`meeting.mjs`). Lighthouse CI can't run user flows, only load single pages, so `run.mjs` runs them, several times each, and has Lighthouse CI check the reports.

Going over any limit fails the check, but some are closer than others:

- **Sizes and requests** hardly vary, between runs or machines, so their limits have only a little room. The one that matters most is our own: what a page has to download before it can draw anything. Only requests to TCQ itself count.
- **Layout shift** hardly varies between runs either, but it does between machines, whose fonts wrap text differently.
- **Times** depend on the machine too, and on what else it is doing, so the best run counts, and their limits, set from CI's own runs, have the most room. An interaction has to become 2 to 3 times as slow to go over one. A page load's are worked out by Lighthouse for a mid-range phone on a slow connection. An interaction's are measured, with the processor slowed down.

Add a step for a new page, or for something that many participants do and that has a lot to load or draw. It then needs limits, without which the check fails.

The flows can't tell you everything:

- The server compresses nothing, as Caddy does that in production, so `caddy.mjs` stands in for it. The real Caddyfile, which `scripts/setup.sh` writes, is never tested here: if it stopped compressing, every page would be about 3 times larger, and this check would still pass.
- Nothing but the app itself can be reached, so avatars never load.
- A page really appears later than the time given. Lighthouse takes scripts of type `module` not to hold it up, though the app draws nothing until they have loaded. Compare these times with each other, and see the size of what is downloaded first for what they miss.

## Notable test files

- `packages/server/src/githubDirectory.test.ts` — tier ordering, ACL (only orgs the searcher belongs to surface), dedup (by ghid and login), tier-3 top-up against `/search/users`, case-insensitive matching against login/name/company, and 401 token-revocation handling. Uses `setFetchForTesting` to install a deterministic stand-in for the module's outbound `fetch` without touching globals.
- `packages/client/src/components/UserCombobox.test.tsx` — the suggestion combobox: 250 ms debounce, free-text fallback (typing a name with no suggestion still commits on Enter), comma-as-commit in the chip variant, dedup against existing tokens, Backspace-to-remove.
- `packages/client/src/sw.test.ts` — the service worker in `public/sw.js`. The worker is served unbundled, so it can't be imported; the test runs its source as a classic script in a `node:vm` context with a fake `ServiceWorkerGlobalScope` as `self`, then dispatches `install` and `notificationclick` events to the listeners it registered.
- `e2e/notifications.spec.ts` — browser notifications. `installNotificationMock` (`e2e/mocks.ts`) replaces only the final display call, both `ServiceWorkerRegistration.showNotification` and the `Notification` constructor, so the real service worker registers and activates, and the spec can assert which path each notification took.
- `e2e/autocomplete.spec.ts` — Playwright spec exercising the agenda-form presenters dropdown end-to-end against the mock-auth seed list.
- `e2e/contrast.spec.ts` — WCAG 2 contrast, in all 4 themes, of controls whose colours are easily got wrong: muted, tinted, or faded ones, and ones drawn differently while hovered, focused, or dragged. Text is held to AA, or to AAA in the high contrast themes, where the spec also measures every piece of text on each page (`expectAllReadable`), as those themes may fade nothing, and checks the outlines that mark what their tints are too faint to. `contrast` (`e2e/contrast.ts`) measures the colours that the browser renders, once any transition has finished, compositing each ancestor's background and opacity. It refuses a border, outline, or focus ring that isn't drawn, so focus a control with `focusFromKeyboard` before measuring its ring. It can't see what an element merely floats above, so a toast or a tip also needs `expectOpaque`. Assert contrast there rather than checking for colour classes in a component test, since jsdom doesn't apply the stylesheet, and a class name says nothing about what is behind the element.
- `packages/client/src/components/submittedForms.test.tsx` — puts every form that sends typed text through the same steps: it keeps the text while the server decides, when the server refuses it, when no answer comes, and when there is no connection, and closes once accepted. The forms that phones have in a sheet go through them there too. Add a row for each new form. The shared hook has its own tests in `packages/client/src/hooks/useSubmission.test.tsx`, and the server's side is the table "answering a message that carries something its sender typed" in `packages/server/src/socket.test.ts`.
- `packages/client/src/components/disconnected.test.tsx` — without a connection, every control that changes the meeting says why it can't be used, and sends nothing. Add a row for each new one; a form that sends typed text has its row in `submittedForms.test.tsx` as well, for its submit button.
- `e2e/log.spec.ts` — among the Log tab's other tests, "Printing the Log" checks what prints. `page.emulateMedia({ media: 'print' })` applies the print styles in every browser, which is enough to see what is hidden and what is clipped, but it doesn't cut the page up. Blank pages show only in a PDF, from `page.pdf()`, which Playwright has for Chromium alone.
- `e2e/unavailable-buttons.spec.ts` — the bubble that says why a button can't be used: the ways to press one, where the bubble is drawn, and what closes it, which depend on a browser's layout, top layer, and focus. It also checks that nothing pressed while the connection is cut happens once it is back. What each button says is asserted in the unit tests of the component that has it, with `expectUnavailable` and `expectExplained` (`packages/client/src/test/availability.ts`).
- `e2e/right-to-left-text.spec.ts` — names and topics in Arabic, among TCQ's own English. It measures where the browser draws them, as jsdom has no layout, and searches the page for any that aren't isolated, on every tab and in the dialogs that name something. Add a step for a new place that shows what people write.
- `e2e/scrollbars.spec.ts` — layouts that a scrollbar could change, as it takes its width from inside whatever it scrolls: the keyboard shortcuts dialog keeps its 2 columns whether or not it scrolls. Playwright tells headless Chromium to draw no scrollbars, and only a whole file can change how its browser is launched, so this file has Chromium draw them, as browsers do on Windows and Linux, and on a Mac with a mouse. Elsewhere, such a change passes unnoticed.
- `e2e/form-layout.spec.ts` — the size of fields, the gaps around their labels and hints and below titles, and the 1 button that each dialog is left by, measured in every kind of dialog and form. It fails if a component makes a dialog that it doesn't list, so add a new one to it.
- `e2e/form-validation.spec.ts` — Playwright spec for interaction-deferred form validation: a required field stays neutral until interaction, shows its invalid state (and `aria-invalid`) only after being left empty, and clears on a valid value. Needs a real browser because jsdom implements neither the `:user-invalid` pseudo-class nor constraint-validation timing; the `useAriaInvalidSync` bridge logic itself is unit-tested in `packages/client/src/hooks/useAriaInvalidSync.test.tsx`.
