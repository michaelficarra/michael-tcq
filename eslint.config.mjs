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

export default defineConfig([
  globalIgnores(['**/dist', 'test-results', 'playwright-report', '.claude']),
  {
    files: ['**/*.ts'],
    ...typescript,
    languageOptions: { globals: globals.node },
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
    files: ['scripts/screenshots/**/*.mjs'],
    languageOptions: { globals: globals.browser },
  },
]);
