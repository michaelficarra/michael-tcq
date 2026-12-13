import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import { typescript } from '../../eslint.config.mjs';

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
      // Whoever presses a control that can't be used is told why, which browsers
      // allow only for one that isn't `disabled`.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'JSXOpeningElement[name.name="button"] > JSXAttribute[name.name=/^(disabled|aria-disabled)$/]',
          message: 'Use an ActionButton, whose `unavailable` says why the button can’t be used when it is pressed.',
        },
        {
          // Elements rather than components, which have lower-case names.
          selector: 'JSXOpeningElement[name.name=/^(?!button$)[a-z]/] > JSXAttribute[name.name="disabled"]',
          message: 'Use `aria-disabled`, with `useReasonHint` to say why the control can’t be used when it is pressed.',
        },
        {
          selector:
            'JSXOpeningElement[name.name=/^[a-z]/] > JSXSpreadAttribute ' +
            ':matches(Property[key.name="disabled"], Property[key.value=/^(aria-)?disabled$/])',
          message: 'Set `disabled` as an attribute of its own, if at all, for the rules about it to apply.',
        },
      ],
    },
  },
  {
    // ActionButton draws the button that the rule above asks for, and the
    // tests' stand-ins for it have nothing to explain.
    files: ['src/components/ActionButton.tsx', '**/*.test.tsx'],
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
