import { readFileSync } from 'node:fs';

export interface Fixture {
  name: string;
  /** What the row group is called in the output. */
  title: string;
  liquid: string;
  /** The same page written for Handlebars. */
  handlebars: string;
  variables: Record<string, unknown>;
  /** What Shopify's liquid gem printed, recorded by bench/record.mjs. */
  shopify: string;
}

function read(file: string): string {
  return readFileSync(new URL(`fixtures/${file}`, import.meta.url), 'utf8');
}

export const FIXTURE_NAMES = ['card', 'listing', 'page', 'document'] as const;

const TITLES: Record<(typeof FIXTURE_NAMES)[number], string> = {
  card: 'product card: outputs, filters and if',
  listing: 'listing: a for loop over 100 products',
  page: 'order page: assign, capture and case',
  document: 'document: 7.9 kB of text with scattered outputs',
};

export const FIXTURES: Fixture[] = FIXTURE_NAMES.map((name) => ({
  name,
  title: TITLES[name],
  liquid: read(`${name}.liquid`),
  handlebars: read(`${name}.hbs`),
  variables: JSON.parse(read(`${name}.json`)) as Record<string, unknown>,
  shopify: read(`${name}.shopify.html`),
}));
