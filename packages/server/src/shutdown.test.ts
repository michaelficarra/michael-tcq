import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A port that nothing is listening on. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

// Runs the server itself, as whether a signal reaches the code that saves is
// what matters.
describe('stopping the server', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'saves the latest changes on %s',
    async (signal) => {
      const dir = await mkdtemp(join(tmpdir(), 'tcq-shutdown-'));
      const port = await freePort();
      const url = `http://localhost:${port}`;
      const server = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, 'index.ts')], {
        env: { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: join(dir, 'meetings') },
        stdio: 'ignore',
      });
      const exited = once(server, 'exit');
      try {
        await expect
          .poll(
            () =>
              fetch(`${url}/api/health`).then(
                (r) => r.status,
                () => 0,
              ),
            { timeout: 15_000 },
          )
          .toBe(200);
        const post = (path: string, body: object) =>
          fetch(`${url}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }).then((r) => r.json());
        const { id } = await post('/api/meetings', { chairs: [{ handle: 'admin' }] });
        const source = JSON.stringify([{ type: 'topic', name: 'Added just before the server stopped' }]);
        expect(await post(`/api/meetings/${id}/import-agenda-file`, { source })).toMatchObject({ imported: 1 });

        server.kill(signal);

        expect(await exited).toEqual([0, null]);
        expect(await readFile(join(dir, 'meetings', `${id}.json`), 'utf8')).toContain(
          'Added just before the server stopped',
        );
      } finally {
        server.kill('SIGKILL');
        await rm(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
