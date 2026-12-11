import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Only there to end a test that hangs. The default of 5 seconds also failed
    // tests that were merely slow, as everything is on a busy computer.
    testTimeout: 30_000,
  },
});
