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
    },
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
