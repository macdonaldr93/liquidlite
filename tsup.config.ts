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
  'clauses',
  'close',
  'collection',
  'custom',
  'decodes',
  'digits',
  'end',
  'escapes',
  'expr',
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

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: { compilerOptions: { stripInternal: true } },
  sourcemap: true,
  clean: true,
  target: 'es2022',
  treeshake: true,
  esbuildOptions(options) {
    options.mangleProps = new RegExp(`^(${INTERNAL_PROPERTIES.join('|')})$`);
  },
});
