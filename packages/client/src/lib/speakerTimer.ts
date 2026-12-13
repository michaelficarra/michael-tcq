import type { CurrentContext } from '@tcq/shared';

/**
 * When the current speaker's timer started, for the now card (`NowCard`) and
 * the strips that stand in for it (`NowStrip`): the start of the topic
 * group's latest turn while that turn is still open (its `duration` is set
 * once the next speaker is called).
 *
 * An EOM entry's turn gets no speaker timer. The log records how long it took,
 * but nobody is speaking to be timed: a chair reads the entry out for its
 * author.
 */
export function speakerTimerStart(current: CurrentContext): string | undefined {
  if (current.speaker?.eom) return undefined;
  const lastTurn = current.topicSpeakers.at(-1);
  return lastTurn && lastTurn.duration === undefined ? lastTurn.startTime : undefined;
}
