#!/usr/bin/env node
//
// Regenerate every README screenshot, and the Help tab's pictures.
//
// Default mode spawns its own isolated server + client on ports
// 3002 / 5175, runs each per-screenshot script in `scripts/screenshots/`
// against it as a child process, then runs `oxipng` over the resulting
// PNGs to compress them losslessly. The isolated server keeps this
// command independent of any `npm run dev` or e2e test session.
//
// Flags:
//   --use-running-server   Skip the spawn and assume dev server is
//                          running on localhost:3000 / 5173. For
//                          fast iteration only; the persistent dev
//                          data store may include prior meetings that
//                          contaminate the meeting lists on
//                          home-page.png. Commit-ready runs must
//                          omit this flag so the harness uses its
//                          isolated fresh-data store.
//   --server-port=<port>   Spawn the server on, or with
//                          --use-running-server find it on, this port
//                          instead of the default.
//   --client-port=<port>   Likewise for the Vite client.
//   --skip-shared-build    Use `packages/shared/dist` as it stands
//                          instead of rebuilding it first. The rebuild
//                          restarts any other dev server running from
//                          this checkout, so skip it to leave that
//                          undisturbed. The existing build must be
//                          current.
//   --filter=<substring>   Only run scripts whose filename contains
//                          the substring (matched against the basename).
//   --skip-compress        Skip the post-step `oxipng` invocation.
//   --dry-run              Run each per-screenshot script's seeding +
//                          rendering paths but skip writing the PNG
//                          and skip oxipng. Designed for CI/test-suite
//                          integration to catch protocol drift without
//                          producing committable artefacts.
//
// Default ports:
//   3000/5173 — dev mode (npm run dev)
//   3001      — Playwright e2e tests
//   3002/5175 — this script (isolated screenshot harness)
//   3003      — Lighthouse (npm run lighthouse)
//
// See scripts/screenshots/README.md for how to add a new screenshot.

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, statSync, existsSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELP_PICTURES_DIR } from './screenshots/lib.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOTS_SCRIPT_DIR = resolve(REPO_ROOT, 'scripts/screenshots');
const SCREENSHOTS_OUTPUT_DIR = resolve(REPO_ROOT, 'docs/screenshots');
// The entry point of `@tcq/shared` that the server and client import.
const SHARED_BUILD_ENTRY = resolve(REPO_ROOT, 'packages/shared/dist/index.js');

// --- Flag parsing ---------------------------------------------------------

const args = process.argv.slice(2);

/** The value of a `--name=value` flag, or null when it is absent. */
function flagValue(name) {
  const arg = args.find((a) => a.startsWith(`${name}=`));
  return arg ? arg.slice(name.length + 1) : null;
}

/**
 * The port a `--name=<port>` flag gives, or `fallback` when the flag is
 * absent. Exits with an error when the value isn't a valid TCP port.
 */
function portFlag(name, fallback) {
  const value = flagValue(name);
  if (value === null) return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`${name} must be a port number from 1 to 65535, not "${value}".`);
    process.exit(1);
  }
  return port;
}

const useRunningServer = args.includes('--use-running-server');
const skipCompress = args.includes('--skip-compress');
const dryRun = args.includes('--dry-run');
const skipSharedBuild = args.includes('--skip-shared-build');
const filter = flagValue('--filter');
// The defaults are `npm run dev`'s ports when reusing it, and otherwise
// the pair reserved for this harness (see "Default ports" above).
const serverPort = portFlag('--server-port', useRunningServer ? 3000 : 3002);
const clientPort = portFlag('--client-port', useRunningServer ? 5173 : 5175);

if (dryRun) {
  console.log('Dry-run mode: no PNGs will be written and oxipng will be skipped.');
}
if (useRunningServer) {
  console.warn(
    'Warning: --use-running-server reuses the persistent dev-mode data store. ' +
      'Prior meetings will appear in home-page.png. Commit only screenshots generated ' +
      'without this flag.',
  );
}

// --- Server lifecycle -----------------------------------------------------

const serverUrl = `http://localhost:${serverPort}`;
const clientUrl = `http://localhost:${clientPort}`;
let runDir = null;
let serverProc = null;

/**
 * Tear down whatever we spawned. Called on normal exit and on signals.
 * Safe to call more than once: each step short-circuits when its target
 * is null/absent.
 */
