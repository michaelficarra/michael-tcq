import { describe, it, expect } from 'vitest';
import { AgendaParseError, parseAgendaInWorker } from './agendaParser.js';
import { parseAgendaMarkdown } from './parseAgenda.js';

const AGENDA = ['## Agenda Items', '', '1. Opening (5m, Alice)', '2. Closing (10m)'].join('\n');

/** Over 20 seconds of work for the parser: at each bracket, it looks back through all before it. */
const SLOW = ']'.repeat(64 * 1024);

describe('parseAgendaInWorker', () => {
  it('parses as parseAgendaMarkdown does', async () => {
    expect(await parseAgendaInWorker(AGENDA)).toEqual(parseAgendaMarkdown(AGENDA));
  });

  it('gives up on a document that takes too long, leaving the server free meanwhile', async () => {
    let ticks = 0;
    const ticking = setInterval(() => ticks++, 10);
    try {
      await expect(parseAgendaInWorker(SLOW, { timeLimitMs: 1000 })).rejects.toEqual(
        new AgendaParseError('Couldn’t read the agenda, as it took too long.'),
      );
    } finally {
      clearInterval(ticking);
    }
    // Parsing on this thread would have left no time for a single tick.
    expect(ticks).toBeGreaterThan(10);
  });

  it('refuses a document that the parser fails on', async () => {
    await expect(parseAgendaInWorker('>'.repeat(20_000))).rejects.toEqual(
      new AgendaParseError('Couldn’t read that as an agenda.'),
    );
  });

  it('parses one document at a time, carrying on after a failure', async () => {
    const slow = parseAgendaInWorker(SLOW, { timeLimitMs: 500 });
    const settled: string[] = [];
    await Promise.all([
      slow.catch(() => settled.push('slow')),
      parseAgendaInWorker(AGENDA).then(() => settled.push('quick')),
    ]);
    expect(settled).toEqual(['slow', 'quick']);
  });
});
