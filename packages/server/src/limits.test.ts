import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect } from 'vitest';
import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import type { ZodType } from 'zod';
import {
  AgendaAddPayloadSchema,
  AgendaDeletePayloadSchema,
  AgendaEditPayloadSchema,
  AgendaReorderPayloadSchema,
  AgendaSetEpiloguePayloadSchema,
  AgendaSetProloguePayloadSchema,
  AgendaSetSavedQueuePayloadSchema,
  ChairRemovePayloadSchema,
  ConclusionEditPayloadSchema,
  ClientErrorBodySchema,
  CreateMeetingBodySchema,
  ImportAgendaBodySchema,
  MeetingSetTitlePayloadSchema,
  NextAgendaItemPayloadSchema,
  NextSpeakerPayloadSchema,
  PointOfOrderAbandonPayloadSchema,
  PointOfOrderEditPayloadSchema,
  PointOfOrderRaisePayloadSchema,
  PointOfOrderRemovePayloadSchema,
  PointOfOrderSupportPayloadSchema,
  PollApproveRequestPayloadSchema,
  PollReactPayloadSchema,
  PollRequestIdPayloadSchema,
  PollRequestPayloadSchema,
  PollStartPayloadSchema,
  PremiumUserBodySchema,
  QueueAbandonPayloadSchema,
  QueueAddPayloadSchema,
  QueueEditPayloadSchema,
  QueueRemovePayloadSchema,
  QueueReorderPayloadSchema,
  QueueRestorePayloadSchema,
  QueueSupportPayloadSchema,
  ReadAgendaBodySchema,
  ReadAgendaFileBodySchema,
  SessionAddPayloadSchema,
  SessionDeletePayloadSchema,
  SessionEditPayloadSchema,
  UserSelectionSchema,
  MAX_ACCOUNT_ID_LENGTH,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_FILE_BYTES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_CHAIRS,
  MAX_CLIENT_ERROR_MESSAGE_LENGTH,
  MAX_CLIENT_ERROR_STACK_LENGTH,
  MAX_CONCLUSION_LENGTH,
  MAX_ID_LENGTH,
  MAX_IMPORT_URL_LENGTH,
  MAX_MARKDOWN_DEPTH,
  MAX_MARKDOWN_FORMATTING,
  MAX_MARKDOWN_WORD_PUNCTUATION,
  MAX_MEETING_TITLE_LENGTH,
  MAX_POLL_OPTION_EMOJI_LENGTH,
  MAX_POLL_OPTION_LABEL_LENGTH,
  MAX_POLL_OPTIONS,
  MAX_POLL_TOPIC_LENGTH,
  MAX_PRESENTERS_PER_ITEM,
  MAX_PROLOGUE_EPILOGUE_LENGTH,
  MAX_PROVIDER_LENGTH,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_TOPIC_LENGTH,
  MAX_SESSION_NAME_LENGTH,
  MAX_SENT_MESSAGE_BYTES,
  MAX_SOCKET_MESSAGE_BYTES,
  MAX_USER_HANDLE_LENGTH,
  MAX_USER_REF_LENGTH,
  eventCost,
  utf8ByteLength,
  type ClientToServerEvents,
} from '@tcq/shared';
import msgpackParser from 'socket.io-msgpack-parser';

/**
 * Tests for the size and count limits on client-supplied payloads
 * (`packages/shared/src/limits.ts`, applied in `messages.ts`). Each case
 * checks the boundary: exactly at the limit passes, one over fails with a
 * message naming the limit.
 */

/** Build a payload whose field at the boundary is `length` characters. */
type Build = (value: string) => unknown;

/** Assert `build` accepts a value of exactly `max` characters and rejects `max + 1`. */
function expectStringLimit(schema: ZodType, build: Build, max: number) {
  expect(schema.safeParse(build('a'.repeat(max))).success).toBe(true);
  const over = schema.safeParse(build('a'.repeat(max + 1)));
  expect(over.success).toBe(false);
  expect(over.error?.issues[0]?.message).toContain(max.toLocaleString('en-US'));
}

