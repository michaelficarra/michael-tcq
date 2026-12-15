/**
 * The empty part of a bar that fills, or that is made up of pieces: an agenda
 * item's progress, a poll option's votes, and a session's capacity. The caller
 * gives it a height. The high contrast themes outline it, as a track faint
 * enough for its fill to stand out on would be lost against the page. So do
 * forced colours, such as those of Windows contrast themes, which replace every
 * background colour with the page's.
 */
export const meterTrack =
  'overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700 ' +
  'contrast-edge contrast-more:bg-white contrast-more:outline-offset-0 contrast-more:dark:bg-stone-900 ' +
  'forced-colors:outline-1 forced-colors:outline-offset-0';

/**
 * The filled part of a bar, or a piece or mark on one, where colours are
 * forced, which leave only the system's own as they are. The caller gives it its
 * colour otherwise.
 */
export const meterFill = 'forced-colors:bg-[CanvasText]';

/** The fill of the part of a meter that is past what it should be, such as an item's estimate. */
// eslint-disable-next-line no-restricted-syntax -- a meter's red, which is brighter in the dark theme than a button's
export const meterOver = 'bg-red-600 dark:bg-red-500';
