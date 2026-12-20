import { rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

/**
 * Internal property names, shortened in the build. Each is only ever read as
 * `object.name` on objects the library made, never by a string key, and none
 * is part of the public API or the type declarations. A name that a template
 * or user code can reach, such as a filter, tag, forloop or option name, must
 * never be added: the build would rename it while the tests, which run the
 * source, still pass.
 */
const INTERNAL_PROPERTIES = [
  'above',
  'args',
  'assigns',
  'below',
  'blank',
  'block',
  'bodies',
  'body',
  'branches',
  'builtins',
  'clauses',
  'close',
  'collection',
  'custom',
  'decodes',
  'digits',
  'end',
  'escapes',
  'expr',
  'filterCaches',
  'fn',
  'forloop',
  'interrupt',
  'items',
  'keepsSafe',
  'keywords',
  'kind',
  'left',
  'names',
  'negate',
  'node',
  'offset',
  'op',
  'open',
  'passCeiling',
  'passes',
  'plainVariables',
  'power',
  'read',
  'resumeAt',
  'reversed',
  'right',
  'root',
  'safe',
  'scale',
  'seen',
  'slot',
  'slots',
  'source',
  'start',
  'subject',
  'table',
  'template',
  'templates',
  'type',
  'usage',
  'variable',
  'variables',
  'workCeiling',
  'workLimit',
  'workSpent',
];

const ENTRIES = {
  index: 'src/index.ts',
  core: 'src/core.ts',
  filters: 'src/filters/entry.ts',
};

/** The CommonJS bundle every CommonJS entry loads: see CJS_ENTRIES. */
const CJS_BUNDLE = 'liquidlite';

const shared = {
  target: 'es2022',
  treeshake: true,
  esbuildOptions(options: { mangleProps?: RegExp }) {
    options.mangleProps = new RegExp(`^(${INTERNAL_PROPERTIES.join('|')})$`);
  },
} as const;

// The configs build at once, so none of them may clean dist itself.
rmSync('dist', { recursive: true, force: true });

/**
 * Each CommonJS entry is one line over this bundle, so the entries share one
 * copy of the code, as the ESM chunks do. Chunks of their own would reach
 * each other through property reads that no minifier can shorten.
 */
const CJS_ENTRIES = Object.keys(ENTRIES).map(
  (name) =>
    [
      `dist/${name}.cjs`,
      `'use strict';\nmodule.exports = require('./${CJS_BUNDLE}.cjs').${name};\n`,
    ] as const
);

export default defineConfig([
  {
    ...shared,
    entry: ENTRIES,
    format: 'esm',
    // One copy of the shared code, so a filter from one entry is a built-in
    // in another, and safe() values and errors are the same classes in each.
    splitting: true,
    dts: { compilerOptions: { stripInternal: true } },
    sourcemap: true,
  },
  {
    ...shared,
    entry: { [CJS_BUNDLE]: 'src/cjs.ts' },
    format: 'cjs',
    sourcemap: true,
    async onSuccess() {
      await Promise.all(
        CJS_ENTRIES.map(([file, code]) => writeFile(file, code))
      );
    },
  },
  {
    entry: ENTRIES,
    format: 'cjs',
    dts: { only: true, compilerOptions: { stripInternal: true } },
  },
]);