/** Assert `build` accepts an array of exactly `max` elements and rejects `max + 1`. */
function expectArrayLimit<T>(schema: ZodType, build: (items: T[]) => unknown, item: (i: number) => T, max: number) {
  const items = (n: number) => Array.from({ length: n }, (_, i) => item(i));
  expect(schema.safeParse(build(items(max))).success).toBe(true);
  const over = schema.safeParse(build(items(max + 1)));
  expect(over.success).toBe(false);
  expect(over.error?.issues[0]?.message).toContain(max.toLocaleString('en-US'));
}

const handle = (i: number) => ({ handle: `user${i}` });
const option = (i: number) => ({ emoji: '👍', label: `Option ${i}` });
const editedConclusion = (conclusion: string) => ({ finishedId: 'e', latestId: 'e', conclusion });

describe('text length limits', () => {
  it('caps agenda item names on add and edit', () => {
    expectStringLimit(AgendaAddPayloadSchema, (name) => ({ name, presenters: [] }), MAX_AGENDA_ITEM_NAME_LENGTH);
    expectStringLimit(AgendaEditPayloadSchema, (name) => ({ id: 'a', name }), MAX_AGENDA_ITEM_NAME_LENGTH);
  });

  it('caps session names on add and edit', () => {
    expectStringLimit(SessionAddPayloadSchema, (name) => ({ name, capacity: 60 }), MAX_SESSION_NAME_LENGTH);
    expectStringLimit(SessionEditPayloadSchema, (name) => ({ id: 's', name }), MAX_SESSION_NAME_LENGTH);
  });

  it('caps queue topics on add, edit, restore, and in a saved queue', () => {
    expectStringLimit(QueueAddPayloadSchema, (topic) => ({ type: 'topic', topic }), MAX_QUEUE_TOPIC_LENGTH);
    expectStringLimit(QueueEditPayloadSchema, (topic) => ({ id: 'q', topic }), MAX_QUEUE_TOPIC_LENGTH);
    expectStringLimit(
      QueueRestorePayloadSchema,
      (topic) => ({ entries: [{ type: 'topic', topic }] }),
      MAX_QUEUE_TOPIC_LENGTH,
    );
    expectStringLimit(
      AgendaSetSavedQueuePayloadSchema,
      (topic) => ({ id: 'a', entries: [{ type: 'topic', topic }] }),
      MAX_QUEUE_TOPIC_LENGTH,
    );
  });

  it('caps the estimate of an item’s continuation', () => {
    const parse = (duration: number) =>
      NextAgendaItemPayloadSchema.safeParse({ currentAgendaItemId: 'a', continuation: { afterId: 'b', duration } });
    expect(parse(MAX_AGENDA_MINUTES).success).toBe(true);
    expect(parse(MAX_AGENDA_MINUTES + 1).error?.issues[0]?.message).toContain('99,999');
    expect(parse(0).success).toBe(false);
  });

  it('caps the reason for a point of order at a queue topic’s length, so that any saved topic fits', () => {
    expectStringLimit(PointOfOrderRaisePayloadSchema, (reason) => ({ reason }), MAX_QUEUE_TOPIC_LENGTH);
    expectStringLimit(PointOfOrderEditPayloadSchema, (reason) => ({ id: 'p', reason }), MAX_QUEUE_TOPIC_LENGTH);
  });

  it('caps every ID that names something in a meeting', () => {
    const item = { name: 'a', presenters: [] };
    const session = { name: 'a', capacity: 60 };
    const fields: Array<[ZodType, Build]> = [
      [AgendaAddPayloadSchema, (afterId) => ({ ...item, afterId })],
      [AgendaEditPayloadSchema, (id) => ({ id })],
      [AgendaDeletePayloadSchema, (id) => ({ id })],
      [AgendaReorderPayloadSchema, (id) => ({ id, afterId: null })],
      [AgendaReorderPayloadSchema, (afterId) => ({ id: 'a', afterId })],
      [AgendaReorderPayloadSchema, (currentAgendaItemId) => ({ id: 'a', afterId: null, currentAgendaItemId })],
      [SessionAddPayloadSchema, (afterId) => ({ ...session, afterId })],
      [SessionEditPayloadSchema, (id) => ({ id })],
      [SessionDeletePayloadSchema, (id) => ({ id })],
      [AgendaSetSavedQueuePayloadSchema, (id) => ({ id, entries: [] })],
      [NextAgendaItemPayloadSchema, (currentAgendaItemId) => ({ currentAgendaItemId })],
      [NextAgendaItemPayloadSchema, (afterId) => ({ currentAgendaItemId: 'a', continuation: { afterId } })],
      [NextAgendaItemPayloadSchema, (nextItemId) => ({ currentAgendaItemId: 'a', nextItemId })],
      [ConclusionEditPayloadSchema, (finishedId) => ({ finishedId, latestId: 'e', conclusion: '' })],
      [ConclusionEditPayloadSchema, (latestId) => ({ finishedId: 'e', latestId, conclusion: '' })],
      [QueueAddPayloadSchema, (currentTopicSpeakerId) => ({ type: 'reply', topic: 'a', currentTopicSpeakerId })],
      [QueueEditPayloadSchema, (id) => ({ id, topic: 'a' })],
      [QueueSupportPayloadSchema, (id) => ({ id, supported: true })],
      [QueueRemovePayloadSchema, (id) => ({ id })],
      [QueueAbandonPayloadSchema, (id) => ({ id })],
      [QueueReorderPayloadSchema, (id) => ({ id, afterId: null, type: 'topic' })],
      [QueueReorderPayloadSchema, (afterId) => ({ id: 'q', afterId, type: 'topic' })],
      [NextSpeakerPayloadSchema, (currentSpeakerEntryId) => ({ currentSpeakerEntryId })],
      [PointOfOrderEditPayloadSchema, (id) => ({ id, reason: 'a' })],
      [PointOfOrderSupportPayloadSchema, (id) => ({ id, supported: true })],
      [PointOfOrderRemovePayloadSchema, (id) => ({ id })],
      [PointOfOrderAbandonPayloadSchema, (id) => ({ id })],
      [PollReactPayloadSchema, (optionId) => ({ optionId, reacted: true })],
      [PollApproveRequestPayloadSchema, (id) => ({ id })],
      [PollRequestIdPayloadSchema, (id) => ({ id })],
    ];
    for (const [schema, build] of fields) expectStringLimit(schema, build, MAX_ID_LENGTH);
  });

  it('caps estimates and capacities', () => {
    const fields: Array<[ZodType, (minutes: number) => unknown]> = [
      [AgendaAddPayloadSchema, (duration) => ({ name: 'a', presenters: [], duration })],
      [AgendaEditPayloadSchema, (duration) => ({ id: 'a', duration })],
      [SessionAddPayloadSchema, (capacity) => ({ name: 'a', capacity })],
      [SessionEditPayloadSchema, (capacity) => ({ id: 's', capacity })],
    ];
    for (const [schema, build] of fields) {
      expect(schema.safeParse(build(MAX_AGENDA_MINUTES)).success).toBe(true);
      const over = schema.safeParse(build(MAX_AGENDA_MINUTES + 1));
      expect(over.error?.issues[0]?.message).toContain(`${MAX_AGENDA_MINUTES.toLocaleString('en-US')} minutes`);
    }
  });

  it('caps the poll topic, option labels, and option emoji', () => {
    const poll = (overrides: object) => ({ options: [option(0), option(1)], ...overrides });
    expectStringLimit(PollStartPayloadSchema, (topic) => poll({ topic }), MAX_POLL_TOPIC_LENGTH);
    expectStringLimit(
      PollStartPayloadSchema,
      (label) => poll({ options: [{ emoji: '👍', label }, option(1)] }),
      MAX_POLL_OPTION_LABEL_LENGTH,
    );
    expectStringLimit(
      PollStartPayloadSchema,
      (emoji) => poll({ options: [{ emoji, label: 'Yes' }, option(1)] }),
      MAX_POLL_OPTION_EMOJI_LENGTH,
    );
  });

  it('caps the conclusion', () => {
    expectStringLimit(
      NextAgendaItemPayloadSchema,
      (conclusion) => ({ currentAgendaItemId: 'a', conclusion }),
      MAX_CONCLUSION_LENGTH,
    );
    expectStringLimit(ConclusionEditPayloadSchema, editedConclusion, MAX_CONCLUSION_LENGTH);
  });

  it('caps the prologue and epilogue', () => {
    expectStringLimit(AgendaSetProloguePayloadSchema, (prologue) => ({ prologue }), MAX_PROLOGUE_EPILOGUE_LENGTH);
    expectStringLimit(AgendaSetEpiloguePayloadSchema, (epilogue) => ({ epilogue }), MAX_PROLOGUE_EPILOGUE_LENGTH);
  });

  it('caps how deeply the markdown in every markdown field nests', () => {
    const poll = { options: [option(0), option(1)] };
    const inlineFields: Array<[ZodType, Build]> = [
      [AgendaAddPayloadSchema, (name) => ({ name, presenters: [] })],
      [AgendaEditPayloadSchema, (name) => ({ id: 'a', name })],
      [SessionAddPayloadSchema, (name) => ({ name, capacity: 60 })],
      [SessionEditPayloadSchema, (name) => ({ id: 's', name })],
      [PointOfOrderRaisePayloadSchema, (reason) => ({ reason })],
      [PointOfOrderEditPayloadSchema, (reason) => ({ id: 'p', reason })],
      [PollStartPayloadSchema, (topic) => ({ ...poll, topic })],
      [PollRequestPayloadSchema, (topic) => ({ ...poll, topic })],
      [PollApproveRequestPayloadSchema, (topic) => ({ id: 'p', topic })],
      [NextAgendaItemPayloadSchema, (conclusion) => ({ currentAgendaItemId: 'a', conclusion })],
      [ConclusionEditPayloadSchema, editedConclusion],
    ];
    // Always 1 line, on which a blockquote is kept as text.
    const queueTopics: Array<[ZodType, Build]> = [
      [QueueAddPayloadSchema, (topic) => ({ type: 'topic', topic })],
      [QueueEditPayloadSchema, (topic) => ({ id: 'q', topic })],
      [QueueRestorePayloadSchema, (topic) => ({ entries: [{ type: 'topic', topic }] })],
      [AgendaSetSavedQueuePayloadSchema, (topic) => ({ id: 'a', entries: [{ type: 'topic', topic }] })],
    ];
    const blockFields: Array<[ZodType, Build]> = [
      [AgendaSetProloguePayloadSchema, (prologue) => ({ prologue })],
      [AgendaSetEpiloguePayloadSchema, (epilogue) => ({ epilogue })],
    ];
    // Blockquotes nest once per character, so the limit fits in the shortest
    // field. The innermost holds a paragraph and its text, 2 more levels.
    const quoted = (depth: number) => '>'.repeat(depth - 2) + 'a';
    const refusal = (schema: ZodType, value: unknown) => schema.safeParse(value).error?.issues[0]?.message;
    for (const [schema, build] of inlineFields) {
      // At the limit, inline fields still refuse blockquotes for what they are.
      // A second line keeps it a quote, as a single line of `>` is kept as text.
      expect(refusal(schema, build(`${quoted(MAX_MARKDOWN_DEPTH)}\na`))).toContain('Blockquotes');
      expect(refusal(schema, build(quoted(MAX_MARKDOWN_DEPTH + 1)))).toContain(`${MAX_MARKDOWN_DEPTH} levels`);
    }
    for (const [schema, build] of [...queueTopics, ...blockFields]) {
      expect(refusal(schema, build(quoted(MAX_MARKDOWN_DEPTH)))).toBeUndefined();
      expect(refusal(schema, build(quoted(MAX_MARKDOWN_DEPTH + 1)))).toContain(`${MAX_MARKDOWN_DEPTH} levels`);
    }
  });

  it('caps the formatting and punctuation in markdown fields', () => {
    // Every other markdown field is too short to hold the limit on formatting.
    const fields: Array<[ZodType, Build]> = [
      [AgendaAddPayloadSchema, (name) => ({ name, presenters: [] })],
      [AgendaEditPayloadSchema, (name) => ({ id: 'a', name })],
      [NextAgendaItemPayloadSchema, (conclusion) => ({ currentAgendaItemId: 'a', conclusion })],
      [ConclusionEditPayloadSchema, editedConclusion],
      [AgendaSetProloguePayloadSchema, (prologue) => ({ prologue })],
      [AgendaSetEpiloguePayloadSchema, (epilogue) => ({ epilogue })],
    ];
    for (const [schema, build] of fields) {
      for (const [character, max] of [
        ['[', MAX_MARKDOWN_FORMATTING],
        ['?', MAX_MARKDOWN_WORD_PUNCTUATION],
      ] as const) {
        expect(schema.safeParse(build(character.repeat(max))).success).toBe(true);
        const over = schema.safeParse(build(character.repeat(max + 1)));
        expect(over.error?.issues[0]?.message).toContain(max.toLocaleString('en-US'));
      }
    }
  });

  it('caps the meeting title on rename and creation', () => {
    expectStringLimit(MeetingSetTitlePayloadSchema, (title) => ({ title }), MAX_MEETING_TITLE_LENGTH);
    expectStringLimit(CreateMeetingBodySchema, (title) => ({ chairs: [handle(0)], title }), MAX_MEETING_TITLE_LENGTH);
  });

  it('caps free-text handles in selections and restore entries', () => {
    expectStringLimit(UserSelectionSchema, (h) => ({ handle: h }), MAX_USER_HANDLE_LENGTH);
    expectStringLimit(
      QueueRestorePayloadSchema,
      (asUsername) => ({ entries: [{ type: 'topic', topic: 'Topic', asUsername }] }),
      MAX_USER_HANDLE_LENGTH,
    );
    expectStringLimit(
      AgendaSetSavedQueuePayloadSchema,
      (asUsername) => ({ id: 'a', entries: [{ type: 'topic', topic: 'Topic', asUsername }] }),
      MAX_USER_HANDLE_LENGTH,
    );
  });

  it('caps the parts of an account, and a premium user given as one', () => {
    expectStringLimit(ChairRemovePayloadSchema, (provider) => ({ provider, accountId: '1' }), MAX_PROVIDER_LENGTH);
    expectStringLimit(
      ChairRemovePayloadSchema,
      (accountId) => ({ provider: 'github', accountId }),
      MAX_ACCOUNT_ID_LENGTH,
    );
    const ref = (value: string) => `oidc:${value.slice('oidc:'.length)}`;
    expectStringLimit(PremiumUserBodySchema, (value) => ({ username: ref(value) }), MAX_USER_REF_LENGTH);
  });

  it('caps each part of a report of an error in the app', () => {
    const report = { kind: 'render', message: 'TypeError', path: '/' };
    // Not `expectStringLimit`, as nobody is shown why a report is refused.
    const accepts = (field: string, length: number) =>
      ClientErrorBodySchema.safeParse({ ...report, [field]: 'x'.repeat(length) }).success;
    for (const [field, max] of Object.entries({
      message: MAX_CLIENT_ERROR_MESSAGE_LENGTH,
      path: MAX_CLIENT_ERROR_MESSAGE_LENGTH,
      stack: MAX_CLIENT_ERROR_STACK_LENGTH,
      componentStack: MAX_CLIENT_ERROR_STACK_LENGTH,
    })) {
      expect(accepts(field, max), field).toBe(true);
      expect(accepts(field, max + 1), field).toBe(false);
    }
    // The ID is always this long, so it needs no limit of its own.
    const acceptsId = (eventId: string) => ClientErrorBodySchema.safeParse({ ...report, eventId }).success;
    expect(acceptsId('0123456789abcdef'.repeat(2))).toBe(true);
    for (const id of ['', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32)]) {
      expect(acceptsId(id), id).toBe(false);
    }
  });

  it('caps the import URL', () => {
    expectStringLimit(ReadAgendaBodySchema, (url) => ({ url }), MAX_IMPORT_URL_LENGTH);
  });

  it('measures the agenda file in UTF-8 bytes, not characters', () => {
    const ok = 'a'.repeat(MAX_AGENDA_FILE_BYTES);
    expect(ReadAgendaFileBodySchema.safeParse({ source: ok }).success).toBe(true);
    // Each "é" is one character but two UTF-8 bytes, so half the byte limit
    // in characters plus one tips it over.
    const wide = 'é'.repeat(MAX_AGENDA_FILE_BYTES / 2 + 1);
    const over = ReadAgendaFileBodySchema.safeParse({ source: wide });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.message).toBe('Couldn’t import the agenda, as it’s larger than 64 KB.');
  });
});

