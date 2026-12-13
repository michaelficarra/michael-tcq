import { readFile, readdir, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { LogEntry, MeetingState } from '@tcq/shared';
import { writeJsonAtomically } from './atomicFile.js';
import type { MeetingStore } from './store.js';

/**
 * Filesystem-backed meeting store for local development.
 *
 * Each meeting is stored as a JSON file in the configured directory
 * (e.g. `.data/meetings/bright-pine.json`). Each meeting's log is
 * stored alongside it as `bright-pine.log.json` — a separate file so
 * the realtime meeting state stays small and log appends don't have to
 * rewrite the whole meeting document. This makes meeting state easy to
 * inspect during development.
 */
export class FileMeetingStore implements MeetingStore {
  private dir: string;

  /** Settles once every change to a log so far has finished, whether or not it succeeded. */
  private logAppends: Promise<void> = Promise.resolve();

  /** When each log entry was first to be saved, by its id, as a count of those before it. Entries from before a restart have none. */
  private logOrder = new Map<string, number>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** Ensure the storage directory exists. */
  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  async save(meeting: MeetingState): Promise<void> {
    await writeJsonAtomically(join(this.dir, `${meeting.id}.json`), meeting);
  }

  async load(meetingId: string): Promise<MeetingState | null> {
    const filePath = join(this.dir, `${meetingId}.json`);
    try {
      const data = await readFile(filePath, 'utf-8');
      return JSON.parse(data) as MeetingState;
    } catch (err: unknown) {
      // File doesn't exist — not an error, just no meeting found
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async loadAll(): Promise<MeetingState[]> {
    try {
      const files = await readdir(this.dir);
      const meetings: MeetingState[] = [];

      for (const file of files) {
        // Only main meeting documents — skip the parallel `.log.json`
        // files (which are loaded by `loadLog`).
        if (!file.endsWith('.json')) continue;
        if (file.endsWith('.log.json')) continue;
        const data = await readFile(join(this.dir, file), 'utf-8');
        meetings.push(JSON.parse(data) as MeetingState);
      }

      return meetings;
    } catch (err: unknown) {
      // Directory doesn't exist yet — no meetings to load
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  async remove(meetingId: string): Promise<void> {
    // A change still under way would write the log file back.
    await this.logAppends;
    const filePath = join(this.dir, `${meetingId}.json`);
    const logPath = join(this.dir, `${meetingId}.log.json`);
    for (const path of [filePath, logPath]) {
      try {
        await unlink(path);
      } catch (err: unknown) {
        // Ignore if file doesn't exist
        if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw err;
      }
    }
  }

  async appendLog(meetingId: string, entry: LogEntry): Promise<void> {
    // Read-modify-write the whole log file. Acceptable for local dev
    // where meetings have at most a few hundred entries; production
    // uses Firestore subcollection writes which are O(1) per append.
    // Appends take turns, as overlapping ones would overwrite each other.
    const { logOrder } = this;
    if (!logOrder.has(entry.id)) logOrder.set(entry.id, logOrder.size);
    const orderOf = ({ id }: LogEntry) => logOrder.get(id) ?? -1;
    const appended = this.logAppends.then(async () => {
      const log = [...(await this.loadLog(meetingId)), entry];
      log.sort((a, b) => orderOf(a) - orderOf(b));
      await writeJsonAtomically(join(this.dir, `${meetingId}.log.json`), log);
    });
    this.logAppends = appended.catch(() => {});
    return appended;
  }

  async loadLog(meetingId: string): Promise<LogEntry[]> {
    const logPath = join(this.dir, `${meetingId}.log.json`);
    try {
      const data = await readFile(logPath, 'utf-8');
      return JSON.parse(data) as LogEntry[];
    } catch (err: unknown) {
      if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }
}
