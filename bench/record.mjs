import { readFileSync, writeFileSync } from 'node:fs';
import { renderWithShopify } from '../scripts/shopify/ruby.mjs';

const names = ['card', 'listing', 'page', 'document'];
function fixture(/** @type {string} */ file) {
  return new URL(`fixtures/${file}`, import.meta.url);
}

const results = renderWithShopify(
  names.map((id) => ({
    id,
    template: readFileSync(fixture(`${id}.liquid`), 'utf8'),
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- JSON.parse() returns any; the cast types it.
    variables: /** @type {Record<string, unknown>} */ (
      JSON.parse(readFileSync(fixture(`${id}.json`), 'utf8'))
    ),
  }))
);
for (const id of names) {
  const result = results[id];
  if (!('output' in result)) {
    throw new Error(
      `Shopify could not render ${id}: ${JSON.stringify(result)}`
    );
  }
  writeFileSync(fixture(`${id}.shopify.html`), result.output);
}
