import { describe, expect, it } from 'vitest';
import { tabOfFragment } from './meetingTabs.js';

describe('tabOfFragment', () => {
  it('reads the tab a fragment names', () => {
    expect(tabOfFragment('#queue')).toBe('queue');
  });

  it('reads the tab before the section of it that a fragment names', () => {
    expect(tabOfFragment('#help/now')).toBe('help');
  });

  it('reads a fragment given without its #', () => {
    expect(tabOfFragment('help/now')).toBe('help');
  });

  it('reads nothing from an empty fragment', () => {
    expect(tabOfFragment('')).toBe('');
  });
});
