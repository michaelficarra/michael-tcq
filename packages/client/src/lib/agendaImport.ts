/**
 * Importing an agenda, which takes 2 steps: the server reads the document, and
 * then, once the chair has chosen from what it found, adds their choice. This
 * works out what the chair is asked in between: which of the entries are on the
 * agenda already, and how to say so.
 */

import { extractTextWithoutLinkAsides, isSession, type AgendaDocumentEntry, type AgendaEntry } from '@tcq/shared';

/** What was read from an agenda document, for a chair to choose from. */
export interface AgendaReading {
  entries: readonly AgendaDocumentEntry[];
  /** Whether the items chosen go into sessions with room for them, rather than at the end of the agenda. */
  slotIntoSessions: boolean;
}

/** Parentheses that promise something, such as "(slides TBD)", which links to it replace later. */
const PROMISE_REGEX = /\([^()]*\b(?:TBA|TBD|to follow)\b[^()]*\)/gi;

/**
 * What tells an entry from others: whether it is a session, and what its name
 * says. TC39's agendas are worked on until the meeting: items gain links, such
 * as "([slides](…))", and their capitals and spacing are tidied. None of that
 * makes an entry a new one.
 */
function identity(session: boolean, name: string): string {
  const words = extractTextWithoutLinkAsides(name).replace(PROMISE_REGEX, '').replace(/\s+/g, ' ').trim();
  return `${session ? 'session' : 'item'}: ${words.toLowerCase()}`;
}

/**
 * Whether each of `entries` is on the agenda already. Each entry of the agenda
 * stands for only 1 of them, as an agenda can have, say, several breaks.
 */
export function alreadyOnAgenda(entries: readonly AgendaDocumentEntry[], agenda: readonly AgendaEntry[]): boolean[] {
  const unmatched = new Map<string, number>();
  for (const entry of agenda) {
    const id = identity(isSession(entry), entry.name);
    unmatched.set(id, (unmatched.get(id) ?? 0) + 1);
  }
  return entries.map((entry) => {
    const id = identity(entry.type === 'session', entry.name);
    const count = unmatched.get(id) ?? 0;
    if (count === 0) return false;
    unmatched.set(id, count - 1);
    return true;
  });
}

/** How many of `entries` are items, and how many sessions, such as "9 items and 1 session", or "1 new item". */
export function countEntries(entries: readonly AgendaDocumentEntry[], adjective = ''): string {
  const sessions = entries.filter(({ type }) => type === 'session').length;
  const count = (n: number, noun: string) => `${n} ${adjective && `${adjective} `}${noun}${n === 1 ? '' : 's'}`;
  return [
    ...(entries.length > sessions ? [count(entries.length - sessions, 'item')] : []),
    ...(sessions > 0 ? [count(sessions, 'session')] : []),
  ].join(' and ');
}

/**
 * What to tell a chair of what was found in a document, given which of it is on
 * the agenda `already`: what is new, and what to make of the rest.
 */
export function importSummary(
  entries: readonly AgendaDocumentEntry[],
  already: readonly boolean[],
): { lead: string; rest: string } {
  const added = entries.filter((_, i) => !already[i]);
  const others = entries.filter((_, i) => already[i]);
  if (others.length === 0) {
    return { lead: `${countEntries(entries)}.`, rest: 'Untick any that you don’t want to add.' };
  }
  if (added.length === 0) return { lead: 'Nothing new.', rest: 'Everything in it is on your agenda already.' };
  return {
    lead: `${countEntries(added, 'new')}.`,
    rest:
      others.length === 1
        ? 'The other one is on your agenda already.'
        : `The other ${countEntries(others).replace(/^1 /, '')} are on your agenda already.`,
  };
}

/** What came of asking the server to do part of an import: its answer, or why there isn't one. */
export type ImportAnswer<T> = { answer: T; error?: undefined } | { answer?: undefined; error: string };

/**
 * Ask the server to do part of an import into a meeting.
 *
 * @param endpoint Which part, as the last segment of its URL.
 * @param noAnswer What to report if the server doesn't answer, which can be
 *   after it has done as it was asked.
 * @param signal Stops waiting, for an answer that nobody wants any more.
 */
export async function requestImport<T>(
  meetingId: string,
  endpoint: 'read-agenda' | 'read-agenda-file' | 'import-agenda',
  body: object,
  { noAnswer, signal }: { noAnswer: string; signal: AbortSignal },
): Promise<ImportAnswer<T>> {
  try {
    const res = await fetch(`/api/meetings/${meetingId}/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const answer = await res.json();
    return res.ok ? { answer } : { error: answer.error || 'Import failed' };
  } catch {
    return { error: noAnswer };
  }
}
