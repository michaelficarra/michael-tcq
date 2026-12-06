/**
 * Random emoji for newly added poll options, drawn from the Emojibase
 * dataset that the emoji picker also uses.
 */

import emojiData from 'emoji-picker-element-data/en/emojibase/data.json';

/** The fields of an emoji-picker-element-data entry that the pool is built from. */
interface EmojiDataEntry {
  /** The emoji itself, without a skin tone. */
  emoji: string;
  /** Its CLDR short name, e.g. "family: man, woman, boy". */
  annotation: string;
  /** Its Emojibase group, e.g. smileys & emotion or flags. */
  group: number;
  /** Its skin-tone variants, present only on emoji that take a skin tone. */
  skins?: unknown[];
}

/** Emojibase group of the skin tone and hair style modifiers, which aren't emoji in their own right. */
const COMPONENT_GROUP = 2;
/** Emojibase group of the flags. */
const FLAG_GROUP = 9;

/**
 * Annotations of family groupings. Couples and kisses take a skin tone, so
 * the skin-tone check already leaves those out, but families don't.
 */
const FAMILY_RE = /^family(?::|$)/;

/**
 * Emoji left out of random picks because, landing unasked on an option such
 * as "Strongly oppose", they could offend or read as a statement about a
 * group. A chair can still choose any of them from the picker. Each entry
 * must match the dataset's spelling exactly, variation selectors included.
 */
export const RANDOM_EMOJI_EXCLUSIONS: ReadonlySet<string> = new Set([
  // Religion and belief: symbols, places of worship, observances, and talismans.
  ...['✝️', '☦️', '☪️', '🕉️', '✡️', '☸️', '☯️', '🔯', '🪯', '🕎', '🛐'],
  ...['⛪', '🕌', '🛕', '🕍', '⛩️', '🕋', '📿', '🧿', '🪬', '🪔', '🎄'],
  // Gender and sexual identity.
  ...['♀️', '♂️', '⚧️', '🚹', '🚺', '🌈'],
  // National emblems, which, like flags, stand for a particular country.
  ...['🗾', '🗽'],
  // Sexual or suggestive.
  ...['🍆', '🍑', '💦', '👅', '🫦', '💋', '🏩', '🔞', '🩲', '👙'],
  // Insults and crude humour, which would mock whoever chooses the option.
  ...['💩', '🤡', '🤬', '🤮', '😈', '👿'],
  // Violence, weapons, and death.
  ...['🔫', '🗡️', '⚔️', '💣', '🔪', '💀', '☠️', '⚰️', '🪦', '⚱️'],
  // Alcohol, tobacco, and gambling, which many avoid for religious or health reasons.
  ...['🍶', '🍾', '🍷', '🍸', '🍹', '🍺', '🍻', '🥂', '🥃', '🚬', '🎰'],
]);

/**
 * Whether an emoji may be picked at random: neither a flag, a component, an
 * emoji that takes a skin tone, a family, nor one of `RANDOM_EMOJI_EXCLUSIONS`.
 */
function isRandomCandidate(entry: EmojiDataEntry): boolean {
  return (
    entry.group !== COMPONENT_GROUP &&
    entry.group !== FLAG_GROUP &&
    !entry.skins &&
    !FAMILY_RE.test(entry.annotation) &&
    !RANDOM_EMOJI_EXCLUSIONS.has(entry.emoji)
  );
}

/** Every emoji that `randomEmoji` may pick, in Emojibase order. */
export const RANDOM_EMOJI_POOL: readonly string[] = (emojiData as EmojiDataEntry[])
  .filter(isRandomCandidate)
  .map((entry) => entry.emoji);

/**
 * Pick a random emoji from the pool, skipping any in `inUse` so that each
 * option stays visually distinct. A repeat only becomes unavoidable once
 * every emoji in the pool is in use, at which point any of them may be
 * picked.
 */
export function randomEmoji(inUse: ReadonlySet<string>): string {
  const unused = RANDOM_EMOJI_POOL.filter((emoji) => !inUse.has(emoji));
  const candidates = unused.length > 0 ? unused : RANDOM_EMOJI_POOL;
  return candidates[Math.floor(Math.random() * candidates.length)];
}
