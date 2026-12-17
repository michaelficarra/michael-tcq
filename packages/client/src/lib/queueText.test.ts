import { describe, expect, it } from 'vitest';
import type { SavedQueueEntry, User } from '@tcq/shared';
import { parseRestoreText, parseSavedQueue, queueLineParts, savedQueueAsText } from './queueText.js';

describe('the text of a saved queue', () => {
  const person = (provider: User['provider'], accountId: string, handle?: string): User => ({
    provider,
    accountId,
    ...(handle ? { handle } : {}),
    name: accountId,
    organisation: '',
    avatarUrl: '',
  });
  const users = {
    'github:1': person('github', '1', 'alice'),
    'google:2': person('google', '2'),
  };

  it('reads back as the entries it was written from', () => {
    const saved: SavedQueueEntry[] = [
      { type: 'question', topic: 'How (and why)?', userId: 'github:1' },
      { type: 'reply', topic: 'Because: reasons', userId: 'google:2' },
      { type: 'topic', topic: 'Agreed', userId: 'github:1', eom: true, supporters: ['google:2'] },
    ];
    const text = savedQueueAsText(saved, users);
    expect(text.split('\n')).toEqual([
      'Clarifying Question: How (and why)? (alice)',
      'Reply: Because: reasons (google:2)',
      'New Topic: Agreed (EOM) (alice)',
    ]);
    expect(parseSavedQueue(text)).toEqual({
      entries: [
        { type: 'question', topic: 'How (and why)?', asUsername: 'alice' },
        { type: 'reply', topic: 'Because: reasons', asUsername: 'google:2' },
        { type: 'topic', topic: 'Agreed (EOM)', asUsername: 'alice' },
      ],
    });
  });

  it.each(['Not sure about this :(', 'a ( b ( c', '((', 'f(x', ')(', 'f(g(x))', 'half-open [0, 1)'])(
    'reads %j back with its author, whatever its brackets',
    (topic) => {
      const text = savedQueueAsText([{ type: 'topic', topic, userId: 'github:1' }], users);
      expect(parseSavedQueue(text)).toEqual({ entries: [{ type: 'topic', topic, asUsername: 'alice' }] });
    },
  );

  it.each(['', '\n', '  \n\t\n '])('is an empty queue when it is %j', (text) => {
    expect(parseSavedQueue(text)).toEqual({ entries: [] });
  });

  it('may have empty lines, and lines of only whitespace, anywhere', () => {
    expect(parseSavedQueue('\n  \nNew Topic: One\n\n \t \r\n  Reply: Two  \n\n').entries).toEqual([
      { type: 'topic', topic: 'One' },
      { type: 'reply', topic: 'Two' },
    ]);
  });

  it.each(['Just some words', 'Point of Order: No sound', 'New Topic:', '…and 3 more'])(
    'gives %j, which isn’t an entry, and where it is',
    (line) => {
      const before = 'New Topic: One\n\n';
      expect(parseSavedQueue(`${before}  ${line}\nReply: Two\nSomething else`)).toEqual({
        entries: [
          { type: 'topic', topic: 'One' },
          { type: 'reply', topic: 'Two' },
        ],
        invalid: { tooLong: false, text: line, number: 3, start: before.length, end: before.length + 2 + line.length },
      });
    },
  );
});

describe('parseRestoreText', () => {
  it('skips whatever isn’t an entry', () => {
    expect(parseRestoreText('Notes\n\nNew Topic: One (@Alice)\n…and 3 more')).toEqual([
      { type: 'topic', topic: 'One', asUsername: 'Alice' },
    ]);
  });
});

describe('the parts of a line of a queue as text', () => {
  it.each([
    ['Reply: اقتراح 2 (ليلى)', ['Reply: ', 'اقتراح 2', ' (', 'ليلى', ')']],
    ['Clarifying Question: How (and why)? (alice)', ['Clarifying Question: ', 'How (and why)?', ' (', 'alice', ')']],
    ['New Topic: Agreed (EOM) (google:2)', ['New Topic: ', 'Agreed (EOM)', ' (', 'google:2', ')']],
  ])('finds what was written by somebody in “%s”', (line, parts) => {
    expect(queueLineParts(line)).toEqual(parts);
  });

  it.each(['…and 3 more', 'Reply: no author', ''])('takes “%s”, which has no author, for a single part', (line) => {
    expect(queueLineParts(line)).toEqual([line]);
  });
});
