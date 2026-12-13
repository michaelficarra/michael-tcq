import { expect, type Locator } from './fixtures.js';

/** The least contrast that WCAG 2 AA accepts, for text and for everything else a control needs in order to be seen. */
export const AA = { text: 4.5, nonText: 3 };

/** What to measure of an element: its text, or an icon in the text's colour, or a part drawn in a colour of its own. */
type Part = 'text' | 'placeholder' | 'background' | 'border' | 'left border' | 'focus ring';

/**
 * The contrast ratio between a part of an element and what is behind it.
 *
 * Reads the colours that the browser resolved and composites them as it
 * paints them, up through each ancestor's background and opacity, so a faded
 * row or a translucent tint counts for what it does to the result. Text and
 * placeholders are measured against the element's own background, and every
 * other part against whatever surrounds the element. Only ancestors are
 * considered: anything else drawn behind the element is missed.
 *
 * Measures the colours that a change of state, such as a hover, leads to,
 * once the transitions it starts have finished. Throws if the part isn't
 * drawn at all: a border with no width, or a focus ring on an element that
 * neither was focused from the keyboard (see `focusFromKeyboard`) nor holds
 * the control that was.
 */
export function contrast(element: Locator, part: Part = 'text'): Promise<number> {
  return element.evaluate(async (el, part) => {
    type Colour = [red: number, green: number, blue: number, alpha: number];

    // A state just entered restyles the page at the next frame, and starts
    // its transitions from the colours before it.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const transitions: Animation[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      transitions.push(...node.getAnimations().filter((animation) => animation instanceof CSSTransition));
    }
    await Promise.allSettled(transitions.map((transition) => transition.finished));

    // A canvas converts any CSS colour, `oklch()` included, to sRGB.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const parse = (colour: string): Colour => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: Colour, under: Colour): Colour => {
      const alpha = top[3] + under[3] * (1 - top[3]);
      const mix = (i: number) => (alpha ? (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha : 0);
      return [mix(0), mix(1), mix(2), alpha];
    };
    const fade = ([r, g, b, a]: Colour, opacity: string): Colour => [r, g, b, a * Number(opacity)];

    const style = getComputedStyle(el);
    const drawn = {
      border: style.borderBottomStyle !== 'none' && parseFloat(style.borderBottomWidth) > 0,
      'left border': style.borderLeftStyle !== 'none' && parseFloat(style.borderLeftWidth) > 0,
      'focus ring': style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
    };
    // An element can draw the ring of a control inside it.
    if (part === 'focus ring' && !el.matches(':focus-visible, :has(:focus-visible)')) {
      throw new Error('Not focused from the keyboard');
    }
    if (part in drawn && !drawn[part as keyof typeof drawn]) throw new Error(`No ${part} is drawn`);
    let front = parse(
      {
        text: style.color,
        placeholder: getComputedStyle(el, '::placeholder').color,
        background: style.backgroundColor,
        border: style.borderBottomColor,
        'left border': style.borderLeftColor,
        'focus ring': style.outlineColor,
      }[part],
    );
    let behind: Colour = [0, 0, 0, 0];
    let ancestor: Element | null = el;
    if (part !== 'text' && part !== 'placeholder') {
      front = fade(front, style.opacity);
      ancestor = el.parentElement;
    }
    for (; ancestor; ancestor = ancestor.parentElement) {
      const { backgroundColor, opacity } = getComputedStyle(ancestor);
      const background = parse(backgroundColor);
      front = fade(over(front, background), opacity);
      behind = fade(over(behind, background), opacity);
    }
    const page: Colour = [255, 255, 255, 1];

    const luminance = (colour: Colour) => {
      const [r, g, b] = colour.slice(0, 3).map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [darker, lighter] = [luminance(over(front, page)), luminance(over(behind, page))].sort((a, b) => a - b);
    return (lighter + 0.05) / (darker + 0.05);
  }, part);
}

/**
 * Move focus to `element` with the Tab key, which is how its focus ring comes
 * to be drawn: by stepping back from it with Shift+Tab, and then onto it.
 */
export async function focusFromKeyboard(element: Locator) {
  await element.focus();
  await element.page().keyboard.press('Shift+Tab');
  await element.page().keyboard.press('Tab');
  await expect(element).toBeFocused();
}

/** Expect the element's text to reach 4.5:1 against its background, waiting for it to be drawn so. */
export async function expectReadable(element: Locator, part: 'text' | 'placeholder' = 'text') {
  await expect
    .poll(() => contrast(element, part), { message: `${part} contrast of ${element}` })
    .toBeGreaterThanOrEqual(AA.text);
}

/** Expect a part of the element to reach 3:1 against what surrounds it, waiting for it to be drawn so. */
export async function expectVisible(element: Locator, part: Part) {
  await expect
    .poll(() => contrast(element, part), { message: `${part} contrast of ${element}` })
    .toBeGreaterThanOrEqual(AA.nonText);
}
