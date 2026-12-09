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

**Authentication:** By default, the server runs in mock auth mode — the authentication button automatically logs you into an administator account so you can develop and test without configuring GitHub OAuth. Click the user in the top right to change the mocked user. To test with real GitHub authentication, see the section below.

### 3. (Optional) Configure GitHub OAuth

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
7. Add the credentials to `.env.development`:
   ```
   GITHUB_CLIENT_ID=your_client_id
   GITHUB_CLIENT_SECRET=your_client_secret
   ```

When `GITHUB_CLIENT_ID` is set, the server uses real GitHub OAuth. When it's not set, mock auth is used automatically.

## Project Structure

```
packages/
  shared/   — TypeScript types and constants shared between client and server
  server/   — Express + Socket.IO backend
  client/   — React + Vite frontend
e2e/        — Playwright end-to-end tests
```

## Available Scripts

### Root workspace

| Command                | Description                                            |
| ---------------------- | ------------------------------------------------------ |
| `npm run dev`          | Start both servers in development mode with hot reload |
| `npm run build`        | Build all packages for production                      |
| `npm run typecheck`    | Type-check all packages                                |
| `npm run lint`         | Lint server and client                                 |
| `npm run format`       | Auto-fix formatting with Prettier                      |
| `npm run format:check` | Check formatting without making changes                |
| `npm test`             | Run all unit and integration tests                     |
| `npm run test:e2e`     | Run Playwright end-to-end tests                        |
| `npm run screenshots`  | Regenerate the README screenshots                      |
| `npm run ci`           | Run all CI checks locally                              |

### Per-workspace scripts

Lint, typecheck, and test commands can be scoped to a single workspace:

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

## Unit and Integration Tests

For a description of each suite — what it covers and why it exists — see [`TESTING.md`](TESTING.md). The rest of this section focuses on running and debugging the tests.

Tests use [Vitest](https://vitest.dev/).

Run server and client tests together:

```sh
npm test
```

### Server Tests

**Server tests** (`packages/server/`) run in a Node environment.

```sh
npm test -w packages/server
```

Watch mode (re-runs on file changes)

```sh
npm run test:watch -w packages/server
```

### Client Tests

**Client tests** (`packages/client/`) run in a jsdom environment using [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/).

```sh
npm test -w packages/client
```

Watch mode (re-runs on file changes)

```sh
npm run test:watch -w packages/client
```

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

This automatically builds the shared package, starts the server and client on test ports (3001 and 5174), runs all tests, and tears everything down afterwards. A fresh temporary data directory is created for each run.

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

## Regenerating README Screenshots

The README's "Screenshots" section embeds images from `docs/screenshots/`. When a UI change shifts what those screenshots show, regenerate them with:

```sh
npm run screenshots
```

The master script (`scripts/regenerate-screenshots.mjs`) spawns an isolated server + client on ports 3002 / 5175, runs each per-screenshot Playwright script in `scripts/screenshots/`, and finishes with a lossless `oxipng` pass. Pass `--filter=<name>` to regenerate a single shot while iterating, or `--dry-run` to validate seeding + rendering without writing PNGs (this is what CI runs in the `screenshots-dry-run` job). If something else holds those ports, pick others with `--server-port` / `--client-port`. The harness can run alongside `npm run dev` or an e2e run from the same checkout, but its rebuild of `packages/shared` restarts their servers; pass `--skip-shared-build` to reuse the existing build instead. Run an individual script standalone against `npm run dev`:

```sh
node scripts/screenshots/queue-chair.mjs
```

See [`scripts/screenshots/README.md`](../scripts/screenshots/README.md) for the full reference, including how to add a new screenshot.

## SVG Assets

SVG assets live under `packages/client/public/`. An inline Vite plugin in `packages/client/vite.config.ts` runs SVGO over every SVG in the build output at `closeBundle`, so committed source SVGs can stay in whatever form your editor produces — the build pipeline ships the optimised version. Configuration lives in `svgo.config.mjs` at the repo root (`preset-default`, multipass; `viewBox` is preserved by SVGO 4's defaults).

## Validating Changes

Run all CI checks locally before pushing:

```sh
npm run ci
```

This runs `format:check`, `typecheck`, `lint`, and `build` concurrently, then runs `test` and `test:e2e` concurrently once the first group succeeds.
