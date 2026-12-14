// Builds the meetings that the screenshots show, for every per-screenshot
// script. Pure Node — no Playwright. The people in them are clients from
// `scripts/lib/meetingClient.mjs`.
//
// Keep the messages sent here in sync with `packages/shared/src/messages.ts` —
// see CLAUDE.md's "Important Files" section for the rationale.

import { actAs, assertServerRunning, createMeeting, joinMeeting } from '../lib/meetingClient.mjs';

/**
 * Add a queue entry as `username`, resolving with what the `queue:added` delta
 * carries: an `entry`, and its position. As in each function here, `chair` is
 * a client that is in the meeting, and has seen the change by the time this
 * resolves.
 */
export function addQueueEntryAs(chair, username, payload) {
  return actAs(chair, username, 'queue:add', payload, 'queue:added');
}

/** React to the active poll as `username`. */
export function reactToPollAs(chair, username, optionId) {
  return actAs(chair, username, 'poll:react', { optionId, reacted: true }, 'poll:reacted');
}

/** +1 the EOM queue entry `entryId` as `username`. */
export function supportQueueEntryAs(chair, username, entryId) {
  return actAs(chair, username, 'queue:support', { id: entryId, supported: true }, 'queue:supported');
}

/** Raise a point of order as `username`, already written. Each person can have only 1 up. */
export function raisePointOfOrderAs(chair, username, reason) {
  return actAs(chair, username, 'pointOfOrder:raise', { reason }, 'pointOfOrder:raised');
}

/** +1 the point of order `id` as `username`. */
export function supportPointOfOrderAs(chair, username, id) {
  return actAs(chair, username, 'pointOfOrder:support', { id, supported: true }, 'pointOfOrder:supported');
}

/** Call the next speaker. */
export function advanceSpeaker(chair) {
  const currentSpeakerEntryId = chair.getState().current.speaker?.id ?? null;
  return chair.act('queue:next', { currentSpeakerEntryId }, 'speaker:advanced');
}

/**
 * Move on to the next agenda item, or start the meeting on its first. From the
 * last item of a session that takes 2 steps, as the first pauses the meeting.
 */
export async function advanceAgenda(chair, conclusion = '') {
  const step = () => {
    const currentAgendaItemId = chair.getState().current.agendaItemId ?? null;
    return chair.act('meeting:nextAgendaItem', { currentAgendaItemId, conclusion }, 'agenda:advanced');
  };
  const advanced = await step();
  return advanced.current.paused ? step() : advanced;
}

/**
 * High-level meeting builder. Composes the helpers above to produce a
 * meeting matching the given spec, then returns `{ meetingId, chair }`
 * so the caller can drive any additional ad-hoc actions before screenshotting.
 *
 * The caller is responsible for `chair.close()` when done.
 *
 * Spec shape:
 *   {
 *     chairs: string[],
 *     primaryChair?: string,          // defaults to chairs[0]
 *     title?: string,                 // shown in the nav; omitted = the meeting ID
 *     prologue?: string,
 *     epilogue?: string,
 *     agenda?: Array<{ name, presenters: string[], duration?: number }>,
 *     sessions?: Array<{ name, capacity, afterIndex?: number|null }>,
 *     // afterIndex = -1 puts the session at the very top; default
 *     // (omitted) places it after the last item.
 *     start?: boolean,                // advance into the first agenda item
 *     queue?: Array<{ as: string, topic?: string, type?: string, supporters?: string[] }>,
 *     // supporters: logins that +1 the entry, in order (EOM entries only)
 *     advancePastSpeakers?: number,   // pop N speakers off the queue head
 *     responses?: Array<{ as: string, topic: string, type?: 'reply' | 'question' }>,
 *     // replies (the default) or clarifying questions to the topic on the
 *     // floor once the speakers above have been advanced; each is called
 *     // to the floor in turn
 *     pointsOfOrder?: Array<{ as: string, reason: string, supporters?: string[] }>,
 *     // supporters: logins that +1 it, in order
 *     pollRequests?: Array<{ as: string, topic?: string, multiSelect?: boolean, options: Array<{ emoji, label }> }>,
 *     // polls proposed by participants, left pending for a chair
 *     runPoll?: {
 *       topic?: string, multiSelect?: boolean,
 *       options: Array<{ emoji, label }>,
 *       reactions?: Array<{ as: string, optionIndex: number }>,
 *       stop?: boolean,
 *     },
 *     advancePastAgendaItems?: number,// advance past N agenda items (recording a conclusion each)
 *     conclusions?: string[],         // the conclusion recorded for each of those
 *     // items, in order; an item past the end of the list gets a stock one
 *     tookMinutes?: number[],         // how long each of those items took
 *     // Advancing past an item replaces its estimate with the time it ran,
 *     // which in a seeded meeting is about a second, so the agenda would
 *     // show it as 0m. These durations are set on the items afterwards, as
 *     // a chair would edit them.
 *   }
 *
 * The steps run in the order listed, so a stopped poll is logged under the
 * item it ran during before the agenda advances past it.
 */
