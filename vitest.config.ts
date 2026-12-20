import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// `--mode dist` points imports of the public entries at the build, whose
// internal property names are mangled, so a broken build fails the tests.
// `--mode dist-cjs` points them at the CommonJS build.
function builds(extension: string) {
  return new Map(
    Object.entries({
      'src/index.ts': 'dist/index',
      'src/core.ts': 'dist/core',
      'src/filters/entry.ts': 'dist/filters',
    }).map(([entry, build]) => [
      fileURLToPath(new URL(entry, import.meta.url)),
      fileURLToPath(new URL(build + extension, import.meta.url)),
    ])
  );
}

function useDist(extension: string) {
  const entries = builds(extension);
  return {
    name: 'use-dist',
    enforce: 'pre' as const,
    resolveId: (source: string, importer?: string) =>
      importer === undefined
        ? null
        : (entries.get(resolve(dirname(importer), source)) ?? null),
  };
}

// `--mode core` reruns the golden and property suites through the core entry
// with every filter passed in, which must give the same results.
const engine = fileURLToPath(new URL('test/engine.ts', import.meta.url));
const coreEngine = fileURLToPath(
  new URL('test/engine-core.ts', import.meta.url)
);

const useCoreEngine = {
  name: 'use-core-engine',
  enforce: 'pre' as const,
  resolveId: (source: string, importer?: string) =>
    importer !== undefined && resolve(dirname(importer), source) === engine
      ? coreEngine
      : null,
};

const CORE_SUITES = ['test/shopify/golden.test.ts', 'test/properties.test.ts'];

// Modes: dist, core, dist-core for both, and dist-cjs.
export default defineConfig(({ mode }) => ({
  plugins: [
    ...(mode.includes('dist')
      ? [useDist(mode === 'dist-cjs' ? '.cjs' : '.js')]
      : []),
    ...(mode.includes('core') ? [useCoreEngine] : []),
  ],
  test: {
    globals: true,
    // Heavy tests take a few seconds on a slow CI runner under coverage.
    testTimeout: 30_000,
    ...(mode.includes('core') ? { include: CORE_SUITES } : {}),
    ...(mode === 'dist-cjs'
      ? { include: ['test/shopify/golden.test.ts'] }
      : {}),
    // Off by default so `npm test` stays fast; `npm run test:types` runs them.
    typecheck: { include: ['test/**/*.test-d.ts'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: {
        lines: 99.5,
        branches: 98.5,
        functions: 100,
        statements: 99.5,
      },
    },
  },
}));
