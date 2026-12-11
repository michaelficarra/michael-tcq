import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Vitest 4 dropped `dist` from the default exclude list. The server's
    // tsc build emits compiled copies of every test file into dist/, so
    // without this we'd run each test twice.
    exclude: ['**/node_modules/**', 'dist/**'],
    // Only there to end a test that hangs. The default of 5 seconds also failed
    // tests that were merely slow, as everything is on a busy computer.
    testTimeout: 30_000,
  },
});
