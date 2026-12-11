import { describe, it, expect } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { Suspense, type ComponentType } from 'react';
import { lazyPage } from './lazyPage.js';

function ThePage() {
  return <p>The page</p>;
}

/** A load whose code arrives when the test says. */
function controlledLoad() {
  let arrive!: () => void;
  const load = () => new Promise<ComponentType>((resolve) => (arrive = () => resolve(ThePage)));
  return { load, arrive: () => act(async () => arrive()) };
}

// A page drawn before its code has arrived, which appears once it does, is
// tested end to end, by joining a meeting from the home page (see
// e2e/auth-and-home.spec.ts): under `act`, React never draws again what `use`
// suspended on.
describe('lazyPage', () => {
  it('draws a page whose code has arrived at once, never its fallback', async () => {
    const page = lazyPage(() => Promise.resolve(ThePage));
    await page.load();
    let fallbacks = 0;
    function Fallback() {
      fallbacks++;
      return <p>Loading</p>;
    }

    await act(async () => {
      render(
        <Suspense fallback={<Fallback />}>
          <page.Page />
        </Suspense>,
      );
    });
    expect(screen.getByText('The page')).toBeInTheDocument();
    expect(fallbacks).toBe(0);
  });

  it('says when the code has arrived, having started loading it', async () => {
    const { load, arrive } = controlledLoad();
    const page = lazyPage(load);
    const { result } = renderHook(() => page.useLoaded());
    expect(result.current).toBe(false);

    await arrive();
    expect(result.current).toBe(true);
  });

  it('loads the code only once', async () => {
    let loads = 0;
    const page = lazyPage(() => {
      loads++;
      return Promise.resolve(ThePage);
    });
    await Promise.all([page.load(), page.load()]);
    renderHook(() => page.useLoaded());
    expect(loads).toBe(1);
  });
});
