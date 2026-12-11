import { describe, it, expect, vi } from 'vitest';
import { syncAriaInvalid } from './useAriaInvalidSync.js';

/**
 * A form control that matches `:user-invalid` or doesn't. jsdom doesn't
 * implement the pseudo-class, so we stub the element's `.matches` to drive the
 * two branches directly. We use real DOM elements (not plain objects) so the
 * `instanceof` type guard passes.
 */
function controlMatching(tagName: 'input' | 'textarea' | 'select', userInvalid: boolean): HTMLElement {
  const el = document.createElement(tagName);
  vi.spyOn(el, 'matches').mockImplementation((selector) => selector === ':user-invalid' && userInvalid);
  return el;
}

describe('syncAriaInvalid', () => {
  it('sets aria-invalid="true" when the control is :user-invalid', () => {
    const el = controlMatching('input', true);
    syncAriaInvalid(el);
    expect(el.getAttribute('aria-invalid')).toBe('true');
  });

  it('removes aria-invalid when the control is no longer :user-invalid', () => {
    const el = controlMatching('input', false);
    el.setAttribute('aria-invalid', 'true'); // previously flagged
    syncAriaInvalid(el);
    expect(el.hasAttribute('aria-invalid')).toBe(false);
  });

  it('leaves a valid, never-flagged field untouched (no aria-invalid="false")', () => {
    const el = controlMatching('input', false);
    syncAriaInvalid(el);
    expect(el.hasAttribute('aria-invalid')).toBe(false);
  });

  it('also handles textarea and select elements', () => {
    const textarea = controlMatching('textarea', true);
    syncAriaInvalid(textarea);
    expect(textarea.getAttribute('aria-invalid')).toBe('true');

    const select = controlMatching('select', true);
    syncAriaInvalid(select);
    expect(select.getAttribute('aria-invalid')).toBe('true');
  });

  it('ignores non-form-control targets', () => {
    const div = document.createElement('div');
    expect(() => syncAriaInvalid(div)).not.toThrow();
    expect(div.hasAttribute('aria-invalid')).toBe(false);
    expect(() => syncAriaInvalid(null)).not.toThrow();
  });
});
