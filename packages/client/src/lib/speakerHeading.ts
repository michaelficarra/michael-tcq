import type { CurrentSpeaker } from '@tcq/shared';

/**
 * What heads the current turn: the heading of the speaker's part of the now
 * card (`NowCard`), which is also that region's accessible name, and the name
 * of the speaker strip (`SpeakerStrip`), which draws no heading.
 *
 * The author of an EOM entry has asked not to speak, so theirs is a message
 * for a chair to read out rather than somebody speaking.
 */
export function speakerHeading(speaker: CurrentSpeaker | undefined, isOwnTurn: boolean): string {
  if (speaker?.eom) return isOwnTurn ? 'Your message' : 'Message from';
  return isOwnTurn ? 'You’re speaking' : 'Speaking';
}
