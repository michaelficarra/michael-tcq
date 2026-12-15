// Reads an action log back, so that a run can be repeated from it, whole or with
// some of its lines deleted.
//
// Each line is something that was done, or that happened to the room. Doing the
// same again at the same time, with chance drawn from the same streams, comes to
// the same. Nothing is chosen afresh, so lines can be deleted without changing
// what the others do.

import { readFileSync } from 'node:fs';
import { InvalidArgument } from './actionLog.mjs';

/** A name that the log gives to something, after the action that made it. */
const NAME = /^#\d+(\.\d+)?$/;

/** Whether `value` still has a name in it that stands for nothing in this run, as what made it has been deleted. */
export function hasUnknownName(value) {
  if (typeof value === 'string') return NAME.test(value);
  return typeof value === 'object' && value !== null && Object.values(value).some(hasUnknownName);
}

/** What a log has: the `options` of its run, the `people` in it, and the `steps` that were taken, in order. */
export function readLog(path) {
  let lines;
  try {
    lines = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  } catch (error) {
    throw new InvalidArgument(`${path} can’t be read as an action log: ${error.message}`);
  }
  const [header, ...rest] = lines;
  if (header?.seed === undefined || !header.people) throw new InvalidArgument(`${path} has no 1st line to start from`);

  // Whatever was done together is 1 step.
  const steps = [];
  for (const line of rest) {
    // What came of carrying on is written after it's done, and is only for reading.
    if (line.isOutcome) continue;
    const last = steps.at(-1);
    if (line.together && last?.[0].together?.join() === line.together.join()) last.push(line);
    else steps.push([line]);
  }
  const { seed, fuel, apiParticipants, browserParticipants, fault, people } = header;
  return { options: { seed, fuel, apiParticipants, browserParticipants, fault }, people, steps };
}
