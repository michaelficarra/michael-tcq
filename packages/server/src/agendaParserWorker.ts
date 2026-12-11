/**
 * The worker thread that `parseAgendaInWorker` starts for each document: it
 * parses the agenda it is given and posts back the items.
 */

import { parentPort, workerData } from 'node:worker_threads';
import { parseAgendaMarkdown } from './parseAgenda.js';

parentPort?.postMessage(parseAgendaMarkdown(workerData as string));
