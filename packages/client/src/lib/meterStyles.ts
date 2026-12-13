/**
 * The empty part of a bar that fills, or that is made up of pieces: an agenda
 * item's progress, a poll option's votes, and a session's capacity. The caller
 * gives it a height. The high contrast themes outline it, as a track faint
 * enough for its fill to stand out on would be lost against the page.
 */
export const meterTrack =
  'overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700 ' +
  'contrast-edge contrast-more:bg-white contrast-more:outline-offset-0 contrast-more:dark:bg-stone-900';
