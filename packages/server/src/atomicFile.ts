import { randomBytes } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';

/**
 * Write `value` to a file as JSON, replacing what's there all at once. It's
 * written to a temporary file beside it, then renamed into place, and a rename
 * is atomic within a file system. So if the server stops partway through, or
 * something reads the file meanwhile, the file is complete, whether old or new.
 */
export async function writeJsonAtomically(path: string, value: unknown): Promise<void> {
  // A random name, so that saves which overlap (e.g. parallel e2e workers
  // sharing the same data directory) don't write to each other's temporary
  // file. The last to be renamed wins.
  const temporaryPath = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(value, null, 2), 'utf-8');
    await rename(temporaryPath, path);
  } catch (err) {
    await unlink(temporaryPath).catch(() => {});
    throw err;
  }
}
