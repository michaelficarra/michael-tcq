import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { useSlidingTabUnderline } from './useSlidingTabUnderline.js';

function Tabs({ active }: { active: 'one' | 'two' }) {
  const { tablistRef, registerTab, indicator } = useSlidingTabUnderline(active);
  return (
    <div ref={tablistRef} role="tablist">
      {(['one', 'two'] as const).map((key) => (
        <span key={key} role="tab" aria-selected={key === active} ref={registerTab(key)}>
          {key}
        </span>
      ))}
      {indicator}
    </div>
  );
}

const underline = () => screen.getByRole('tablist').querySelector('[aria-hidden="true"]')!;
const slides = () => underline().className.includes('transition');

describe('useSlidingTabUnderline', () => {
  it('appears in place when the tablist mounts, even when StrictMode runs its effects twice', () => {
    render(
      <StrictMode>
        <Tabs active="one" />
      </StrictMode>,
    );
    expect(underline()).toHaveStyle({ opacity: '1' });
    expect(slides()).toBe(false);
  });

  it('slides when the active tab changes', () => {
    const { rerender } = render(
      <StrictMode>
        <Tabs active="one" />
      </StrictMode>,
    );
    rerender(
      <StrictMode>
        <Tabs active="two" />
      </StrictMode>,
    );
    expect(slides()).toBe(true);
  });
});
