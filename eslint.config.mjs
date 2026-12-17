/**
 * The lint rules for everything but the client, whose own config adds React's
 * to these.
 */

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

/** Lets a name that has to be there, but isn't used, say so with a leading underscore. */
const unusedVars = [
  'error',
  {
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrorsIgnorePattern: '^_',
    ignoreRestSiblings: true,
  },
];

/** What every TypeScript file in the repository is held to. */
export const typescript = {
  extends: [js.configs.recommended, tseslint.configs.recommended],
  rules: { '@typescript-eslint/no-unused-vars': unusedVars },
};

/**
 * Words that people read, and what to say instead. Each is a pattern for text,
 * in which capitals don't matter. docs/DESIGN.md explains them under “Wording”,
 * with the rules that can't be told from the words alone.
 */
const REPLACED_WORDS = [
  {
    words: "(^|[a-z])'([a-z]|\\s)",
    message: 'Use a curly apostrophe: ’.',
  },
  {
    words: '(^|[.:] )(failed to|could not|unable to|cannot|can not)\\s',
    message: 'Say “Couldn’t …”, then why, or what to do. A rule is “You can’t …”.',
  },
  {
    words: 'are you sure',
    message: 'Say what the button does: “This removes it from the agenda for everyone. You can’t undo it.”',
  },
  {
    words: '(^|\\s)(click|tap)(ing)?\\s',
    message: 'Say “press”, as a control may be pressed with a mouse, a finger, or a key.',
  },
  {
    words: '(^|\\s)log(ged|ging)? (in|out)([\\s.,]|$)',
    message: 'Say “sign in” and “sign out”.',
  },
  {
    words: 'queue items?([\\s.,]|$)',
    message: 'Say “entry”, as an item is on the agenda.',
  },
  {
    words: '(^|\\s)(people|persons?|attendees?)([\\s.,]|$)',
    message: 'Say “participant”, or “connection” for each of their open tabs.',
  },
];

/**
 * Refuse them in text, and in strings, which can end up as text. What a
 * developer reads is let be: an error that is thrown, and what is logged.
 */
export const replacedWords = REPLACED_WORDS.flatMap(({ words, message }) => {
  const unread = ':matches(NewExpression, ThrowStatement, CallExpression[callee.object.name="console"])';
  return ['JSXText[value', 'Literal[value', 'TemplateElement[value.raw'].map((text) => ({
    selector: `${text}=/${words}/i]:not(${unread} > *, ${unread} > TemplateLiteral > *)`,
    message,
  }));
});

export default defineConfig([
  globalIgnores(['**/dist', 'test-results', 'playwright-report', '.claude', '.lighthouseci']),
  {
    files: ['**/*.ts'],
    ...typescript,
    languageOptions: { globals: globals.node },
  },
  {
    files: ['packages/*/src/**/*.ts'],
    ignores: ['**/*.test.ts', '**/src/test/**'],
    rules: { 'no-restricted-syntax': ['error', ...replacedWords] },
  },
  {
    files: ['packages/server/**/*.test.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // A step or an assertion that isn't awaited doesn't hold a browser test up,
    // and one that fails may go unnoticed.
    files: ['e2e/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { '@typescript-eslint/no-floating-promises': 'error', '@typescript-eslint/await-thenable': 'error' },
  },
  {
    files: ['**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: { 'no-unused-vars': unusedVars },
  },
  {
    // They hand functions to the browser to run in the page.
    files: ['scripts/screenshots/**/*.mjs', 'scripts/lighthouse/**/*.mjs'],
    languageOptions: { globals: globals.browser },
  },
]);