function cleanup() {
  if (serverProc) {
    try {
      // SIGTERM the entire process group so `concurrently` and its
      // children all stop together. The negative pid sends to the
      // group; we set `detached: true` when spawning so the process
      // group id matches the spawned pid.
      process.kill(-serverProc.pid, 'SIGTERM');
    } catch {
      // Already dead — fine.
    }
    serverProc = null;
  }
  if (runDir) {
    try {
      rmSync(runDir, { recursive: true, force: true });
    } catch {
      // Left in the temporary folder, it does no harm.
    }
    runDir = null;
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

/**
 * Poll the given URL until it returns a 2xx response or the timeout
 * elapses. Used to detect "client is ready to accept connections" the
 * same way `playwright.config.ts`'s `webServer.url` field does.
 */
async function waitForUrl(url, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Connection refused — server still booting.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url} (${timeoutMs} ms)`);
}

/**
 * Resolve to whether anything accepts TCP connections on
 * `localhost:port`, the host the readiness checks fetch. Node tries
 * every address `localhost` resolves to, so a listener on either ::1 or
 * 127.0.0.1 counts.
 */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: 'localhost', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

if (!useRunningServer) {
  // Refuse to start on a port that's already taken. Whatever holds it,
  // such as another worktree's screenshot run or a stale `tsx watch`
  // from a failed one, would answer the readiness checks below in place
  // of the servers spawned here, and every script would then run
  // against it without complaint.
  let portTaken = false;
  for (const [flag, port] of [
    ['--server-port', serverPort],
    ['--client-port', clientPort],
  ]) {
    if (await isPortInUse(port)) {
      console.error(`Port ${port} is already in use. Pick a free one with ${flag}=<port>.`);
      portTaken = true;
    }
  }
  if (portTaken) process.exit(1);

  if (skipSharedBuild && !existsSync(SHARED_BUILD_ENTRY)) {
    console.error('--skip-shared-build needs an existing build. Run `npm run build -w packages/shared` first.');
    process.exit(1);
  }

  // `mkdtempSync` produces a unique directory each invocation, which
  // holds everything this run's servers keep on disk.
  //
  // Always start the screenshot server from a fresh, empty data store.
  // The server's file-based persistence is rooted at `DATA_DIR`, so a
  // fresh dir means zero meetings, zero users, zero log entries from any
  // prior run. Without this, persistent state would bleed across runs
  // (notably into the meeting lists on the home page) and the
  // committed screenshots would drift over time.
  //
  // The Vite client likewise gets its own cache directory, where Vite
  // keeps its pre-bundled dependencies and its lock against a second dev
  // server for the same project. With the shared default, Vite would
  // refuse to start while `npm run dev` is running in this checkout.
  runDir = mkdtempSync(join(tmpdir(), 'tcq-screenshots-'));
  const dataDir = join(runDir, 'data');
  const viteCacheDir = join(runDir, 'vite-cache');

  console.log(`Spawning isolated server on ${serverUrl} and client on ${clientUrl}`);
  console.log(`DATA_DIR=${dataDir} (fresh — no state from prior runs)`);

  // Like `playwright.config.ts`, use mock users, a fresh data store, and
  // ports of our own, though from source rather than from a build, so
  // that iterating on a screenshot is quick. `--strictPort` keeps
  // Vite from drifting to the next free port, which the readiness
  // checks wouldn't follow, and `--kill-others-on-fail` ends the whole
  // group when either side fails to start. `detached: true` puts the
  // spawned bash into its own process group so we can SIGTERM the whole
  // group on cleanup.
  const command = [
    `export NODE_ENV=test DATA_DIR=${dataDir} PORT=${serverPort} K_REVISION=tcq-screenshots-baseline`,
    `TCQ_VITE_CACHE_DIR=${viteCacheDir}`,
    ...(skipSharedBuild ? [] : [`&& npm run build -w packages/shared`]),
    `&& npx concurrently`,
    `--kill-others-on-fail`,
    `-n server,client`,
    `-c blue,green`,
    `"npm run dev -w packages/server"`,
    `"cd packages/client && npx vite --port ${clientPort} --strictPort"`,
  ].join(' ');

  serverProc = spawn('bash', ['-c', command], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    detached: true,
  });

  // If the group exits before or during the polling below, as it does
  // when the shared build fails or Vite finds its port taken, surface
  // the failure rather than waiting out the readiness timeouts.
  serverProc.on('exit', (code, signal) => {
    if (code !== null && code !== 0) {
      console.error(`The shared build or a dev server exited with code ${code}; see its output above.`);
      process.exit(1);
    } else if (signal) {
      // SIGTERM during cleanup — expected.
    }
  });

  console.log(`Waiting for client to come up at ${clientUrl} ...`);
  await waitForUrl(clientUrl, 60_000);
  // Also wait on the server's health endpoint. When the server crashes
  // on startup, `tsx watch` stays alive waiting for a file change, so
  // `concurrently` never sees a failure and the client keeps answering.
  // Without this check we'd happily proceed and every script would fail
  // mysteriously.
  console.log(`Waiting for server health at ${serverUrl} ...`);
  await waitForUrl(`${serverUrl}/api/health`, 60_000);
  console.log('Client and server are ready.');

  // Warm up Vite by fetching the page bundle once before the first
  // screenshot script runs. Without this, the alphabetically-first
  // script (active-poll) hits Vite cold and the meeting-page bundle
  // can take >10s to materialise on the first request — long enough
  // to trip Playwright's default action timeout. Subsequent loads are
  // cached. A bare-meeting GET to a non-existent id is fine: Vite
  // serves the SPA shell either way.
  try {
    await fetch(`${clientUrl}/meeting/warmup`);
  } catch {
    // Best-effort. If the warmup request fails the real scripts will
    // surface the underlying problem.
  }
}

// --- Discover scripts -----------------------------------------------------

const scripts = readdirSync(SCREENSHOTS_SCRIPT_DIR)
  .filter((f) => f.endsWith('.mjs') && f !== 'lib.mjs' && f !== 'seed.mjs')
  .sort();

const selected = filter ? scripts.filter((f) => f.includes(filter)) : scripts;
if (selected.length === 0) {
  console.error(`No scripts matched filter "${filter}". Available:`);
  for (const s of scripts) console.error(`  ${s}`);
  process.exit(1);
}

// --- Run each script ------------------------------------------------------

const results = [];
for (const file of selected) {
  const name = file.replace(/\.mjs$/, '');
  const start = Date.now();
  console.log(`\n→ ${name}`);

  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, [join(SCREENSHOTS_SCRIPT_DIR, file)], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        TCQ_SERVER_URL: serverUrl,
        TCQ_CLIENT_URL: clientUrl,
        // Propagated through to `runScreenshot` in `lib.mjs`; scenarios
        // skip their final page.screenshot when this is set.
        TCQ_SCREENSHOTS_DRY_RUN: dryRun ? '1' : '0',
      },
    });
    child.on('exit', (code) => resolve(code ?? 1));
  });

  const ms = Date.now() - start;
  const outPath = join(SCREENSHOTS_OUTPUT_DIR, `${name}.png`);
  const sizeBytes = !dryRun && code === 0 && existsSync(outPath) ? statSync(outPath).size : null;
  results.push({ name, code, ms, sizeBytes, postSizeBytes: null });
}

// --- Lossless compression -------------------------------------------------

if (!skipCompress && !dryRun && results.some((r) => r.code === 0)) {
  console.log('\nCompressing PNGs with oxipng...');
  try {
    await new Promise((resolveExit, reject) => {
      // -o 4 is a good speed/size tradeoff for screenshots of this scale.
      // --strip safe removes non-critical metadata chunks (tEXt, tIME,
      // etc.) without altering pixels — lossless. The Help tab's pictures
      // are compressed alongside the README's screenshots.
      const pngs = [join(SCREENSHOTS_OUTPUT_DIR, '*.png'), join(HELP_PICTURES_DIR, '*.png')];
      const child = spawn('npx', ['oxipng', '-o', '4', '--strip', 'safe', ...pngs], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        shell: true,
      });
      child.on('exit', (code) => (code === 0 ? resolveExit() : reject(new Error(`oxipng exited with code ${code}`))));
      child.on('error', reject);
    });
    for (const r of results) {
      if (r.code !== 0) continue;
      const outPath = join(SCREENSHOTS_OUTPUT_DIR, `${r.name}.png`);
      if (existsSync(outPath)) r.postSizeBytes = statSync(outPath).size;
    }
  } catch (err) {
    console.error(`oxipng failed: ${err.message}`);
    console.error('Screenshots were still generated; just not compressed.');
  }
}

// --- Summary --------------------------------------------------------------

function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

console.log('\nResults');
console.log('-------');
for (const r of results) {
  const status = r.code === 0 ? 'OK  ' : 'FAIL';
  const sizeLine =
    r.postSizeBytes != null && r.sizeBytes != null
      ? `${fmtBytes(r.sizeBytes)} → ${fmtBytes(r.postSizeBytes)}`
      : r.sizeBytes != null
        ? fmtBytes(r.sizeBytes)
        : '—';
  console.log(`  ${status}  ${r.name.padEnd(24)} ${String(r.ms).padStart(5)} ms   ${sizeLine}`);
}

const failed = results.filter((r) => r.code !== 0);
if (failed.length) {
  console.error(`\n${failed.length} of ${results.length} screenshot script(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} screenshots regenerated successfully.`);

// Force-exit so we don't linger on stdio pipes inherited by the spawned
// server (`concurrently` keeps writing periodic-sync log lines and
// would otherwise hold the event loop open indefinitely). cleanup()
// already runs as the exit handler — it SIGTERMs the server group
// and rms the data dir.
process.exit(0);
