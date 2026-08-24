import { defineConfig } from 'vitest/config';

/**
 * Only the pure logic is tested here — the modules under src/lib that carry no
 * React Native import. Screens need a device; these do not, and they are where
 * the consequential bugs live.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
