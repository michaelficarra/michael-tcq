#!/usr/bin/env node
//
// Simulate a whole meeting, and report anything that anybody in it finds wrong.
// See the README in this folder.

import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { InvalidArgument } from './actionLog.mjs';
import { readLog } from './replay.mjs';
import { Simulation } from './simulation.mjs';

const OPTIONS = {
  seed: { type: 'string' },
  // About 3 days.
  fuel: { type: 'string', default: '5000' },
  'api-participants': { type: 'string', default: '40' },
  'browser-participants': { type: 'string', default: '1' },
  replay: { type: 'string' },
  // For the simulation's own tests: something for the server or a page to get wrong,
  // whether to end the meeting as soon as anybody notices anything, and where to
  // write down what happens.
  fault: { type: 'string' },
  'until-noticed': { type: 'boolean', default: false },
  folder: { type: 'string', default: join(import.meta.dirname, '..', '..', '.data', 'simulations') },
};

/** What to simulate, as the command line says. */
function readArguments() {
  let values;
  try {
    values = parseArgs({ options: OPTIONS }).values;
  } catch (error) {
    throw new InvalidArgument(error.message);
  }
  if (values.replay !== undefined) {
    const given = process.argv.filter((argument) => /^--(seed|fuel|api-|browser-)/.test(argument));
    if (given.length > 0) throw new InvalidArgument(`A replay takes these from its log: ${given.join(', ')}`);
    const { options, ...replay } = readLog(values.replay);
    return { ...options, replay, root: values.folder };
  }
  const number = (name) => {
    if (!/^\d+$/.test(values[name])) throw new InvalidArgument(`--${name} has to be a whole number: ${values[name]}`);
    return Number(values[name]);
  };
  const [apiParticipants, browserParticipants] = [number('api-participants'), number('browser-participants')];
  // Somebody has to create the meeting through the API, and somebody else to talk to.
  if (apiParticipants < 2) throw new InvalidArgument('--api-participants has to be at least 2');
  return {
    seed: values.seed ?? String(randomInt(100_000)),
    fuel: number('fuel'),
    apiParticipants,
    browserParticipants,
    fault: values.fault,
    untilNoticed: values['until-noticed'],
    root: values.folder,
  };
}

let options;
try {
  options = readArguments();
} catch (error) {
  if (!(error instanceof InvalidArgument)) throw error;
  console.error(error.message);
  process.exit(2);
}

const show = (value) => {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

/** The arguments that come to the same point of the same meeting on any computer, and end it soon after. */
const fromSeed = (fuel) => {
  const { seed, apiParticipants, browserParticipants, fault } = options;
  const people = `--api-participants=${apiParticipants} --browser-participants=${browserParticipants}`;
  return `--seed=${seed} --fuel=${Math.max(1, fuel)} ${people}${fault ? ` --fault='${fault}'` : ''}`;
};

const started = performance.now();
const simulation = new Simulation({
  ...options,
  commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim(),
  onProblem({ number, when, what, noticedBy, during, differences, afterReload, action, fuelUsed, folder }) {
    const doing = action ? `action ${action.n}: ${action.who}, ${action.what}` : 'before anybody had done anything';
    console.log(`\n✗ Problem ${number} — ${when} — ${doing}`);
    console.log(`  ${noticedBy}: ${what}`);
    if (during) console.log(`  during ${during.event}${during.by ? ` by ${during.by}` : ''}: ${show(during.payload)}`);
    for (const { path, expected, actual } of differences.slice(0, 4)) {
      console.log(`    ${path}\n      expected ${show(expected)}\n      actual   ${show(actual)}`);
    }
    if (differences.length > 4) console.log(`    and ${differences.length - 4} more`);
    if (afterReload) console.log(`  ${afterReload}`);
    if (!options.replay) console.log(`  again   npm run simulate -- ${fromSeed(fuelUsed)}`);
    console.log(`  replay  npm run simulate -- --replay=${join(simulation.folder, 'actions.jsonl')}`);
    console.log(`  details ${folder}`);
    if (options.untilNoticed) simulation.finish();
  },
});

// The 1st of these ends the meeting as it should end, and the 2nd stops at once.
// Under `npm run`, pressing Ctrl+C once sends 2, as npm passes on the one that it
// gets from the terminal, so those that come together count as 1.
const TOGETHER_MS = 300;
let interruptedAt;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (interruptedAt === undefined) {
      interruptedAt = performance.now();
      console.log('\nEnding the meeting. Again to stop at once.');
      simulation.finish();
    } else if (performance.now() - interruptedAt > TOGETHER_MS) {
      console.error('\nStopped before the meeting had ended');
      process.exit(2);
    }
  });
}

console.log(options.replay ? `Replaying seed ${options.seed}` : `Seed ${options.seed}`);
let exitCode;
try {
  await simulation.run();
  exitCode = simulation.problems.length > 0 ? 1 : 0;
} catch (error) {
  console.error('\nThe simulation had to stop early:', error);
  exitCode = 2;
}
try {
  await simulation.stop();
} catch (error) {
  console.error('\nThe simulation couldn’t be cleared away:', error);
  exitCode = 2;
}
const { actions, routes } = simulation.counts;
const pairs = simulation.races?.tried ?? new Map();
const total = (counts) => [...counts.values()].reduce((sum, count) => sum + count, 0);
console.log(
  `\n${total(actions)} actions, ${simulation.fuelUsed} fuel, ${((performance.now() - started) / 1000).toFixed(1)} s, ` +
    `${simulation.problems.length} problems`,
);
console.log(
  `  ${actions.size} kinds of action, ${routes.size} ways of doing them in a browser, ` +
    `and ${total(pairs)} races between ${pairs.size} pairs of them`,
);
for (const { number, times, what, during } of simulation.problems)
  console.log(`  ${number}. ${times}× ${what}${during?.event ? ` (${during.event})` : ''}`);
if (simulation.skipped?.length > 0) {
  console.log(`Skipped, as what they were about wasn’t there:\n  ${simulation.skipped.join('\n  ')}`);
}
console.log(`Everything that happened is in ${join(simulation.folder, 'actions.jsonl')}`);
process.exit(exitCode);
