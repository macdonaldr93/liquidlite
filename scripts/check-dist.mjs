/* eslint-disable @typescript-eslint/no-unsafe-assignment --
   JSON.parse(), import() and require() return any; the JSDoc casts type them. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** @typedef {typeof import('../src/index.ts')} Library */
/** @typedef {typeof import('../src/core.ts')} Core */
/** @typedef {typeof import('../src/filters/entry.ts')} Filters */
/** @typedef {{ library: Library, core: Core, filters: Filters }} Entries */
/** @typedef {{ import: { default: string }, require: { default: string } }} Entry */

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = /** @type {{ name: string, exports: Record<string, Entry> }} */ (
  JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
);
const SUBPATHS = Object.keys(pkg.exports).filter(
  (subpath) => subpath !== './package.json'
);
const builds = SUBPATHS.flatMap((subpath) => {
  const { import: esm, require: cjs } = pkg.exports[subpath];
  return [esm.default, cjs.default];
});
const missing = builds.filter((file) => !existsSync(`${root}${file}`));

/** @param {string} subpath */
function specifier(subpath) {
  return `${pkg.name}${subpath.slice(1)}`;
}

if (missing.length > 0) {
  console.error(`${missing.join(', ')} not built. Run \`npm run test:dist\`.`);
  process.exitCode = 1;
} else {
  // Loaded by package name, so the exports map is what resolves each entry.
  const esm = /** @type {Entries} */ ({
    library: await import(specifier('.')),
    core: await import(specifier('./core')),
    filters: await import(specifier('./filters')),
  });
  smoke(esm);
  console.log(
    `ESM builds OK (${builds.filter((f) => f.endsWith('.js')).join(', ')})`
  );

  const require = createRequire(import.meta.url);
  const cjs = /** @type {Entries} */ ({
    library: require(specifier('.')),
    core: require(specifier('./core')),
    filters: require(specifier('./filters')),
  });
  smoke(cjs);
  console.log('require() OK');

  smoke(await bundled());
  console.log('Bundled for browsers OK');

  const shared = [
    cjs.library.compile === esm.library.compile,
    cjs.core.compile === esm.core.compile,
    cjs.filters.upcase === esm.filters.upcase,
  ];
  if (process.features.require_module) {
    // The "module-sync" condition sends require() to the ESM build too: a
    // second copy wouldn't recognise the first's safe() values or errors.
    // The rerun with require(esm) off checks the CommonJS fallback as well.
    assert.deepEqual(
      shared,
      [true, true, true],
      'require() and import loaded two copies'
    );
    console.log('require() and import share one copy');
    execFileSync(
      process.execPath,
      ['--no-experimental-require-module', fileURLToPath(import.meta.url)],
      { stdio: 'inherit' }
    );
  } else {
    assert.deepEqual(
      shared,
      [false, false, false],
      'require() should load the CommonJS build'
    );
    console.log('require() falls back to the CommonJS build');
    assert.throws(
      () =>
        cjs.core.render('', {}, { filters: { upcase: esm.filters.upcase } }),
      new TypeError('Filter "upcase" comes from another copy of liquidlite')
    );
    console.log('A built-in from the other copy throws');
  }
}

/**
 * The package as a browser bundler resolves it, bundled and minified the way
 * an app would ship it.
 * @returns {Promise<Entries>}
 */
async function bundled() {
  const result = await build({
    stdin: {
      contents: [
        `export * as library from '${specifier('.')}';`,
        `export * as core from '${specifier('./core')}';`,
        `export * as filters from '${specifier('./filters')}';`,
      ].join('\n'),
      resolveDir: root,
    },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'error',
  });
  const code = Buffer.from(result.outputFiles[0].contents).toString('base64');
  const entries = /** @type {Entries} */ (
    await import(`data:text/javascript;base64,${code}`)
  );
  return entries;
}

/**
 * Each entry works, and they share one engine: a filter from the filters
 * entry is a built-in in core, and safe() values and errors are the same in
 * each.
 * @param {Entries} entries
 */
function smoke({ library, core, filters }) {
  const { compile, render, LiquidError, LiquidSyntaxError } = library;
  assert.equal(render('<p>{{ name }}</p>', { name: 'Ryan' }), '<p>Ryan</p>');
  assert.equal(compile('{{ html }}')({ html: '<b>' }), '&lt;b&gt;');
  assert.throws(
    () => compile('{% if %}'),
    (error) =>
      error instanceof LiquidSyntaxError && error instanceof LiquidError
  );
  assert.equal(core.render('{{ x | h }}', { x: '<b>' }), '&lt;b&gt;');
  assert.throws(
    () => core.compile('{{ x | upcase }}'),
    (error) => error instanceof LiquidSyntaxError
  );
  const html = library.safe('<b>');
  const options = { filters: { ...filters.all, shout: filters.upcase } };
  assert.equal(core.render('{{ x | shout }}', { x: html }, options), '<B>');
  assert.equal(
    render(
      '{{ x | shout }}',
      { x: html },
      { filters: { shout: filters.upcase } }
    ),
    '<B>'
  );
  assert.equal(
    core.render(
      '{{ x | join: "-" | upcase }}',
      { x: ['a', 'b'] },
      { filters: filters.all }
    ),
    'A-B'
  );
}
