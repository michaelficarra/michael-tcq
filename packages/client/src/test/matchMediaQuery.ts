/**
 * Test helper that makes `window.matchMedia` say whether one media query
 * matches, for code that checks the viewport in script (see `useMediaQuery`).
 * jsdom has no layout, and the test setup stubs matchMedia to match nothing,
 * so without this every query is false.
 *
 * Returns a function that puts the previous matchMedia back.
 */
export function matchMediaQuery(matchedQuery: string, matches: boolean): () => void {
  const previous = window.matchMedia;
  window.matchMedia = (query: string) => {
    const list = previous(query);
    return query === matchedQuery ? { ...list, matches } : list;
  };
  return () => {
    window.matchMedia = previous;
  };
}