describe('array count limits', () => {
  it('caps presenters per agenda item on add and edit', () => {
    expectArrayLimit(
      AgendaAddPayloadSchema,
      (presenters) => ({ name: 'Item', presenters }),
      handle,
      MAX_PRESENTERS_PER_ITEM,
    );
    expectArrayLimit(
      AgendaEditPayloadSchema,
      (presenters) => ({ id: 'a', presenters }),
      handle,
      MAX_PRESENTERS_PER_ITEM,
    );
  });

  it('caps the entries of an agenda import', () => {
    expectArrayLimit(
      ImportAgendaBodySchema,
      (entries) => ({ entries }),
      (i) => ({ type: 'topic', name: `Item ${i}` }),
      MAX_AGENDA_ENTRIES,
    );
  });

  it('caps chairs at meeting creation', () => {
    expectArrayLimit(CreateMeetingBodySchema, (chairs) => ({ chairs }), handle, MAX_CHAIRS);
  });

  it('caps poll options on start, request, and approval', () => {
    expectArrayLimit(PollStartPayloadSchema, (options) => ({ options }), option, MAX_POLL_OPTIONS);
    expectArrayLimit(PollRequestPayloadSchema, (options) => ({ options }), option, MAX_POLL_OPTIONS);
    expectArrayLimit(PollApproveRequestPayloadSchema, (options) => ({ id: 'r', options }), option, MAX_POLL_OPTIONS);
  });

  it('caps restore entries at the queue limit and requires at least one', () => {
    expectArrayLimit(
      QueueRestorePayloadSchema,
      (entries) => ({ entries }),
      (i: number) => ({ type: 'topic', topic: `Topic ${i}` }),
      MAX_QUEUE_ENTRIES,
    );
    expect(QueueRestorePayloadSchema.safeParse({ entries: [] }).success).toBe(false);
  });

  it('caps a saved queue at the queue limit, and lets it be emptied', () => {
    expectArrayLimit(
      AgendaSetSavedQueuePayloadSchema,
      (entries) => ({ id: 'a', entries }),
      (i: number) => ({ type: 'topic', topic: `Topic ${i}` }),
      MAX_QUEUE_ENTRIES,
    );
    expect(AgendaSetSavedQueuePayloadSchema.safeParse({ id: 'a', entries: [] }).success).toBe(true);
  });
});

