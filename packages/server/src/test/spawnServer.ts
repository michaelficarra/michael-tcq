import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/** How long the server may take to start: it compiles its TypeScript as it does, and the computer may be busy. */
const STARTUP_TIMEOUT_MS = 60_000;

/** A copy of the server running in a process of its own, as it runs when deployed. */
export interface SpawnedServer {
  /** Where to reach it, without a trailing slash. Like `port`, it changes as the server restarts, unless it `keepsPort`. */
  readonly url: string;
  readonly port: number;
  /** Where it saves its meetings. */
  meetingsDir: string;
  /** Resolves with the exit code and signal once the running process has stopped. */
  readonly exited: Promise<[number | null, NodeJS.Signals | null]>;
  kill: (signal: NodeJS.Signals) => void;
  /** Stop it as a deploy does, and start it again with the same meetings. */
  restart: () => Promise<void>;
  /** Stop it at once, if it is still running, and delete what it saved. */
  dispose: () => Promise<void>;
}

export interface SpawnServerOptions {
  /** The path of a module for each process to load before the server. */
  preload?: string;
  /**
   * Called with each process as it starts, restarts included. It can then read
   * the process's standard error as well as its log, and send it messages.
   */
  onProcess?: (server: ChildProcess) => void;
  /**
   * Whether each restart listens on the port that the first process was given,
   * as a deploy keeps the server's address, for pages that stay open across it.
   * The restart fails if something else takes the port while the server is down.
   */
  keepsPort?: boolean;
}

/**
 * Start the server from `index.ts` with `env` added to this process's
 * environment, keeping its meetings in a new temporary folder, and wait until
 * it is listening on `127.0.0.1`. The system picks its port as it starts to
 * listen. One picked any sooner could be taken by another test meanwhile, whose
 * server would then answer in place of this one.
 */
export async function spawnServer(
  env: Record<string, string>,
  { preload, onProcess, keepsPort = false }: SpawnServerOptions = {},
): Promise<SpawnedServer> {
  const dir = await mkdtemp(join(tmpdir(), 'tcq-server-'));
  const meetingsDir = join(dir, 'meetings');
  // 0 until the first process says which port the system gave it.
  let port = 0;
  let server: ChildProcess;
  let exited: Promise<[number | null, NodeJS.Signals | null]>;

  const dispose = async () => {
    server.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  };

  /** Start a process, and wait until it says which port it is listening on. */
  const start = async () => {
    const imports = ['tsx', ...(preload === undefined ? [] : [pathToFileURL(preload).href])];
    server = spawn(
      process.execPath,
      [...imports.flatMap((module) => ['--import', module]), join(import.meta.dirname, '..', 'index.ts')],
      {
        env: { ...process.env, PORT: String(keepsPort ? port : 0), DATA_DIR: meetingsDir, ...env },
        stdio: onProcess ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'ignore'],
        serialization: 'advanced',
      },
    );
    exited = once(server, 'exit') as typeof exited;
    onProcess?.(server);
    const logged: string[] = [];
    const listening = new Promise<number>((resolve) => {
      // It goes on reading the log after that, as a server whose log nobody
      // reads comes to a stop once the pipe is full.
      createInterface({ input: server.stdout! }).on('line', (line) => {
        logged.push(line);
        if (line.includes('"server_listening"')) resolve(JSON.parse(line).port);
      });
    });
    const startedOn = await Promise.race([
      listening,
      exited.then(() => null),
      setTimeout(STARTUP_TIMEOUT_MS, null, { ref: false }),
    ]);
    if (startedOn === null) {
      await dispose();
      throw new Error(`The server stopped, or took too long, before it was listening:\n${logged.join('\n')}`);
    }
    port = startedOn;
  };

  await start();
  return {
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    get port() {
      return port;
    },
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
