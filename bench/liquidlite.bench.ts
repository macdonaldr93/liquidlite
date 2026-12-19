import { Liquid } from 'liquidjs';
import type { Bench } from 'vitest';
import type * as Liquidlite from '../src/index.ts';
import { FIXTURES } from './fixtures.ts';
import { handlebars } from './handlebars.ts';
import { SCALING } from './scaling.ts';

// Loaded from the build, so the numbers describe what ships. Run
// `npm run build` first (`npm run bench` does).
const { compile, render } = (await import(
  new URL('../dist/index.js', import.meta.url).href
)) as typeof Liquidlite;

const RUN = { time: 2000, warmupTime: 500 };

// Every timed row escapes HTML. liquidjs's cache is off unless asked for, so
// parseAndRenderSync parses on every call.
const liquidjs = new Liquid({ outputEscape: 'escape' });
const liquidjsPlain = new Liquid();

/** Whitespace differs where Handlebars drops lines holding only a block. */
function collapse(html: string): string {
  return html.replaceAll(/\s+/g, ' ').trim();
}

/** Each engine's entity for a character, written the way liquidlite does. */
const ENTITIES: [string, string][] = [
  ['&#34;', '&quot;'],
  ['&#x27;', '&#39;'],
  ['&#x3D;', '='],
  ['&#x60;', '`'],
];
function sameEntities(html: string): string {
  return ENTITIES.reduce((out, [from, to]) => out.replaceAll(from, to), html);
}

interface Row {
  name: string;
  hz: number;
}

/** Each group's rows, printed with their ratio to liquidjs at the end. */
const results: { title: string; rows: Row[] }[] = [];

async function compare(
  title: string,
  bench: Bench,
  rows: Record<string, () => string>
): Promise<void> {
  const registrations = Object.entries(rows).map(([name, fn]) =>
    bench(name, fn)
  );
  const stored = await bench.compare(...registrations, RUN);
  results.push({
    title,
    rows: Object.keys(rows).map((name) => ({
      name,
      hz: stored.get(name).throughput.mean,
    })),
  });
}

describe.each(FIXTURES)('$title', (fixture) => {
  const { liquid, variables } = fixture;

  // The fixtures use no escape filter and capture no special characters,
  // which liquidjs would escape a second time, so with escaping on all three
  // engines print the same page too.
  beforeAll(() => {
    const plain = compile(liquid, { escape: false })(variables);
    expect(plain, 'liquidjs disagrees').toBe(
      liquidjsPlain.parseAndRenderSync(liquid, variables)
    );
    expect(plain, 'Shopify disagrees').toBe(fixture.shopify);
    const noEscape = handlebars.compile(fixture.handlebars, { noEscape: true });
    expect(collapse(noEscape(variables)), 'Handlebars disagrees').toBe(
      collapse(plain)
    );

    const escaped = compile(liquid)(variables);
    const liquidjsEscaped = liquidjs.parseAndRenderSync(
      liquid,
      variables
    ) as string;
    expect(sameEntities(liquidjsEscaped), 'liquidjs escapes').toBe(escaped);
    const handlebarsEscaped = handlebars.compile(fixture.handlebars)(variables);
    expect(
      collapse(sameEntities(handlebarsEscaped)),
      'Handlebars escapes'
    ).toBe(collapse(escaped));
  });

  test('render', { timeout: 600_000 }, async ({ bench }) => {
    const ours = compile(liquid);
    const theirs = liquidjs.parse(liquid);
    const hbs = handlebars.compile(fixture.handlebars);
    await compare(fixture.title, bench, {
      'liquidlite compiled once': () => ours(variables),
      'liquidlite render(), cached': () => render(liquid, variables),
      'liquidlite compile() every call': () => compile(liquid)(variables),
      'liquidjs compiled once': () =>
        liquidjs.renderSync(theirs, variables) as string,
      'liquidjs parseAndRenderSync': () =>
        liquidjs.parseAndRenderSync(liquid, variables) as string,
      'Handlebars compiled once': () => hbs(variables),
    });
  });
});

// Template shapes whose time can grow with the square of their size, each
// parsed on every call so the parser's scaling is timed too.
describe.each(SCALING)('$title', ({ title, template, variables }) => {
  beforeAll(() => {
    expect(compile(template, { escape: false })(variables)).toBe(
      liquidjsPlain.parseAndRenderSync(template, variables)
    );
  });

  test('render', { timeout: 600_000 }, async ({ bench }) => {
    await compare(title, bench, {
      'liquidlite compile() every call': () => compile(template)(variables),
      'liquidjs parseAndRenderSync': () =>
        liquidjs.parseAndRenderSync(template, variables) as string,
    });
  });
});

function calls(hz: number): string {
  return hz.toLocaleString('en-US', { maximumSignificantDigits: 3 });
}

afterAll(() => {
  const lines = results.flatMap(({ title, rows }) => {
    const compiled = rows.find((row) => row.name === 'liquidjs compiled once');
    const cold = rows.find((row) => row.name === 'liquidjs parseAndRenderSync');
    return [
      title,
      ...rows.map(({ name, hz }) => {
        // A cached render() reuses a compiled template, so it is held to
        // liquidjs's compiled-once row, not to its parse-every-call row.
        const base = /once|cached/.test(name) ? compiled : cold;
        const ratio = base ? `${(hz / base.hz).toFixed(2)}x` : '';
        return `  ${name.padEnd(34)}${calls(hz).padStart(12)}  ${ratio}`;
      }),
    ];
  });
  console.log(lines.join('\n'));
});
