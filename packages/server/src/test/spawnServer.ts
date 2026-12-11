import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

/** How long the server may take to start: it compiles its TypeScript as it does. */
const STARTUP_TIMEOUT_MS = 15_000;

/** A port that nothing is listening on. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** A copy of the server running in a process of its own, as it runs when deployed. */
export interface SpawnedServer {
  /** Where to reach it, without a trailing slash. */
  url: string;
  port: number;
  /** Where it saves its meetings. */
  meetingsDir: string;
  /** Resolves with the exit code and signal once the running process has stopped. */
  readonly exited: Promise<[number | null, NodeJS.Signals | null]>;
  kill: (signal: NodeJS.Signals) => void;
  /** Stop it as a deploy does, and start it again on the same port, with the same meetings. */
  restart: () => Promise<void>;
  /** Stop it at once, if it is still running, and delete what it saved. */
  dispose: () => Promise<void>;
}

/**
 * Start the server from `index.ts` with `env` added to this process's
 * environment, keeping its meetings in a new temporary folder, and wait until
 * it answers on `127.0.0.1`.
 */
export async function spawnServer(env: Record<string, string>): Promise<SpawnedServer> {
  const dir = await mkdtemp(join(tmpdir(), 'tcq-server-'));
  const meetingsDir = join(dir, 'meetings');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let server: ChildProcess;
  let exited: Promise<[number | null, NodeJS.Signals | null]>;

  const dispose = async () => {
    server.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  };

  /** Start a process, and wait until it answers. */
  const start = async () => {
    server = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '..', 'index.ts')], {
      env: { ...process.env, PORT: String(port), DATA_DIR: meetingsDir, ...env },
      stdio: 'ignore',
    });
    exited = once(server, 'exit') as typeof exited;
    // A plain loop rather than `expect.poll`, so that this also works in `beforeAll`.
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (
      (await fetch(`${url}/api/health`).then(
        (r) => r.status,
        () => 0,
      )) !== 200
    ) {
      if (Date.now() > deadline) {
        await dispose();
        throw new Error(`The server did not start within ${STARTUP_TIMEOUT_MS / 1000} seconds`);
      }
      await setTimeout(100);
    }
  };

  await start();
  return {
    url,
    port,
    meetingsDir,
    get exited() {
      return exited;
    },
    kill: (signal) => server.kill(signal),
    restart: async () => {
      server.kill('SIGTERM');
      await exited;
      await start();
    },
    dispose,
  };
}
