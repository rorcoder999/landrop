import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The server is plain ESM JavaScript but imports @landrop/shared, which is
// TypeScript source. Alias it to src so tests run without a build step; the
// published package entry still points at dist for `node` at runtime.
export default defineConfig({
  resolve: {
    alias: {
      '@landrop/shared': fileURLToPath(
        new URL('./packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: [
      'apps/*/test/**/*.test.{js,ts}',
      'packages/*/test/**/*.test.ts',
    ],
    // fsguard tests touch the real filesystem in per-test temp dirs.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
