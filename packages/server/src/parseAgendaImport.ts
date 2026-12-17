import { AgendaDocumentSchema, isolate, type AgendaDocumentEntry } from '@tcq/shared';

/** What reading an agenda document gives: its entries, or what is wrong with it. */
export type ParseAgendaImportResult = { ok: true; entries: AgendaDocumentEntry[] } | { ok: false; error: string };

/** How many characters of an entry's name `entryLabel` quotes. */
const NAME_PREVIEW_LENGTH = 40;

/**
 * What to call an entry of an agenda document in saying what is wrong with it:
 * its position, and its name, if it has one, such as “Entry 2 (“Welcome”)”.
 */
export function entryLabel(index: number, name: unknown): string {
  const position = `Entry ${index + 1}`;
  if (typeof name !== 'string' || name.trim() === '') return position;
  const preview = name.length > NAME_PREVIEW_LENGTH ? `${name.slice(0, NAME_PREVIEW_LENGTH)}…` : name;
  return `${position} (“${isolate(preview)}”)`;
}

/** Validate an agenda import document (see `AgendaDocumentSchema`), naming the first entry that is at fault. */
export function parseAgendaDocument(document: unknown): ParseAgendaImportResult {
  const parsed = AgendaDocumentSchema.safeParse(document);
  if (parsed.success) return { ok: true, entries: parsed.data };
  const { message, path } = parsed.error.issues[0];
  const index = path[0];
  if (typeof index !== 'number' || !Array.isArray(document)) return { ok: false, error: message };
  const entry: { name?: unknown } | null = document[index];
  return { ok: false, error: `${entryLabel(index, entry?.name)}: ${message}` };
}

/**
 * Load an agenda JSON document from source text. The file must contain a
 * top-level array of session/topic entries.
 */
export function loadAgendaJson(source: string): ParseAgendaImportResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, error: 'Couldn’t import the file, as it’s empty.' };
  }

  let document: unknown;
  try {
    document = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `Couldn’t read the file as JSON: ${(err as Error).message}.` };
  }

  return parseAgendaDocument(document);
}
