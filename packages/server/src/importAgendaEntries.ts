import { setImmediate as nextTurn } from 'node:timers/promises';
import type { DirectorySuggestion, MeetingState, User } from '@tcq/shared';
import {
  placeholderUser,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_PRESENTERS_PER_ITEM,
  MAX_SESSION_NAME_LENGTH,
  MAX_USER_HANDLE_LENGTH,
} from '@tcq/shared';
import { providerById } from './auth/registry.js';
import { MAX_MEETING_USERS, type MeetingManager } from './meetings.js';
import type { ParsedAgendaImportEntry } from './parseAgendaImport.js';
import type { Searcher } from './auth/provider.js';

/**
 * Turn resolved directory hits into `User` objects for agenda items. Names
 * missing from `resolvedPresenters` (0 or 2+ directory matches) become
 * placeholder users recording the free-text name.
 */
export function mapImportedPresenters(names: string[], resolvedPresenters: Map<string, DirectorySuggestion>): User[] {
  return names.map((name) => {
    const hit = resolvedPresenters.get(name.trim().toLowerCase());
    return hit ? hit.user : placeholderUser(name);
  });
}

/** How many presenters `resolveImportedPresenters` looks up before letting other work run. */
const LOOKUPS_PER_TURN = 50;

/** How many characters of an entry's name `importLimitError` quotes. */
const NAME_PREVIEW_LENGTH = 40;

/**
 * Why a parsed import breaks one of the limits the socket schemas apply to
 * agenda items and sessions added by hand, naming the first offending
 * entry by its position in the document, or null if none does. Imports
 * bypass those schemas, so both import routes check this before adding
 * anything.
 */
export function importLimitError(entries: ParsedAgendaImportEntry[]): string | null {
  for (const [index, entry] of entries.entries()) {
    const preview =
      entry.name.length > NAME_PREVIEW_LENGTH ? `${entry.name.slice(0, NAME_PREVIEW_LENGTH)}…` : entry.name;
    const which = `Entry ${index + 1} (“${preview}”)`;
    const maxName = entry.kind === 'session' ? MAX_SESSION_NAME_LENGTH : MAX_AGENDA_ITEM_NAME_LENGTH;
    if (entry.name.length > maxName) {
      return `${which} has a name longer than ${maxName.toLocaleString('en-US')} characters`;
    }
    const minutes = entry.kind === 'session' ? entry.capacity : (entry.duration ?? 0);
    if (minutes > MAX_AGENDA_MINUTES) {
      return `${which} is longer than ${MAX_AGENDA_MINUTES.toLocaleString('en-US')} minutes`;
    }
    if (entry.kind !== 'item') continue;
    if (entry.presenters.length > MAX_PRESENTERS_PER_ITEM) {
      return `${which} has more than ${MAX_PRESENTERS_PER_ITEM} presenters`;
    }
    if (entry.presenters.some((name) => name.length > MAX_USER_HANDLE_LENGTH)) {
      return `${which} has a presenter name longer than ${MAX_USER_HANDLE_LENGTH} characters`;
    }
  }
  return null;
}

/** The different presenter names in an import, as `resolveImportedPresenters` tells them apart. */
function presenterNames(entries: ParsedAgendaImportEntry[]): Set<string> {
  const names = entries.flatMap((entry) => (entry.kind === 'item' ? entry.presenters : []));
  return new Set(names.map((name) => name.trim().toLowerCase()));
}

/**
 * Whether an import names more presenters than a meeting has room for people.
 * Both import routes check this before looking anyone up, as each lookup
 * searches the importer's whole directory. Several names can turn out to be
 * one person, so the exact check, `capacityError`, still has to follow.
 */
export function namesTooManyPresenters(entries: ParsedAgendaImportEntry[]): boolean {
  return presenterNames(entries).size > MAX_MEETING_USERS;
}

/**
 * Roughly how many bytes `entries` will add to a meeting's serialised
 * state: their own JSON plus an allowance per entry for the ids, keys, and
 * user records the agenda adds around them. Used against the meeting's
 * size budget, which leaves room for estimates like this to fall short.
 */
