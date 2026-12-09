import { describe, it, expect } from 'vitest';
import { typeAfterQueueMove, type QueueEntryType } from '@tcq/shared';

// Shorthands, highest priority first.
const P: QueueEntryType = 'point-of-order';
const Q: QueueEntryType = 'question';
const R: QueueEntryType = 'reply';
const T: QueueEntryType = 'topic';

describe('typeAfterQueueMove', () => {
  it('keeps the type of an entry moved within its own type', () => {
    expect(typeAfterQueueMove([R, R, T], 0, 1)).toBe(R);
    expect(typeAfterQueueMove([R, T, T], 2, 1)).toBe(T);
  });

  it('moving down past a lower-priority entry adopts its type', () => {
    expect(typeAfterQueueMove([R, R, T, T], 0, 2)).toBe(T);
    expect(typeAfterQueueMove([P, Q, R, T], 0, 1)).toBe(Q);
    expect(typeAfterQueueMove([P, Q, R, T], 0, 3)).toBe(T);
  });

  it('moving down to the end of its own type keeps the type', () => {
    expect(typeAfterQueueMove([R, R, T, T], 0, 1)).toBe(R);
  });

  it('moving up past a higher-priority entry adopts its type', () => {
    expect(typeAfterQueueMove([R, R, T, T], 3, 1)).toBe(R);
    expect(typeAfterQueueMove([P, Q, R, T], 3, 0)).toBe(P);
    expect(typeAfterQueueMove([P, Q, R, T], 3, 2)).toBe(R);
  });

  it('moving up to the start of its own type keeps the type', () => {
    expect(typeAfterQueueMove([R, T, T], 2, 1)).toBe(T);
  });

  it('never raises the priority of an entry moved down, or lowers one moved up', () => {
    // Out of order: a Point of Order below a New Topic. Moving the New Topic
    // down past it leaves it a New Topic, and moving the Point of Order up
    // past it leaves it a Point of Order.
    expect(typeAfterQueueMove([T, P, R], 0, 1)).toBe(T);
    expect(typeAfterQueueMove([T, P, R], 1, 0)).toBe(P);
  });

  it('treats a move to the same position as a move up, as the server does', () => {
    // Only an out-of-order queue can tell the two apart: the entries at or
    // below a New Topic followed by a Clarifying Question include the
    // question, so the topic adopts its type.
    expect(typeAfterQueueMove([T, Q], 0, 0)).toBe(Q);
    expect(typeAfterQueueMove([R, T], 0, 0)).toBe(R);
  });
});
