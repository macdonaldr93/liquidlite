import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// `--mode dist` points imports of the public entries at the build, whose
// internal property names are mangled, so a broken build fails the tests.
const builds = new Map(
  Object.entries({
    'src/index.ts': 'dist/index.js',
    'src/core.ts': 'dist/core.js',
    'src/filters/entry.ts': 'dist/filters.js',
  }).map(([entry, build]) => [
    fileURLToPath(new URL(entry, import.meta.url)),
    fileURLToPath(new URL(build, import.meta.url)),
  ])
);

const useDist = {
  name: 'use-dist',
  enforce: 'pre' as const,
  resolveId: (source: string, importer?: string) =>
    importer === undefined
      ? null
      : (builds.get(resolve(dirname(importer), source)) ?? null),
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