describe('eventCost', () => {
  it('counts a message as 1 event until it has over 500 characters of text', () => {
    expect(eventCost(undefined)).toBe(1);
    expect(eventCost({ entryId: 'a' })).toBe(1);
    expect(eventCost({ topic: 'a'.repeat(500) })).toBe(1);
    expect(eventCost({ topic: 'a'.repeat(501) })).toBe(2);
  });

  it('adds up the text at every level', () => {
    const entry = { type: 'topic', topic: 'a'.repeat(95) };
    expect(eventCost({ entries: Array.from({ length: 10 }, () => entry) })).toBe(2);
  });

  it('counts the longest messages the same, so that any can be sent', () => {
    expect(eventCost({ prologue: 'a'.repeat(MAX_PROLOGUE_EPILOGUE_LENGTH) })).toBe(20);
    expect(eventCost({ entries: ['a'.repeat(MAX_SENT_MESSAGE_BYTES)] })).toBe(20);
  });

  it('survives a payload nested as deeply as a message can be', () => {
    let payload: unknown = 'a';
    for (let i = 0; i < MAX_SOCKET_MESSAGE_BYTES; i++) payload = [payload];
    expect(eventCost(payload)).toBe(1);
  });
});

describe('utf8ByteLength', () => {
  it.each([
    ['', 0],
    ['abc', 3],
    ['é', 2],
    ['€', 3],
    ['😀', 4],
    ['a😀é', 7],
    // A lone surrogate is encoded as U+FFFD (3 bytes).
    ['\ud83d', 3],
  ])('%j is %i bytes', (value, bytes) => {
    expect(utf8ByteLength(value)).toBe(bytes);
    expect(utf8ByteLength(value)).toBe(Buffer.byteLength(value, 'utf8'));
  });
});

