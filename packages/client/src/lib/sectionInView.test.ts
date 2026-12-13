import { describe, expect, it } from 'vitest';
import { sectionInView, type SectionBox } from './sectionInView.js';

/** A view 600px tall, below a 50px navigation bar, so its middle is at 350. */
const VIEW = { top: 50, bottom: 650 };

/** Sections one after another from `top`, each with the height given, and `gap` between them. */
function stack(top: number, heights: Record<string, number>, gap = 0): SectionBox[] {
  return Object.entries(heights).map(([id, height]) => {
    const box = { id, top, bottom: top + height };
    top = box.bottom + gap;
    return box;
  });
}

describe('sectionInView', () => {
  it('finds the section wholly on the screen, not the one before, whose end is still at the top', () => {
    // As the agenda opens, centred on an item partway through a session.
    expect(sectionInView(stack(-150, { one: 380, two: 400, three: 400 }), VIEW)).toBe('two');
  });

  it('finds the first of several sections wholly on the screen', () => {
    expect(sectionInView(stack(-20, { one: 100, two: 100, three: 100, four: 100 }), VIEW)).toBe('two');
  });

  it('finds a section taller than the view all the way through it', () => {
    const at = (top: number) => sectionInView(stack(top, { one: 1500, two: 1500 }), VIEW);
    expect(at(50)).toBe('one');
    expect(at(-600)).toBe('one');
    // It ends at 351, and then at 349, either side of the middle.
    expect(at(-1149)).toBe('one');
    expect(at(-1151)).toBe('two');
  });

  it('leaves a section for the next once that starts above the middle, though neither is whole', () => {
    expect(sectionInView(stack(-600, { one: 960, two: 700 }), VIEW)).toBe('one');
    expect(sectionInView(stack(-620, { one: 960, two: 700 }), VIEW)).toBe('two');
  });

  it('passes over a section wholly on the screen that starts below the middle', () => {
    expect(sectionInView(stack(-300, { one: 700, two: 100 }), VIEW)).toBe('one');
  });

  it('counts a section that starts exactly at the middle', () => {
    expect(sectionInView(stack(-300, { one: 650, two: 100 }), VIEW)).toBe('two');
  });

  it('allows for edges that fall a fraction of a pixel off the screen', () => {
    expect(sectionInView([{ id: 'one', top: 49.4, bottom: 650.6 }], VIEW)).toBe('one');
    expect(sectionInView(stack(49.4, { one: 200, two: 100 }), VIEW)).toBe('one');
    expect(sectionInView(stack(48, { one: 200, two: 100 }), VIEW)).toBe('two');
  });

  it('gives a gap between sections to the one before it', () => {
    // The first ends at 320, and the second starts at 400, after the middle.
    expect(sectionInView(stack(-380, { one: 700, two: 700 }, 80), VIEW)).toBe('one');
  });

  it('finds none where no section is on the screen', () => {
    expect(sectionInView([], VIEW)).toBeNull();
    expect(sectionInView(stack(700, { one: 100 }), VIEW)).toBeNull();
    expect(sectionInView(stack(-200, { one: 100, two: 100 }), VIEW)).toBeNull();
  });

  it('finds none while the first section has yet to reach the middle', () => {
    expect(sectionInView(stack(400, { one: 100 }), VIEW)).toBeNull();
  });

  describe('where the view can scroll no further', () => {
    const last = stack(-100, { one: 200, two: 150, three: 150, four: 150 });

    it('follows the same rule until a link is followed', () => {
      expect(sectionInView(last, VIEW)).toBe('two');
      expect(sectionInView(last, VIEW, '')).toBe('two');
      expect(sectionInView(last, VIEW, 'elsewhere')).toBe('two');
    });

    it('finds the section whose link was followed, wherever it starts on the screen', () => {
      expect(sectionInView(last, VIEW, 'three')).toBe('three');
      expect(sectionInView(last, VIEW, 'four')).toBe('four');
    });

    it('leaves the section whose link was followed once its start is off the screen', () => {
      expect(sectionInView(last, VIEW, 'one')).toBe('two');
    });
  });
});
