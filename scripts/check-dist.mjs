/* eslint-disable @typescript-eslint/no-unsafe-assignment --
   JSON.parse(), import() and require() return any; the JSDoc casts type them. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** @typedef {typeof import('../src/index.ts')} Library */
/** @typedef {{ import: { default: string }, require: { default: string } }} Entry */

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = /** @type {{ name: string, exports: { '.': Entry } }} */ (
  JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
);
const { import: esmEntry, require: cjsEntry } = pkg.exports['.'];
const missing = [esmEntry.default, cjsEntry.default].filter(
  (entry) => !existsSync(`${root}${entry}`)
);

if (missing.length > 0) {
  console.error(`${missing.join(', ')} not built. Run \`npm run test:dist\`.`);
  process.exitCode = 1;
} else {
  // Loaded by package name, so the exports map is what resolves each entry.
  const esm = /** @type {Library} */ (await import(pkg.name));
  smoke(esm);
  console.log(`ESM build OK (${esmEntry.default})`);

  const cjs = /** @type {Library} */ (createRequire(import.meta.url)(pkg.name));
  smoke(cjs);
  console.log('require() OK');

  smoke(await bundled());
  console.log('Bundled for browsers OK');

  if (process.features.require_module) {
    // The "module-sync" condition sends require() to the ESM build too: a
    // second copy wouldn't recognise the first's safe() values or errors.
    // The rerun with require(esm) off checks the CommonJS fallback as well.
    assert.ok(
      cjs.compile === esm.compile,
      'require() and import loaded two copies'
    );
    console.log('require() and import share one copy');
    execFileSync(
      process.execPath,
      ['--no-experimental-require-module', fileURLToPath(import.meta.url)],
      { stdio: 'inherit' }
    );
  } else {
    assert.ok(
      cjs.compile !== esm.compile,
      'require() should load the CommonJS build'
    );
    console.log('require() falls back to the CommonJS build');
  }
}

/**
 * The package as a browser bundler resolves it, bundled and minified the way
 * an app would ship it.
 * @returns {Promise<Library>}
 */
async function bundled() {
  const result = await build({
    stdin: { contents: `export * from '${pkg.name}';`, resolveDir: root },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'error',
  });
  const code = Buffer.from(result.outputFiles[0].contents).toString('base64');
  const library = /** @type {Library} */ (
    await import(`data:text/javascript;base64,${code}`)
  );
  return library;
}

/** @param {Library} library */
function smoke({ compile, render, LiquidError, LiquidSyntaxError }) {
  assert.equal(render('<p>{{ name }}</p>', { name: 'Ryan' }), '<p>Ryan</p>');
  assert.equal(compile('{{ html }}')({ html: '<b>' }), '&lt;b&gt;');
  assert.throws(
    () => compile('{% if %}'),
    (error) =>
      error instanceof LiquidSyntaxError && error instanceof LiquidError
  );
}
