// Records Shopify's output for the golden cases in test/shopify/cases by
// running them all through render.rb in one Ruby process, then writes
// test/shopify/expected. Each case is also rendered as its escapeVariant(),
// which is what escaping mode must print; that result is recorded as
// `escape` when the variant differs. With --check it writes nothing and exits
// 1 if any recorded result differs, so CI fails when cases or the liquid gem
// change without re-recording.
//
// Setup (once): install Ruby 3.3, then in scripts/shopify run
//   bundle config set --local path vendor/bundle && bundle install
// Run `npm run shopify:golden` after adding or changing a case, or after
// bumping the liquid gem, and commit test/shopify/expected with the cases.
// Recording needs bundle on PATH; it isn't supported on Windows.
/* eslint-disable @typescript-eslint/no-unsafe-assignment --
   JSON.parse() returns any; the JSDoc casts type it. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findDuplicateIds, parseCaseFile, variantOf } from './cases.mjs';
import { renderWithShopify } from './ruby.mjs';

const casesDir = fileURLToPath(
  new URL('../../test/shopify/cases/', import.meta.url)
);
const expectedDir = fileURLToPath(
  new URL('../../test/shopify/expected/', import.meta.url)
);
const check = process.argv.includes('--check');

/** @param {string} dir */
const jsonFiles = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith('.json'))
        .sort()
    : [];

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(message);
  process.exit(1);
}

/** @type {Map<string, import('./cases.mjs').GoldenCase[]>} */
const areas = new Map();
try {
  for (const file of jsonFiles(casesDir)) {
    areas.set(
      file,
      parseCaseFile(file, readFileSync(`${casesDir}${file}`, 'utf8'))
    );
  }
  findDuplicateIds(areas);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

/** @param {string} id */
const variantId = (id) => `${id} (escape)`;

const batch = [...areas.values()].flat().flatMap((testCase) => {
  const { id, template, variables } = testCase;
  const variant = variantOf(testCase);
  return [
    { id, template, variables },
    ...(variant === undefined
      ? []
      : [{ id: variantId(id), template: variant, variables }]),
  ];
});

/** @type {Record<string, unknown>} */
let results = {};
try {
  results = renderWithShopify(batch);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

/** @type {string[]} */
const drift = [];
if (!check) mkdirSync(expectedDir, { recursive: true });
for (const [file, cases] of areas) {
  const expected = Object.fromEntries(
    cases.map((testCase) => {
      const { id } = testCase;
      const result = /** @type {object} */ (results[id]);
      return [
        id,
        variantOf(testCase) === undefined
          ? result
          : { ...result, escape: results[variantId(id)] },
      ];
    })
  );
  const path = `${expectedDir}${file}`;
  if (!check) {
    writeFileSync(path, `${JSON.stringify(expected, null, 2)}\n`);
    continue;
  }
  /** @type {Record<string, unknown>} */
  let recorded = {};
  try {
    if (existsSync(path)) recorded = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(
      `expected/${file}: invalid JSON; run \`npm run shopify:golden\` to re-record`
    );
  }
  for (const id of new Set([
    ...Object.keys(expected),
    ...Object.keys(recorded),
  ])) {
    if (JSON.stringify(expected[id]) !== JSON.stringify(recorded[id])) {
      drift.push(id);
    }
  }
}

// Expected files whose case file is gone would otherwise linger unnoticed.
for (const file of jsonFiles(expectedDir)) {
  if (areas.has(file)) continue;
  if (check) drift.push(`${file} (case file removed)`);
  else rmSync(`${expectedDir}${file}`);
}

if (drift.length > 0) {
  console.error(
    `Golden results differ from Shopify; run \`npm run shopify:golden\`:\n  ${drift.join('\n  ')}`
  );
  process.exitCode = 1;
}
