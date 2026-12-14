import { AgendaDocumentSchema, type AgendaDocumentEntry } from '@tcq/shared';

/** What reading an agenda document gives: its entries, or what is wrong with it. */
export type ParseAgendaImportResult = { ok: true; entries: AgendaDocumentEntry[] } | { ok: false; error: string };

/** Validate an agenda import document (see `AgendaDocumentSchema`). */
export function parseAgendaDocument(document: unknown): ParseAgendaImportResult {
  const parsed = AgendaDocumentSchema.safeParse(document);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid agenda file' };
  }
  return { ok: true, entries: parsed.data };
}

/**
 * Load an agenda JSON document from source text. The file must contain a
 * top-level array of session/topic entries.
 */
export function loadAgendaJson(source: string): ParseAgendaImportResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { ok: false, error: 'File is empty' };
  }

  let document: unknown;
  try {
    document = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${(err as Error).message}` };
  }

  return parseAgendaDocument(document);
}
