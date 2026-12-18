import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    // Off by default so `npm test` stays fast; `npm run test:types` runs them.
    typecheck: { include: ['test/**/*.test-d.ts'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // src/compile.ts is the 1.x engine, replaced in 2.0.
      exclude: ['src/**/*.test.ts', 'src/compile.ts'],
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
});
