import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnServer } from './test/spawnServer.js';

// Runs the server itself, as whether a signal reaches the code that saves is
// what matters.
describe('stopping the server', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'saves the latest changes on %s',
    async (signal) => {
      const server = await spawnServer({ NODE_ENV: 'test' });
      try {
        const post = (path: string, body: object) =>
          fetch(`${server.url}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }).then((r) => r.json());
        const { id } = await post('/api/meetings', { chairs: [{ handle: 'admin' }] });
        const source = JSON.stringify([{ type: 'topic', name: 'Added just before the server stopped' }]);
        expect(await post(`/api/meetings/${id}/import-agenda-file`, { source })).toMatchObject({ imported: 1 });

        server.kill(signal);

        expect(await server.exited).toEqual([0, null]);
        expect(await readFile(join(server.meetingsDir, `${id}.json`), 'utf8')).toContain(
          'Added just before the server stopped',
        );
      } finally {
        await server.dispose();
      }
    },
    30_000,
  );
});
