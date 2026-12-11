/**
 * Stopping the server without losing anything.
 *
 * Meetings live in memory and are written to the store every 30 seconds, so
 * a server that stopped at once would lose the latest changes. Every deploy
 * stops it, by way of `docker run`, which passes on the SIGTERM it gets.
 */

import type { Server as SocketIOServer } from 'socket.io';
import { error as logError, info, serialiseError } from './logger.js';
import type { MeetingManager } from './meetings.js';

/**
 * How long saving may take before the server stops regardless. It is under
 * the 10 seconds that Docker waits before killing a container that it is
 * stopping itself, as it does when the VM reboots.
 */
const SAVE_TIME_LIMIT_MS = 8_000;

/** Save every change and then exit, on the first signal to stop. */
export function saveBeforeExit(io: SocketIOServer, meetingManager: MeetingManager): void {
  let stopping = false;
  const stop = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    info('server_stopping', { signal });

    const timer = setTimeout(() => {
      logError('shutdown_save_timed_out', { limitMs: SAVE_TIME_LIMIT_MS });
      process.exit(1);
    }, SAVE_TIME_LIMIT_MS);

    // Closes the HTTP server too. No more changes can arrive, and clients,
    // seeing their connections drop, reconnect until the next server answers.
    void io.close();

    meetingManager
      .flush()
      .then((failures) => {
        for (const { meetingId, error } of failures) {
          logError('shutdown_save_failed', { meetingId, error: serialiseError(error) });
        }
        info('server_stopped', { unsaved: failures.length });
        process.exit(failures.length > 0 ? 1 : 0);
      })
      .finally(() => clearTimeout(timer));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
