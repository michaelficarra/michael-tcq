import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readAddedHere, writeAddedHere } from './addedHere.js';

describe('the entries added in this window', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('are none to begin with', () => {
    expect(readAddedHere()).toEqual(new Set());
  });

  it('are read back as they were written', () => {
    writeAddedHere(new Set(['q1', 'q2']));
    expect(readAddedHere()).toEqual(new Set(['q1', 'q2']));
  });

  it.each(['{not json', 'null', '"q1"', '{"0":"q1"}'])('are none when what is stored is %s', (stored) => {
    writeAddedHere(new Set(['q1']));
    const [key] = Object.keys(sessionStorage);
    sessionStorage.setItem(key, stored);
    expect(readAddedHere()).toEqual(new Set());
  });

  it('leave out anything stored that isn’t an ID', () => {
    writeAddedHere(new Set(['q1']));
    const [key] = Object.keys(sessionStorage);
    sessionStorage.setItem(key, '["q1", 2, null]');
    expect(readAddedHere()).toEqual(new Set(['q1']));
  });

  it('are forgotten, without failing, where there is no storage', () => {
    const refuse = () => {
      throw new DOMException('Denied', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    expect(() => writeAddedHere(new Set(['q1']))).not.toThrow();
    expect(readAddedHere()).toEqual(new Set());
  });
});
