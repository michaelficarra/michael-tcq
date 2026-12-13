/**
 * Moving a row of a vertical dnd-kit sortable list with the keyboard: each
 * arrow key moves it 1 place, whatever the heights of the rows it passes.
 *
 * dnd-kit's own coordinate getter puts the row at the edge of the one whose
 * place it takes, and `closestCenter` then finds the nearest place by the
 * rows' centres. Beside a row several times taller, the edge is nearer the
 * centre of the row beyond, so the 2 disagree, and a place is skipped or can't
 * be reached. These both go by where the row would rest in each place.
 */

import {
  closestCenter,
  type Active,
  type ClientRect,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core';

type Rects = ReadonlyMap<UniqueIdentifier, ClientRect>;

/** The IDs of the rows of the list that `active` is dragged in, in order. */
const rowsWith = (active: Active): UniqueIdentifier[] => active.data.current?.sortable?.items ?? [];

/**
 * The top of `active`, dragged from among `rows`, once it takes the place of
 * the row with `id`. Rows above it move down to let it in, so it takes that
 * row's top; rows below it move up, so it takes that row's bottom.
 */
function restingTop(rows: UniqueIdentifier[], active: UniqueIdentifier, id: UniqueIdentifier, rects: Rects) {
  const from = rects.get(active);
  const to = rects.get(id);
  if (!from || !to) return null;
  return rows.indexOf(id) <= rows.indexOf(active) ? to.top : to.bottom - from.height;
}

/** A dnd-kit keyboard coordinate getter that moves the dragged row to the next place up or down. */
export const nextPlaceCoordinates: KeyboardCoordinateGetter = (
  event,
  { context: { active, collisionRect, droppableRects, over } },
) => {
  if (event.code !== 'ArrowUp' && event.code !== 'ArrowDown') return undefined;
  event.preventDefault();
  if (!active || !collisionRect) return undefined;
  const rows = rowsWith(active);
  const next = rows[rows.indexOf(over?.id ?? active.id) + (event.code === 'ArrowUp' ? -1 : 1)];
  const top = next === undefined ? null : restingTop(rows, active.id, next, droppableRects);
  return top === null ? undefined : { x: collisionRect.left, y: top };
};

/**
 * A dnd-kit collision detection that, for a row moved with the keyboard, finds
 * the place it would rest nearest to where it is now. One dragged with a
 * pointer takes the place of the row whose centre is nearest.
 */
export const closestPlace: CollisionDetection = (args) => {
  const { active, collisionRect, droppableRects, pointerCoordinates } = args;
  if (pointerCoordinates) return closestCenter(args);
  const rows = rowsWith(active);
  return rows
    .flatMap((id) => {
      const top = restingTop(rows, active.id, id, droppableRects);
      return top === null ? [] : [{ id, distance: Math.abs(top - collisionRect.top) }];
    })
    .sort((a, b) => a.distance - b.distance);
};
