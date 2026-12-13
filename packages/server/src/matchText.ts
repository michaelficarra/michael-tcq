/**
 * Normalise a string for matching what someone types against a name:
 * NFD-decompose, strip diacritics, lowercase, then drop whitespace. Applied to
 * both sides of every comparison so that "José Pérez", "Jose Perez", and
 * "joseperez" all collapse to the same key.
 *
 * The diacritic step uses Unicode Normalization Form D (UAX #15) to
 * split precomposed letters like "é" into "e" + combining acute, then
 * strips characters with the Unicode `Diacritic` binary property
 * (UAX #44). UTS #10 §11 ("Searching and Matching") describes the
 * theoretically correct mechanism — primary-strength UCA comparison
 * via `Intl.Collator({ sensitivity: 'base' })` — but ECMAScript
 * exposes no UCA-aware substring search (no `usearch`), so it is
 * unusable for finding part of a name. NFD plus `\p{Diacritic}` is the
 * closest standards-grounded approximation that yields a plain string to
 * search in.
 *
 * Known limits: doesn't apply locale-specific equivalences like ß↔ss,
 * Æ↔AE, or Turkish ı↔i — those would need full collation tailoring.
 */
export function normaliseForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, '');
}