export function estimateImportBytes(entries: ParsedAgendaImportEntry[]): number {
  const PER_ENTRY_OVERHEAD_BYTES = 200;
  return Buffer.byteLength(JSON.stringify(entries)) + entries.length * PER_ENTRY_OVERHEAD_BYTES;
}

/**
 * The users an import will record in the meeting, for its capacity check:
 * the presenters each item will be given once `resolvedPresenters` is
 * applied.
 */
export function importedUsers(
  entries: ParsedAgendaImportEntry[],
  resolvedPresenters: Map<string, DirectorySuggestion>,
): User[] {
  return entries.flatMap((entry) =>
    entry.kind === 'item' ? mapImportedPresenters(entry.presenters, resolvedPresenters) : [],
  );
}

/**
 * Resolve unique presenter names through the importer's provider directory,
 * dispatched via the same `providerById` path as the autocomplete handler
 * so import resolution matches what the dropdown would show for the same
 * searcher (enabled-agnostic, so the GitHub seed directory still answers in
 * mock-auth mode). A provider with no directory resolves nothing and every
 * presenter falls through to a placeholder at {@link mapImportedPresenters}
 * time.
 *
 * Make sure the importer's org directory is in cache before resolving.
 * `warmDirectory` is fire-and-forget at OAuth login, and the org-members
 * cache is in-process only — so a restarted instance, a login from this
 * morning paired with an import this afternoon (cache TTL elapsed), or
 * simply an import seconds after first login can all leave tier 2 empty
 * when resolution runs. Awaiting here guarantees tier 2 is populated and
 * matches what the autocomplete dropdown would see. The helper coalesces
 * concurrent refreshes and is a no-op in mock-auth mode (no access token),
 * so this is cheap when the cache is already warm.
 *
 * Resolution uses the local directory only (tier 1 + tier 2 — meeting users
 * and the importer's org members; global search is intentionally skipped).
 * When a name yields exactly one match, the imported item is bound to that
 * real user; otherwise (0 or 2+ matches) {@link mapImportedPresenters} keeps
 * free-text placeholder behaviour. Resolution is per-name, so presenters
 * within a single item can be a mix of resolved and placeholder entries.
 * Names appearing across multiple entries are resolved once.
 *
 * Each lookup searches the whole directory, so other work gets a turn after
 * every `LOOKUPS_PER_TURN` of them.
 */
export async function resolveImportedPresenters(
  importer: Searcher,
  meeting: MeetingState,
  entries: ParsedAgendaImportEntry[],
): Promise<Map<string, DirectorySuggestion>> {
  const directory = providerById(importer.user.provider)?.directory;
  await directory?.warmDirectory(importer);

  const resolved = new Map<string, DirectorySuggestion>();
  const seenKeys = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'item') continue;
    for (const raw of entry.presenters) {
      const dedupKey = raw.trim().toLowerCase();
      if (dedupKey.length === 0 || seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
      const hit = directory?.resolvePresenterFromDirectory(importer, raw, meeting) ?? null;
      if (hit) resolved.set(dedupKey, hit);
      if (seenKeys.size % LOOKUPS_PER_TURN === 0) await nextTurn();
    }
  }
  return resolved;
}

/**
 * Append parsed import entries to a meeting's agenda. Sessions and topics
 * are added in document order — the import document is flat, so entries land
 * in exactly the order they appear.
 *
 * Items with no parsed presenters are created with an empty presenter list;
 * the chair can edit one in afterwards if desired.
 */
export function applyImportedAgendaEntries(
  meetingManager: MeetingManager,
  meetingId: string,
  entries: ParsedAgendaImportEntry[],
  resolvedPresenters: Map<string, DirectorySuggestion>,
): { sessions: number; items: number } {
  let sessions = 0;
  let items = 0;

  for (const entry of entries) {
    if (entry.kind === 'session') {
      meetingManager.addSession(meetingId, entry.name, entry.capacity);
      sessions += 1;
      continue;
    }

    const presenters = mapImportedPresenters(entry.presenters, resolvedPresenters);
    meetingManager.addAgendaItem(meetingId, entry.name, presenters, entry.duration);
    items += 1;
  }

  return { sessions, items };
}
