# Contributing to TCQ

## Prerequisites

- **Node.js** v26 or later
- **npm** v10 or later
- A **GitHub account** (optional — only needed for real OAuth; mock auth works without it)

`package.json` pins exact Node and npm versions for [Volta](https://volta.sh), which switches to them automatically inside the repository. CI runs the same Node release.

## Local Development Setup

### 1. Clone and install

```sh
git clone <repository-url>
cd <repository-name>
npm install
```

### 2. Start the development servers

```sh
npm run dev
```

This starts both the Express API server (port 3000) and the Vite dev server (port 5173) concurrently. Open [http://localhost:5173](http://localhost:5173) in your browser.

The Vite dev server proxies `/api`, `/auth`, and `/socket.io` requests to the Express server, so you should always access the app through port 5173 during development.

**Authentication:** By default, the server runs in mock auth mode, which signs you in as `admin`, an administrator, so you can develop and test without configuring OAuth. You see the login page only after logging out, and its **Enter dev mode** button signs you back in. Click the user in the navigation bar to switch to another mock user. To test with real sign-in, see the next section.

### 3. (Optional) Configure OAuth

To use real GitHub authentication instead of mock auth:

1. Go to [GitHub Developer Settings](https://github.com/settings/developers).
2. Click **New OAuth App**.
3. Fill in:
   - **Application name:** `TCQ (Development)`
   - **Homepage URL:** `http://localhost:5173`
   - **Authorization callback URL:** `http://localhost:3000/auth/github/callback`
4. Click **Register application**.
5. Note the **Client ID** displayed on the app's page.
6. Click **Generate a new client secret** and note it immediately (it is shown only once).
7. Set the credentials in your shell when starting the server, or add them to `.env.development`:
   ```
   GITHUB_CLIENT_ID=your_client_id
   GITHUB_CLIENT_SECRET=your_client_secret
   ```
   `.env.development` is committed, so keep these lines out of your commits. Variables set in the shell take precedence over the file.

Once any provider's credentials are set, the server offers real sign-in with each configured provider; with none set, it uses mock auth. The other providers (ORCID, Discord, Google, and Microsoft) are registered as in step 20 of [DEPLOYMENT.md](DEPLOYMENT.md#20-register-oauth-apps), with a redirect URI of `http://localhost:3000/auth/<provider>/callback`, and configured with the same keys as there. `.env.example` lists every setting the server reads.

### 4. (Optional) Seed a meeting

With the development servers running, populate a meeting with sample TC39 chairs, agenda items, sessions, and queue entries:

```sh
node scripts/seed-meeting.mjs
```

It prints the new meeting's URL.

### 5. (Optional) Use Firestore locally

The file store, which writes meetings to `.data/` (the default `STORE=file`), is enough for most development. To test against Firestore instead, sign in to Application Default Credentials with your own Google account, which the Firestore client picks up automatically:

```sh
gcloud auth application-default login
```

Then set, in your shell or in `.env.development`:

```
STORE=firestore
GOOGLE_CLOUD_PROJECT=<your-project-id>
FIRESTORE_DATABASE_ID=<your-database-id>
```

Don't create a key for the production `tcq-vm` service account for this: it can also read the production secrets, and a key is a long-lived credential that works from anywhere.

## Project Structure

```
packages/
  shared/   — TypeScript types, schemas, and helpers shared between client and server
  server/   — Express + Socket.IO backend
  client/   — React + Vite frontend
e2e/        — Playwright end-to-end tests
scripts/    — seed, screenshot, simulation, Lighthouse, load-test, setup, and deploy scripts
docs/       — PRD, architecture, design, contributing, testing, and deployment docs
```

[ARCHITECTURE.md](ARCHITECTURE.md#repository-structure) describes the layout in more detail.

## Available Scripts

### Root workspace

| Command                | Description                                                   |
| ---------------------- | ------------------------------------------------------------- |
| `npm run dev`          | Start both servers in development mode with hot reload        |
| `npm run build`        | Build all packages for production                             |
| `npm run typecheck`    | Type-check all packages, their tests, and the e2e tests       |
| `npm run lint`         | Lint the whole repository                                     |
| `npm run format`       | Auto-fix formatting with Prettier                             |
| `npm run format:check` | Check formatting without making changes                       |
| `npm test`             | Run all unit and integration tests                            |
| `npm run test:e2e`     | Run Playwright end-to-end tests                               |
| `npm run screenshots`  | Regenerate the README screenshots and the Help tab's pictures |
| `npm run simulate`     | Simulate a meeting, and report anything found wrong           |
| `npm run lighthouse`   | Check how fast the app is, with Lighthouse                    |
| `npm run ci`           | Run all CI checks locally                                     |

### Per-workspace scripts

Lint, typecheck, and test commands can be scoped to a single workspace. The lint rules are in `eslint.config.mjs`, to which the client's own config adds React's:

```sh
npm run typecheck -w packages/shared
npm run lint -w packages/client
npm test -w packages/server
```

Watch mode is available per-workspace:

```sh
npm run test:watch -w packages/server
npm run test:watch -w packages/client
```

The server and client import `@tcq/shared` from its build in `packages/shared/dist`. The root `npm run dev`, `npm test`, and `npm run typecheck` rebuild it first, but per-workspace commands, and a dev server that is already running, use the build as it stands, so after changing `packages/shared`, run `npm run build -w packages/shared` (and restart `npm run dev`).

## Running Tests

For a description of each suite — what it covers and why it exists — see [`TESTING.md`](TESTING.md). This section covers running and debugging them.

### Unit and Integration Tests

Server and client tests use [Vitest](https://vitest.dev/): the server's run in a Node environment, and the client's in jsdom with [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/). `npm test` runs both; the per-workspace scripts above run, or watch, one.

### End-to-End Tests

E2E tests use [Playwright](https://playwright.dev/) and live in the `e2e/` directory. They each align directly with a claim from [`docs/PRD.md`](PRD.md).

#### Setup

Install the Playwright browsers (first time only, or after upgrading `@playwright/test`):

```sh
npx playwright install --with-deps
```

#### Running

```sh
npm run test:e2e
```

This automatically builds TCQ, starts the compiled server, which serves the built client, on a test port (3001), runs all tests, and stops the server afterwards. A fresh temporary data directory is created for each run. Changes to the source made during a run don't affect it, but don't run `npm run build` meanwhile, as that replaces the client that it's testing.

Tests run against **Chromium, Firefox, and WebKit** in parallel.

#### Useful flags

```sh
# Run tests in a single browser only
npm run test:e2e -- --project=chromium

# Run tests matching a pattern
npm run test:e2e -- --grep "Queue"

# Run tests in headed mode (opens a visible browser)
npm run test:e2e -- --headed

# Open the Playwright Inspector for step-by-step debugging
npm run test:e2e -- --debug
```

Each failing test leaves a trace in `test-results/`, with the DOM, network traffic, and console output at every step. Open one with `npx playwright show-trace <path>/trace.zip`. In CI, a failing e2e job uploads its `test-results/` as an artefact, so a failure there can be inspected the same way.

## Checking Performance

CI measures what it costs to load the app and to take part in a meeting, and fails if a change goes over the limits in `scripts/lighthouse/lighthouserc.mjs`. [`TESTING.md`](TESTING.md#lighthouse-how-fast-the-app-is) describes what it measures. To do the same on your machine:

```sh
npm run lighthouse
```

This builds TCQ, serves it on port 3003, and takes about 5 minutes. Its useful flags:

```sh
# Run only the flows whose names contain this
npm run lighthouse -- --filter=participant

# See what slows down as a meeting grows, without checking any limits
npm run lighthouse -- --large-meeting

# Use another port, as when another worktree is using 3003
npm run lighthouse -- --port=3013
```

If it fails, open the flow's report in `.lighthouseci/flows/`, or from the `lighthouse-reports` artefact of the CI run, and compare the step with the same one from `main`. A page that has started to load more code has often gained an import that could be loaded later, as `lib/lazyPage.tsx` and `LazyPollSetup.ts` do. If the cost is worth it, raise the limit in the same commit as the change. The comments in `lighthouserc.mjs` say how far. The sizes don't depend on the machine, but the times do, so those measured on yours may differ from CI's.

## Regenerating Screenshots

The README's "Screenshots" section embeds images from `docs/screenshots/`, and the Help tab's user guide shows pictures of the app from `packages/client/src/assets/help/`. When a UI change shifts what those images show, regenerate them with:

```sh
npm run screenshots
```

The master script (`scripts/regenerate-screenshots.mjs`) spawns an isolated server + client on ports 3002 / 5175, runs each per-screenshot Playwright script in `scripts/screenshots/`, and finishes with a lossless `oxipng` pass. Pass `--filter=<name>` to regenerate a single shot while iterating, or run an individual script standalone against `npm run dev`:

```sh
node scripts/screenshots/queue-chair.mjs
```

See [`scripts/screenshots/README.md`](../scripts/screenshots/README.md) for the full reference: its other flags (choosing ports, leaving a running `npm run dev` undisturbed, and the dry run CI uses), and how to add a new screenshot.

## Keeping the Help Tab Current

The Help tab is TCQ's user guide, which newcomers read in full before their first meeting, so it must describe the app as it is. When you change something the guide describes, update `packages/client/src/components/HelpPanel.tsx` in the same pull request. The guide covers what most users need to know, or would learn after a couple of days of use, so a new feature needs a mention only at that level.

The guide's picture of the Queue tab is a screenshot, generated by `scripts/screenshots/help-pictures.mjs`, with numbered badges that a numbered list below it explains. When you change the now card or the entry buttons, regenerate it with `npm run screenshots -- --filter=help-pictures`, and check that the list still matches the picture.

## SVG Assets

SVG assets live under `packages/client/public/`. An inline Vite plugin in `packages/client/vite.config.ts` runs SVGO over every SVG in the build output at `closeBundle`, so committed source SVGs can stay in whatever form your editor produces — the build pipeline ships the optimised version. Configuration lives in `svgo.config.mjs` at the repo root (`preset-default`, multipass; `viewBox` is preserved by SVGO 4's defaults).

## Validating Changes

Run all CI checks locally before pushing:

```sh
npm run ci
```

This runs `format:check`, `typecheck`, `lint`, and `build` concurrently, then runs `test` and `test:e2e` concurrently once the first group succeeds.
