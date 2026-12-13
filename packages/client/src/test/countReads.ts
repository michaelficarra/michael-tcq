/**
 * A copy of `object` that counts how often its `key` is read, for a test to
 * tell whether the component that draws it was drawn again.
 */
export function countReads<T extends object>(object: T, key: keyof T): { counted: T; reads: () => number } {
  let reads = 0;
  const counted = Object.defineProperty({ ...object }, key, {
    enumerable: true,
    get: () => {
      reads++;
      return object[key];
    },
  });
  return { counted, reads: () => reads };
}