export async function populate(serverUrl, spec) {
  await assertServerRunning(serverUrl);

  const meetingId = await createMeeting(serverUrl, { chairs: spec.chairs, title: spec.title });
  const chair = await joinMeeting(serverUrl, meetingId, spec.primaryChair ?? spec.chairs[0]);

  if (spec.prologue) {
    await chair.act('agenda:setPrologue', { prologue: spec.prologue }, 'agenda:prologueSet');
  }
  if (spec.epilogue) {
    await chair.act('agenda:setEpilogue', { epilogue: spec.epilogue }, 'agenda:epilogueSet');
  }

  const itemIds = [];
  for (const { name, presenters = [], duration } of spec.agenda ?? []) {
    const item = { name, presenters: presenters.map((handle) => ({ handle })), duration };
    const { entry } = await chair.act('agenda:add', item, 'agenda:added');
    itemIds.push(entry.id);
  }

  for (const { name, capacity, afterIndex = itemIds.length - 1 } of spec.sessions ?? []) {
    const afterId = afterIndex < 0 ? null : itemIds[afterIndex];
    await chair.act('session:add', { name, capacity, afterId }, 'agenda:added');
  }

  if (spec.start) await advanceAgenda(chair);

  for (const { as, type = 'topic', topic, supporters = [] } of spec.queue ?? []) {
    const { entry } = await addQueueEntryAs(chair, as, { type, topic });
    for (const supporter of supporters) await supportQueueEntryAs(chair, supporter, entry.id);
  }

  for (let i = 0; i < (spec.advancePastSpeakers ?? 0); i++) await advanceSpeaker(chair);

  // Replies and clarifying questions need a topic on the floor, so they are
  // queued only now. Each sorts ahead of any new topics still waiting, so
  // calling the next speaker calls it.
  for (const { as, type = 'reply', topic } of spec.responses ?? []) {
    // A reply names the topic it answers, as the client does, so the
    // server can refuse it if the topic has moved on.
    const currentTopicSpeakerId = chair.getState().current.topic?.speakerId ?? null;
    await addQueueEntryAs(chair, as, { type, topic, currentTopicSpeakerId });
    await advanceSpeaker(chair);
  }

  for (const { as, reason, supporters = [] } of spec.pointsOfOrder ?? []) {
    const { pointOfOrder } = await raisePointOfOrderAs(chair, as, reason);
    for (const supporter of supporters) await supportPointOfOrderAs(chair, supporter, pointOfOrder.id);
  }

  // A request stays pending once whoever made it has left. Chairs are sent it.
  for (const { as, topic = '', multiSelect = true, options } of spec.pollRequests ?? []) {
    await actAs(chair, as, 'poll:request', { topic, multiSelect, options }, 'poll:requested');
  }

  if (spec.runPoll) {
    const { topic = '', multiSelect = true, options, reactions = [], stop } = spec.runPoll;
    const { poll } = await chair.act('poll:start', { topic, multiSelect, options }, 'poll:started');
    for (const { as, optionIndex } of reactions) await reactToPollAs(chair, as, poll.options[optionIndex].id);
    if (stop) await chair.act('poll:stop', undefined, 'poll:stopped');
  }

  for (let i = 0; i < (spec.advancePastAgendaItems ?? 0); i++) {
    await advanceAgenda(chair, spec.conclusions?.[i] ?? 'Concluded with general support.');
  }

  // The items advanced past are the first ones, as `start` began the
  // meeting on the first item.
  for (const [i, minutes] of (spec.tookMinutes ?? []).entries()) {
    await chair.act('agenda:edit', { id: itemIds[i], duration: minutes }, 'agenda:edited');
  }

  return { meetingId, chair };
}
