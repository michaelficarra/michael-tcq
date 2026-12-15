import type { CurrentContext } from '@tcq/shared';

/**
 * When the current speaker's timer started, for the now card (`NowCard`) and
 * the strips that stand in for it (`NowStrip`). This is when they took the
 * floor, which isn't always when the latest turn in the log began: a speaker
 * whose turn was cut short by a Next speaker since undone is logged as
 * starting another.
 *
 * An EOM entry's turn gets no speaker timer. The log records how long it took,
 * but nobody is speaking to be timed: a chair reads the entry out for its
 * author.
 */
export function speakerTimerStart({ speaker }: CurrentContext): string | undefined {
  if (!speaker || speaker.eom) return undefined;
  return speaker.startTime;
}
