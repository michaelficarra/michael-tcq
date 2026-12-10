import type { CurrentContext } from '@tcq/shared';

/**
 * When the current speaker's timer started, for the now card (`NowCard`) and
 * the now strip (`NowStrip`): the start of the topic group's latest turn
 * while that turn is still open (its `duration` is set once the next speaker
 * is called). Points of Order never join the group, so they get no speaker
 * timer.
 */
export function speakerTimerStart(current: CurrentContext): string | undefined {
  const lastTurn = current.topicSpeakers.at(-1);
  return lastTurn && lastTurn.duration === undefined ? lastTurn.startTime : undefined;
}
