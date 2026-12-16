/**
 * Parses imported agendas on a thread of their own, with a time limit.
 *
 * The document at a URL is whatever its author likes, and some take the
 * markdown parser time proportional to the square of their length: 128 KB of
 * `]` takes over a minute. On the main thread, that would stop the whole
 * server, and nothing there could interrupt it. A worker thread can be
 * stopped, so a document that is too slow costs only itself.
 */

import { Worker } from 'node:worker_threads';
import type { ParsedAgendaItem } from './parseAgenda.js';

/**
 * How long a document may take to parse. Real agendas take under 0.1 seconds,
 * but starting the worker can take longer than that on a small VM.
 */
const PARSE_TIME_LIMIT_MS = 10_000;

/** The most memory a document's parse may use, so that it can't exhaust the VM's. */
const PARSE_MEMORY_LIMIT_MB = 256;

/** An agenda couldn't be parsed within the limits. The message is for the importing chair. */
export class AgendaParseError extends Error {}

// In development and tests, this file runs from its TypeScript source, whose
// worker needs the same loader. Neither applies to the compiled server.
const runsFromSource = import.meta.url.endsWith('.ts');
const WORKER_URL = new URL(runsFromSource ? './agendaParserWorker.ts' : './agendaParserWorker.js', import.meta.url);
const WORKER_EXEC_ARGV = runsFromSource ? ['--import', 'tsx'] : [];

/** Settles once every parse asked for so far has finished. */
let previousParse: Promise<unknown> = Promise.resolve();

/**
 * Parse a markdown agenda as `parseAgendaMarkdown` does, on a worker thread.
 * Rejects with an `AgendaParseError` if that fails or takes too long.
 *
 * Documents are parsed one at a time, so that however many arrive together,
 * they use one core and leave the server another.
 */
export function parseAgendaInWorker(
  markdown: string,
  { timeLimitMs = PARSE_TIME_LIMIT_MS }: { timeLimitMs?: number } = {},
): Promise<ParsedAgendaItem[]> {
  const parse = previousParse.then(() => runWorker(markdown, timeLimitMs));
  previousParse = parse.catch(() => {});
  return parse;
}

function runWorker(markdown: string, timeLimitMs: number): Promise<ParsedAgendaItem[]> {
  const worker = new Worker(WORKER_URL, {
    workerData: markdown,
    execArgv: WORKER_EXEC_ARGV,
    resourceLimits: { maxOldGenerationSizeMb: PARSE_MEMORY_LIMIT_MB },
  });
  return new Promise<ParsedAgendaItem[]>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new AgendaParseError('Couldn’t read the agenda, as it took too long.')),
      timeLimitMs,
    );
    worker.once('message', resolve);
    // The parser threw, or ran out of stack or memory.
    const failed = () => reject(new AgendaParseError('Couldn’t read that as an agenda.'));
    worker.once('error', failed);
    worker.once('exit', () => {
      clearTimeout(timer);
      failed();
    });
  }).finally(() => worker.terminate());
}
