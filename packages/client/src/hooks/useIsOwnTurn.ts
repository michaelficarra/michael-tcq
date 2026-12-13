import { userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';

/** Whether the viewer has the floor. */
export function useIsOwnTurn(): boolean {
  const { meeting, user } = useMeetingState();
  return user !== null && meeting?.current.speaker?.userId === userKey(user);
}