describe('message sizes', () => {
  /** Text of `length` UTF-16 units that takes as many UTF-8 bytes as any could: 3 for each. */
  const widest = (length: number) => '語'.repeat(length);
  const id = widest(MAX_ID_LENGTH);
  const account = { provider: widest(MAX_PROVIDER_LENGTH), accountId: widest(MAX_ACCOUNT_ID_LENGTH) };
  const presenters = Array.from({ length: MAX_PRESENTERS_PER_ITEM }, () => account);
  const poll = {
    topic: widest(MAX_POLL_TOPIC_LENGTH),
    multiSelect: true,
    options: Array.from({ length: MAX_POLL_OPTIONS }, () => ({
      emoji: widest(MAX_POLL_OPTION_EMOJI_LENGTH),
      label: widest(MAX_POLL_OPTION_LABEL_LENGTH),
    })),
  };

  /**
   * The largest payload that each message with text in it accepts. A
   * `queue:restore` or an `agenda:setSavedQueue` can be far larger: the client
   * refuses to send one that doesn't fit, asking for a smaller queue.
   */
  const largest: [event: keyof ClientToServerEvents, schema: ZodType, payload: object][] = [
    [
      'agenda:add',
      AgendaAddPayloadSchema,
      { name: widest(MAX_AGENDA_ITEM_NAME_LENGTH), presenters, duration: MAX_AGENDA_MINUTES, afterId: id },
    ],
    [
      'agenda:edit',
      AgendaEditPayloadSchema,
      { id, name: widest(MAX_AGENDA_ITEM_NAME_LENGTH), presenters, duration: MAX_AGENDA_MINUTES },
    ],
    ['agenda:setPrologue', AgendaSetProloguePayloadSchema, { prologue: widest(MAX_PROLOGUE_EPILOGUE_LENGTH) }],
    ['agenda:setEpilogue', AgendaSetEpiloguePayloadSchema, { epilogue: widest(MAX_PROLOGUE_EPILOGUE_LENGTH) }],
    [
      'session:add',
      SessionAddPayloadSchema,
      { name: widest(MAX_SESSION_NAME_LENGTH), capacity: MAX_AGENDA_MINUTES, afterId: id },
    ],
    [
      'session:edit',
      SessionEditPayloadSchema,
      { id, name: widest(MAX_SESSION_NAME_LENGTH), capacity: MAX_AGENDA_MINUTES },
    ],
    ['meeting:setTitle', MeetingSetTitlePayloadSchema, { title: widest(MAX_MEETING_TITLE_LENGTH) }],
    [
      'meeting:nextAgendaItem',
      NextAgendaItemPayloadSchema,
      {
        currentAgendaItemId: id,
        conclusion: widest(MAX_CONCLUSION_LENGTH),
        continuation: { afterId: id, duration: MAX_AGENDA_MINUTES },
        nextItemId: id,
      },
    ],
    [
      'conclusion:edit',
      ConclusionEditPayloadSchema,
      { finishedId: id, latestId: id, conclusion: widest(MAX_CONCLUSION_LENGTH) },
    ],
    ['queue:add', QueueAddPayloadSchema, { type: 'question', topic: widest(MAX_QUEUE_TOPIC_LENGTH), pending: true }],
    ['queue:edit', QueueEditPayloadSchema, { id, topic: widest(MAX_QUEUE_TOPIC_LENGTH), type: 'question' }],
    ['pointOfOrder:raise', PointOfOrderRaisePayloadSchema, { reason: widest(MAX_QUEUE_TOPIC_LENGTH) }],
    ['pointOfOrder:edit', PointOfOrderEditPayloadSchema, { id, reason: widest(MAX_QUEUE_TOPIC_LENGTH) }],
    ['poll:start', PollStartPayloadSchema, poll],
    ['poll:request', PollRequestPayloadSchema, poll],
    ['poll:approveRequest', PollApproveRequestPayloadSchema, { ...poll, id }],
  ];

  /**
   * The size of a message as the client sends it: an event with an
   * acknowledgement, in 1 part (the type definitions claim otherwise).
   */
  function messageBytes(event: string, payload: unknown, id: number): number {
    const [packet] = new msgpackParser.Encoder().encode({
      type: 2,
      nsp: '/',
      data: [event, payload],
      options: { compress: true },
      id,
    }) as unknown as [Uint8Array];
    return packet.byteLength;
  }

  it.each(largest)('the largest %s fits in one message', (event, schema, payload) => {
    expect(schema.parse(payload)).toEqual(payload);
    expect(messageBytes(event, payload, 1_000_000)).toBeLessThanOrEqual(MAX_SENT_MESSAGE_BYTES);
  });

  it.each(['websocket', 'polling'])('the server accepts the largest message over %s', async (transport) => {
    const httpServer = createServer();
    const io = new Server(httpServer, { parser: msgpackParser, maxHttpBufferSize: MAX_SOCKET_MESSAGE_BYTES });
    io.on('connection', (socket) =>
      socket.on('measure', (text: string, answer: (length: number) => void) => answer(text.length)),
    );
    httpServer.listen(0);
    await once(httpServer, 'listening');
    const client = ioClient(`http://localhost:${(httpServer.address() as AddressInfo).port}`, {
      transports: [transport],
      parser: msgpackParser,
      reconnection: false,
    });
    try {
      // Fill the message up to the limit, less what surrounds the text in it.
      const sample = 'a'.repeat(MAX_SENT_MESSAGE_BYTES / 2);
      const text = 'a'.repeat(MAX_SENT_MESSAGE_BYTES - (messageBytes('measure', sample, 0) - sample.length));
      expect(messageBytes('measure', text, 0)).toBe(MAX_SENT_MESSAGE_BYTES);
      expect(await client.timeout(5_000).emitWithAck('measure', text)).toBe(text.length);
    } finally {
      client.disconnect();
      await io.close();
    }
  });
});
