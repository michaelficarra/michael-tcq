// Rules that hold for every meeting at every moment, whatever has been done to
// it. `room.mjs` says what each action should do, so a mistake there could hide
// the same mistake in TCQ. These don't depend on what anybody did.

import { ENTRY_TYPES, LIMITS } from './room.mjs';

const PRIORITY = Object.keys(ENTRY_TYPES);

/**
 * The rules that `meeting` breaks, each as a difference. It may have no chair
 * only if an admin has removed the last one, which `mayLackChair` says.
 */
export function brokenRules(meeting, { mayLackChair = false } = {}) {
  const broken = [];
  const rule = (path, expected, actual) => broken.push({ path, expected, actual });
  const { queue, agenda, current, users, chairIds, participantIds, poll, pointsOfOrder } = meeting;

  // --- The queue ---
  const ids = Object.keys(queue.entries);
  if (new Set(queue.orderedIds).size !== queue.orderedIds.length) {
    rule('queue.orderedIds', 'each entry once', queue.orderedIds);
  }
  if ([...ids].sort().join() !== [...queue.orderedIds].sort().join()) rule('queue.orderedIds', ids, queue.orderedIds);
  const isInOrder = (types) =>
    types.every((type, i) => i === 0 || PRIORITY.indexOf(type) >= PRIORITY.indexOf(types[i - 1]));
  const types = queue.orderedIds.map((id) => queue.entries[id]?.type);
  if (!isInOrder(types)) rule('queue.orderedIds', 'in order of priority', types);
  if (current.agendaItemId === undefined && ids.length > 0) rule('queue.entries', 'empty with no current item', ids);
  if (current.speaker && queue.entries[current.speaker.id])
    rule('current.speaker', 'out of the queue', current.speaker);

  // --- Points of order ---
  if (pointsOfOrder?.length === 0) rule('pointsOfOrder', 'absent while there are none', pointsOfOrder);
  const raisers = (pointsOfOrder ?? []).map(({ userId }) => userId);
  if (new Set(raisers).size !== raisers.length) rule('pointsOfOrder', '1 for each person', raisers);

  // Nobody waits for somebody to connect again who has nothing left to write.
  for (const one of [...Object.values(queue.entries), current.speaker, ...(pointsOfOrder ?? [])]) {
    if (one?.disconnected && !one.pending) rule(`${one.id}.disconnected`, undefined, one.disconnected);
  }

  // --- The agenda ---
  const agendaIds = agenda.map(({ id }) => id);
  if (new Set(agendaIds).size !== agendaIds.length) rule('agenda', 'each item once', agendaIds);
  if (current.agendaItemId !== undefined && !agendaIds.includes(current.agendaItemId)) {
    rule('current.agendaItemId', 'on the agenda', current.agendaItemId);
  }
  for (const { id, savedQueue } of agenda) {
    if (savedQueue === undefined) continue;
    const path = `agenda.${id}.savedQueue`;
    if (savedQueue.length === 0) rule(path, 'absent while there is none', savedQueue);
    if (savedQueue.length > LIMITS.entries) rule(`${path}.length`, LIMITS.entries, savedQueue.length);
    if (id === current.agendaItemId) rule(path, 'none for the current item, whose queue is the meeting’s', savedQueue);
    const saved = savedQueue.map(({ type }) => type);
    if (!isInOrder(saved)) rule(path, 'in order of priority', saved);
  }

  // --- A pause ---
  if (current.paused) {
    const { afterId } = current.paused;
    if (current.agendaItemId !== undefined) rule('current.paused', 'absent while an item is current', current.paused);
    if (current.startedAt === undefined) rule('current.paused', 'absent until the meeting starts', current.paused);
    if (afterId !== null && !agendaIds.includes(afterId)) rule('current.paused.afterId', 'on the agenda', afterId);
  }

  // --- The people ---
  if (chairIds.length === 0 && !mayLackChair) rule('chairIds', 'at least 1', chairIds);
  if (new Set(chairIds).size !== chairIds.length) rule('chairIds', 'each chair once', chairIds);
  const mentioned = [
    ...chairIds,
    ...Object.values(queue.entries).flatMap(({ userId, supporters = [] }) => [userId, ...supporters]),
    ...agenda.flatMap(({ presenterIds = [] }) => presenterIds),
    ...agenda.flatMap(({ savedQueue = [] }) =>
      savedQueue.flatMap(({ userId, supporters = [] }) => [userId, ...supporters]),
    ),
    ...(meeting.pollRequests ?? []).map(({ requesterId }) => requesterId),
    ...participantIds,
    ...(poll?.reactions ?? []).map(({ userId }) => userId),
    ...current.topicSpeakers.map(({ userId }) => userId),
    ...(pointsOfOrder ?? []).flatMap(({ userId, supporters = [] }) => [userId, ...supporters]),
    current.speaker?.userId,
    current.topic?.userId,
  ].filter((id) => id !== undefined);
  for (const id of new Set(mentioned)) if (!Object.hasOwn(users, id)) rule(`users.${id}`, 'a name', undefined);

  // --- The limits ---
  if (queue.orderedIds.length > LIMITS.entries) rule('queue.length', LIMITS.entries, queue.orderedIds.length);
  if (raisers.length > LIMITS.pointsOfOrder) rule('pointsOfOrder.length', LIMITS.pointsOfOrder, raisers.length);
  if (agenda.length > LIMITS.agenda) rule('agenda.length', LIMITS.agenda, agenda.length);
  if (chairIds.length > LIMITS.chairs) rule('chairIds.length', LIMITS.chairs, chairIds.length);
  return broken;
}
