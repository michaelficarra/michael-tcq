/**
 * Loads the settings file for the environment, `.env.development`, `.env.test`,
 * or `.env.production`, into `process.env`. Settings already in `process.env`
 * take precedence.
 *
 * Several modules read their settings as they are imported, and a module's
 * imports all run before its own code. So this has to be a module of its own,
 * imported before every other.
 */

import { join } from 'node:path';
import dotenv from 'dotenv';

/** The root of the repository, which holds the settings files and, when built, the client. */
const projectRoot = join(import.meta.dirname, '../../..');

/** Which environment the server runs in: development, unless `NODE_ENV` says otherwise. */
export const environment =
  process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test' ? process.env.NODE_ENV : 'development';

// `quiet` drops dotenv's startup banner, an unstructured stderr line that would
// otherwise sit among the structured entries from `logger.ts`.
dotenv.config({ path: join(projectRoot, `.env.${environment}`), quiet: true });
