import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import { replacedWords, typescript } from '../../eslint.config.mjs';

/**
 * The classes that the shared styles take the place of, and what to use instead.
 * Each is a class as `class` describes it, after any variants, such as `hover:`,
 * or only at the start, if `bare`. docs/DESIGN.md explains the styles.
 */
const REPLACED_CLASSES = [
  {
    class: 'rounded(-([trblse]|[tb][lr]|[se][se]))?(-(xs|sm|md|lg|xl|[234]xl))?',
    message:
      'Use a corner named for what has it: `rounded-control`, `rounded-panel`, `rounded-card`, or `rounded-chip` ' +
      '(see index.css). Tailwind’s own sizes do nothing here.',
  },
  {
    // As a dark theme's, it is for text on a light fill, which has no name.
    class: '(hover:|focus:|active:)*text-stone-[6789]00',
    bare: true,
    message:
      'Use a text colour named for what it is for, which has its own dark partner: `text-body`, `text-label`, ' +
      '`text-title`, or `text-strong` (see index.css).',
  },
  {
    class: 'bg-red-[67]00',
    message: 'Use an ActionButton with the look `danger`, or `bg-danger`, which has its own dark partner.',
  },
  {
    class: 'border-l-(own|past|(teal|red)-[0-9]+)',
    message:
      'Use `left-edge-own`, or another `left-edge-*` (see index.css), which is straight on the inside where the row ' +
      'has rounded corners. On the viewer’s own turn, use `ownTurn` from lib/rowStyles.ts.',
  },
  {
    class: 'uppercase',
    message:
      'Use a heading’s style from components/ui/headingStyles.ts. Anything else is written like a sentence, with a ' +
      'capital only at the start.',
  },
  {
    class: 'text-\\[[0-9.]+(px|rem)\\](\\u002f\\S+)?',
    message: 'Use a named text size: `text-tiny`, `text-xs`, `text-caption`, `text-sm`, and up (see index.css).',
  },
  {
    // Not a shadow's, which falls on whatever is there.
    class:
      '(bg|text|ring|outline|fill|stroke|(border|divide)(-[trblxyse])?)-' +
      '(white|black|current|[a-z-]+-[0-9]+)\\u002f[^\\s]+',
    message:
      'Use an opaque colour, as a translucent one is another colour on each surface: a tint from index.css, such as ' +
      '`bg-tint`, `bg-band`, or `bg-notice`, or the palette’s closest.',
  },
];

/** Refuse them in every string, as classes are often put together away from the element that has them. */
const replacedClasses = REPLACED_CLASSES.flatMap(({ class: name, bare, message }) => {
  const pattern = `/(^|\\s${bare ? '' : '|:'})${name}(\\s|$)/`;
  return [
    { selector: `Literal[value=${pattern}]`, message },
    { selector: `TemplateElement[value.raw=${pattern}]`, message },
  ];
});

/** Whoever presses a control that can't be used is told why, which browsers allow only for one that isn't `disabled`. */
const explainedControls = [
  {
    // Elements rather than components, which have lower-case names.
    selector: 'JSXOpeningElement[name.name=/^[a-z]/] > JSXAttribute[name.name="disabled"]',
    message: 'Use `aria-disabled`, with `useReasonHint` to say why the control can’t be used when it is pressed.',
  },
  {
    selector:
      'JSXOpeningElement[name.name=/^[a-z]/] > JSXSpreadAttribute ' +
      ':matches(Property[key.name="disabled"], Property[key.value=/^(aria-)?disabled$/])',
    message: 'Set `disabled` as an attribute of its own, if at all, for the rules about it to apply.',
  },
];

const sharedButton = {
  selector: 'JSXOpeningElement[name.name="button"]',
  message:
    'Use an ActionButton from components/ui, with the `look` of what it is for. Its `unavailable` says why it can’t ' +
    'be used, when it is pressed.',
};

/**
 * A colour added to a style that has its own. Which of the 2 is drawn depends on
 * their order in the built stylesheet, not in the `className`, and may be right
 * in one theme and wrong in another. With a variant, as for a hover, it is fine.
 */
const addedColours = [
  'TemplateLiteral:has(> Identifier[name="textField"])',
  'JSXOpeningElement[name.name=/^(ActionButton|CopyButton)$/]' +
    ':not(:has(> JSXAttribute[name.name="look"][value.value="custom"])) > JSXAttribute[name.name="className"]',
].flatMap((styled) => {
  const pattern =
    '/(^|\\s)(bg|text|border)-' +
    '(white|black|transparent|body|label|title|strong|field|danger|on-accent|tint|chosen|marked|band|notice|urgent|' +
    '[a-z]+-[0-9]+)(\\s|$)/';
  const message =
    'What it is added to has colours of its own, and the stylesheet’s order decides which of the 2 wins. Choose ' +
    'another `look`, or add one in components/ui.';
  return [
    { selector: `${styled} Literal[value=${pattern}]`, message },
    { selector: `${styled} TemplateElement[value.raw=${pattern}]`, message },
  ];
});

/**
 * dnd-kit scales a dragged item to the size of the one it's over, and
 * `CSS.Transform` draws that scale, stretching the item's text out of shape.
 */
const unscaledDrags = {
  object: 'CSS',
  property: 'Transform',
  message: 'Use `CSS.Translate`, so that a dragged item keeps its own size over one of another size.',
};

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [...typescript.extends, reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      ...typescript.rules,
      // Prevent debug noise leaking to production. `warn` and `error` are
      // allowed for diagnostics that should be visible to end-users in the
      // browser console (e.g. socket-rejection warnings in useAdvanceAction).
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-restricted-syntax': [
        'error',
        sharedButton,
        ...explainedControls,
        ...replacedClasses,
        ...addedColours,
        ...replacedWords,
      ],
      'no-restricted-properties': ['error', unscaledDrags],
    },
  },
  {
    // What every other button is drawn by.
    files: ['src/components/ui/ActionButton.tsx'],
    rules: { 'no-restricted-syntax': ['error', ...explainedControls, ...replacedClasses] },
  },
  {
    // Where headings get their capitals.
    files: ['src/components/ui/headingStyles.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // The tests' stand-ins for controls have no look, and nothing to explain.
    files: ['**/*.test.{ts,tsx}', 'src/test/**'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // The service worker is served unbundled, as a classic script running in
    // a service worker's global scope.
    files: ['public/**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: globals.serviceworker,
    },
  },
]);
