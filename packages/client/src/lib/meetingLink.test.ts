import { describe, it, expect } from 'vitest';
import { meetingIdFromInput, meetingUrl } from './meetingLink.js';

describe('meetingUrl', () => {
  it("links to the meeting page on the given origin, defaulting to this page's", () => {
    expect(meetingUrl('brave-otters-swim-quickly', 'https://tcq.example.com')).toBe(
      'https://tcq.example.com/meeting/brave-otters-swim-quickly',
    );
    expect(meetingUrl('brave-otters-swim-quickly')).toBe(`${window.location.origin}/meeting/brave-otters-swim-quickly`);
  });

  it('encodes the ID', () => {
    expect(meetingUrl('odd id', 'https://tcq.example.com')).toBe('https://tcq.example.com/meeting/odd%20id');
  });
});

describe('meetingIdFromInput', () => {
  it('takes a bare ID as it is, without surrounding whitespace', () => {
    expect(meetingIdFromInput('  brave-otters-swim-quickly \n')).toBe('brave-otters-swim-quickly');
  });

  it.each([
    'https://tcq.example.com/meeting/brave-otters-swim-quickly',
    'http://localhost:5173/meeting/brave-otters-swim-quickly#agenda',
    'https://tcq.example.com/meeting/brave-otters-swim-quickly?ref=chat',
    'https://tcq.example.com/meeting/brave-otters-swim-quickly/',
    'tcq.example.com/meeting/brave-otters-swim-quickly',
    '/meeting/brave-otters-swim-quickly',
    '  https://example.org/meeting/brave-otters-swim-quickly  ',
  ])('takes the ID from the link %j', (link) => {
    expect(meetingIdFromInput(link)).toBe('brave-otters-swim-quickly');
  });

  it.each([
    'Brave-Otters-Swim-Quickly',
    'https://tcq.example.com/meeting/Brave-otters-swim-quickly',
    'HTTPS://TCQ.EXAMPLE.COM/MEETING/BRAVE-OTTERS-SWIM-QUICKLY',
  ])('gives the ID in lower case, as %j is the same one', (input) => {
    expect(meetingIdFromInput(input)).toBe('brave-otters-swim-quickly');
  });

  it("decodes a link's percent-encoded ID", () => {
    expect(meetingIdFromInput('https://tcq.example.com/meeting/odd%20id')).toBe('odd id');
  });

  it('keeps a malformed escape rather than decode it', () => {
    expect(meetingIdFromInput('https://tcq.example.com/meeting/odd%e0id')).toBe('odd%e0id');
  });

  it('takes text with no meeting path as an ID', () => {
    expect(meetingIdFromInput('https://tcq.example.com/')).toBe('https://tcq.example.com/');
  });

  it('reads back the ID of every link meetingUrl builds', () => {
    for (const id of ['brave-otters-swim-quickly', 'odd id', 'a/b?c#d']) {
      expect(meetingIdFromInput(meetingUrl(id))).toBe(id);
    }
  });
});
