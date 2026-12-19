import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// `--mode dist` points imports of the public entry at the build, whose
// internal property names are mangled, so a broken build fails the tests.
const entry = fileURLToPath(new URL('src/index.ts', import.meta.url));
const dist = fileURLToPath(new URL('dist/index.js', import.meta.url));

const useDist = {
  name: 'use-dist',
  enforce: 'pre' as const,
  resolveId: (source: string, importer?: string) =>
    importer !== undefined && resolve(dirname(importer), source) === entry
      ? dist
      : null,
};

export default defineConfig(({ mode }) => ({
  plugins: mode === 'dist' ? [useDist] : [],
  test: {
    globals: true,
    // Off by default so `npm test` stays fast; `npm run test:types` runs them.
    typecheck: { include: ['test/**/*.test-d.ts'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: { lines: 95, branches: 90, functions: 95, statements: 95 },
    },
  },
}));
