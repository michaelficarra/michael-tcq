import { expect, type Locator, type Page } from './fixtures.js';

/** The least contrast that WCAG 2 AA accepts, for text and for everything else a control needs in order to be seen. */
export const AA = { text: 4.5, nonText: 3 };

/** The least contrast that WCAG 2 AAA accepts for text, which is what the high contrast themes aim for. */
const AAA_TEXT = 7;

/** The least contrast that text must have in the theme that the page is in. */
async function leastForText(page: Page): Promise<number> {
  const highContrast = await page.locator('html').evaluate((html) => html.matches('.high-contrast'));
  return highContrast ? AAA_TEXT : AA.text;
}

/** What to measure of an element: its text, or an icon in the text's colour, or a part drawn in a colour of its own. */
type Part = 'text' | 'placeholder' | 'background' | 'border' | 'left border' | 'left edge' | 'outline' | 'focus ring';

/**
 * The contrast ratio between a part of an element and what is behind it.
 *
 * Reads the colours that the browser resolved and composites them as it
 * paints them, up through each ancestor's background and opacity, so a faded
 * row or a translucent tint counts for what it does to the result. Text and
 * placeholders are measured against the element's own background, and every
 * other part against whatever surrounds the element. Only ancestors are
 * considered: anything else drawn behind the element is missed. The open list
 * of a styled `<select>` is in the top layer, so its options are measured
 * against the list alone, and not against the `<select>` or what that is on.
 *
 * Measures the colours that a change of state, such as a hover, leads to,
 * once the transitions it starts have finished. Throws if the part isn't
 * drawn at all: a border or outline with no width, a left edge (see `leftEdge` in
 * helpers.ts) on a row without one, or a focus ring on an element that neither was focused from the keyboard (see `focusFromKeyboard`) nor holds
 * the control that was.
 */
export async function contrast(element: Locator, part: Part = 'text'): Promise<number> {
  const [{ ratio }] = await element.evaluate(measure, { part, within: false });
  return ratio;
}

/**
 * What `contrast` runs in the page, for one element, or, if `within`, for every
 * visible one inside it that has text of its own. Measuring those all at once
 * keeps a long page, such as a home page that lists every other test's
 * meetings, from taking a round trip to the browser for each.
 */
async function measure(
  root: Element,
  { part, within }: { part: Part; within: boolean },
): Promise<{ ratio: number; text: string }[]> {
  type Colour = [red: number, green: number, blue: number, alpha: number];

  // A state just entered restyles the page at the next frame, and starts
  // its transitions from the colours before it.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  const hasText = (el: Element) =>
    [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
  const elements = within
    ? [...root.querySelectorAll('*')].filter((el) => hasText(el) && el.checkVisibility({ visibilityProperty: true }))
    : [root];

  const drawnWith = new Set<Element>();
  for (const el of elements) {
    for (let node: Element | null = el; node && !drawnWith.has(node); node = node.parentElement) drawnWith.add(node);
  }
  const transitions = [...drawnWith]
    .flatMap((node) => node.getAnimations())
    .filter((animation) => animation instanceof CSSTransition);
  await Promise.allSettled(transitions.map((transition) => transition.finished));

  // A canvas converts any CSS colour, `oklch()` included, to sRGB.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const parsed = new Map<string, Colour>();
  const parse = (colour: string): Colour => {
    let result = parsed.get(colour);
    if (!result) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      result = [r, g, b, a / 255];
      parsed.set(colour, result);
    }
    return result;
  };
  const over = (top: Colour, under: Colour): Colour => {
    const alpha = top[3] + under[3] * (1 - top[3]);
    const mix = (i: number) => (alpha ? (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / alpha : 0);
    return [mix(0), mix(1), mix(2), alpha];
  };
  const fade = ([r, g, b, a]: Colour, opacity: string): Colour => [r, g, b, a * Number(opacity)];

  const page: Colour = [255, 255, 255, 1];

  const luminance = (colour: Colour) => {
    const [r, g, b] = colour.slice(0, 3).map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  return elements.map((el) => {
    const style = getComputedStyle(el);
    // The first colour of the gradient that draws it (see `leftEdge` in helpers.ts).
    const leftEdge = /[a-z]+\([^()]*\)/.exec(getComputedStyle(el, '::before').backgroundImage)?.[0];
    const drawn = {
      border: style.borderBottomStyle !== 'none' && parseFloat(style.borderBottomWidth) > 0,
      'left border': style.borderLeftStyle !== 'none' && parseFloat(style.borderLeftWidth) > 0,
      'left edge': leftEdge !== undefined,
      outline: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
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
        'left edge': leftEdge ?? 'transparent',
        outline: style.outlineColor,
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
      const inList = ancestor !== el && ancestor instanceof HTMLSelectElement;
      const { backgroundColor, opacity } = getComputedStyle(ancestor, inList ? '::picker(select)' : null);
      const background = parse(backgroundColor);
      front = fade(over(front, background), opacity);
      behind = fade(over(behind, background), opacity);
      if (inList) break;
    }

    const [darker, lighter] = [luminance(over(front, page)), luminance(over(behind, page))].sort((a, b) => a - b);
    return { ratio: (lighter + 0.05) / (darker + 0.05), text: el.textContent ?? '' };
  });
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

/**
 * Expect the element's text to have the contrast against its background that
 * the theme promises, 4.5:1 or 7:1, waiting for it to be drawn so.
 */
export async function expectReadable(element: Locator, part: 'text' | 'placeholder' = 'text') {
  const least = await leastForText(element.page());
  await expect
    .poll(() => contrast(element, part), { message: `${part} contrast of ${element}` })
    .toBeGreaterThanOrEqual(least);
}

/**
 * Expect as much of every piece of text within `root`, such as a tab or an open
 * dialog, listing those that fall short. What is drawn in a shadow tree isn't
 * measured, nor are placeholders.
 */
export async function expectAllReadable(root: Locator) {
  const least = await leastForText(root.page());
  await expect(async () => {
    const measured = await root.evaluate(measure, { part: 'text' as const, within: true });
    expect(measured.length).toBeGreaterThan(0);
    expect(measured.filter(({ ratio }) => ratio < least)).toEqual([]);
  }).toPass({ timeout: 10_000 });
}

/**
 * Expect the element's background to hide what is behind it. The contrast of
 * what floats above the page, such as a toast, means little without this: it
 * is measured against the element's ancestors, and not what it covers.
 */
export async function expectOpaque(element: Locator) {
  const alpha = () =>
    element.evaluate((el) => {
      // A canvas converts any CSS colour, `oklch()` included, to sRGB.
      const context = document.createElement('canvas').getContext('2d')!;
      context.fillStyle = getComputedStyle(el).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3] / 255;
    });
  await expect.poll(alpha, { message: `opacity of the background of ${element}` }).toBe(1);
}

/** Expect a part of the element to reach 3:1 against what surrounds it, waiting for it to be drawn so. */
export async function expectVisible(element: Locator, part: Part) {
  await expect
    .poll(() => contrast(element, part), { message: `${part} contrast of ${element}` })
    .toBeGreaterThanOrEqual(AA.nonText);
}
