import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Node 24 has `Temporal` only behind this flag. Without it, the native
    // path in `src/lib/zonedDateTime.ts` would go untested, since browsers
    // that ship `Temporal` take that path. Drop the flag once the project's
    // Node version ships `Temporal` unflagged.
    execArgv: ['--harmony-temporal'],
  },
});
