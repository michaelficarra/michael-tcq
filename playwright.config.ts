import { defineConfig } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const PORT = 3001;

// Create a fresh temp directory for file-based persistence.
// mkdtempSync runs once when the config is loaded — before any tests start.
const dataDir = mkdtempSync(join(tmpdir(), 'tcq-test-'));

// Clean up the temp directory on exit, even if tests are aborted.
function cleanup() {
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Left in the temporary folder, it does no harm.
  }
}
process.on('exit', cleanup);
process.on('SIGINT', () => {
  cleanup();
  process.exit(130);
});
process.on('SIGTERM', () => {
  cleanup();
  process.exit(143);
});

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // GitHub's runners have 4 cores, of which Playwright would use half. The
  // tests spend much of their time waiting on the server and the browser, so a
  // third worker shortens each job. Locally, the default suits the machine.
  workers: process.env.CI ? 3 : undefined,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    // A failing test leaves its trace in `test-results/`, which CI uploads
    // from a failing e2e job (see `.github/workflows/ci.yml`).
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
    {
      name: 'firefox',
      use: { browserName: 'firefox' },
    },
    {
      name: 'webkit',
      use: { browserName: 'webkit' },
    },
  ],
  // The tests use what would be deployed: the compiled server, which serves the
  // built client. Vite's dev server would compile each page as a test first
  // opens it, which can take longer than tests wait for anything.
  webServer: {
    command: [
      `npm run build`,
      // K_REVISION is set so that the server reports a revision on the
      // `server:revision` WebSocket event, as a deployed one does, which
      // e2e/version-update.spec.ts relies on.
      `&& NODE_ENV=test DATA_DIR=${dataDir} PORT=${PORT} K_REVISION=tcq-test-baseline`,
      `node packages/server/dist/index.js`,
    ].join(' '),
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
