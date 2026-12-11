import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';

/**
 * Render `ui` only as far as the browser would before it next draws the page or
 * handles a click: with whatever layout effects change, but not yet with what
 * other effects and timers do. Testing Library renders inside `act`, which
 * carries on until every effect has had its say, so it can't show a moment in
 * between.
 */
export function renderBeforeEffects(root: Root, ui: ReactNode): void {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    flushSync(() => root.render(ui));
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = before;
  }
}
