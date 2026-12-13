import { KeyboardSensor, PointerSensor, useSensor, useSensors, type KeyboardCoordinateGetter } from '@dnd-kit/core';
import { useMemo } from 'react';
import { nextPlaceCoordinates } from '../lib/keyboardPlaces.js';

/**
 * The pointer must move this far before a press becomes a drag, so that one
 * on a row that is its own handle can still be a click. A stable reference, so
 * useSensor's internal useMemo doesn't invalidate every render.
 */
const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };

/**
 * How the app's sortable lists are dragged: by pointer, or by keyboard from
 * the drag handle (Space picks an item up, the arrow keys move it, and Space
 * drops it).
 *
 * @param coordinateGetter - Where an arrow key moves the item being dragged: by
 *   default, 1 place along, for a list that uses `closestPlace`. Must be a
 *   stable reference.
 */
export function useDragSensors(coordinateGetter: KeyboardCoordinateGetter = nextPlaceCoordinates) {
  const keyboardOptions = useMemo(() => ({ coordinateGetter }), [coordinateGetter]);
  return useSensors(useSensor(PointerSensor, POINTER_SENSOR_OPTIONS), useSensor(KeyboardSensor, keyboardOptions));
}
