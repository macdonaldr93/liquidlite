// Smoke-tests the build through the package's own exports map: imports the
// ESM entry, requires the CommonJS entry, and renders a template with each.
// Then checks the dual-package hazard: where Node can require() ES modules,
// require() and import must share one copy of the library; elsewhere each
// still loads its own build. When require(esm) is on, it reruns itself with
// it turned off so both paths are covered. Fails with a message when dist/
// hasn't been built; `npm run test:dist` builds first.
/* eslint-disable @typescript-eslint/no-unsafe-assignment --
   JSON.parse(), import() and require() return any; the JSDoc casts type them. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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

  if (process.features.require_module) {
    // The "module-sync" condition sends require() to the ESM build too.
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
