import { describe, it, expect } from 'vitest';
import data from 'emoji-picker-element-data/en/emojibase/data.json';

// jsdom can't show the picker, so the end-to-end tests cover using it. Here,
// only the data that it offers is checked.
describe('the emoji picker’s data', () => {
  // One emoji introduced in each Emoji version, as Emojibase numbers them.
  // From Emoji 11.0 on, each Emoji version came with the Unicode version of
  // the same number. Before that, 0.6 and 0.7 are the emoji that Unicode 6.0
  // and 7.0 encoded ahead of the first Emoji version, and Emoji 1.0 to 5.0
  // spanned Unicode 8.0 to 10.0. Emoji 2.0, 4.0, 12.1, 13.1, and 15.1 encoded
  // no new characters, only new sequences or existing symbols newly given
  // emoji status, so their entries are of that kind.
  it.each([
    [0.6, '😃'],
    [0.7, '🕳️'],
    [1, '🙃'],
    [2, '🗨️'],
    [3, '🤣'],
    [4, '⚕️'],
    [5, '🤩'],
    [11, '🥳'],
    [12, '🥱'],
    [12.1, '🧑‍🦰'],
    [13, '🥸'],
    [13.1, '😶‍🌫️'],
    [14, '🫠'],
    [15, '🫨'],
    [15.1, '🐦‍🔥'],
    [16, '🫩'],
    [17, '🫪'],
    [18, '🫫'],
  ])('includes those introduced in Emoji %s, such as %s', (version, emoji) => {
    expect(data).toContainEqual(expect.objectContaining({ version, emoji }));
  });
});
