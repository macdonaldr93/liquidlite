import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile, render } from './index.ts';
import { LiquidSyntaxError } from './errors.ts';
import { parse } from './parse.ts';
import { HTML } from './filters/html.ts';
import { renderer } from './template.ts';

vi.mock('./parse.ts', { spy: true });

function parses() {
  return vi.mocked(parse).mock.calls.length;
}

// The cache outlives each test, so every test renders templates of its own.
let unique = 0;
function fresh(template = '{{ name }}') {
  return `${template}<!--${unique++}-->`;
}

/** A render() with caches of its own, which start empty. */
function emptyCache() {
  return renderer(HTML);
}

beforeEach(() => {
  vi.mocked(parse).mockClear();
});

describe('compile', () => {
  it('throws syntax errors immediately', () => {
    expect(() => compile('{% if %}')).toThrow(LiquidSyntaxError);
  });

  it('returns a function that renders many times with different data', () => {
    const greet = compile('Hi {{ name }}');
    expect(greet({ name: 'Ann' })).toBe('Hi Ann');
    expect(greet({ name: 'Bo' })).toBe('Hi Bo');
    expect(greet()).toBe('Hi ');
    expect(parses()).toBe(1);
  });

  it('parses every time, bypassing the cache', () => {
    const template = fresh();
    compile(template);
    compile(template);
    expect(parses()).toBe(2);
  });

  it('escapes output unless escape is false', () => {
    const variables = { html: '<b>' };
    expect(compile('{{ html }}')(variables)).toBe('&lt;b&gt;');
    expect(compile('{{ html }}', { escape: false })(variables)).toBe('<b>');
  });
});

describe('the template cache', () => {
  it('parses a template once for many renders', () => {
    const template = fresh();
    for (let i = 0; i < 1000; i++) {
      expect(render(template, { name: i })).toBe(`${i}${template.slice(10)}`);
    }
    expect(parses()).toBe(1);
  });

  it.each([
    ['without options', undefined],
    ['with options', { escape: false }],
  ])(
    'holds 256 templates %s, dropping the least recently used first',
    (_, options) => {
      const renderFresh = emptyCache();
      const templates = Array.from({ length: 257 }, () => fresh('{{ x }}'));
      for (const template of templates.slice(0, 256)) {
        renderFresh(template, { x: 1 }, options);
      }
      renderFresh(templates[0], { x: 1 }, options);
      expect(parses()).toBe(256);
      renderFresh(templates[256], { x: 1 }, options);
      expect(renderFresh(templates[0], { x: 2 }, options)).toMatch(/^2/);
      expect(parses()).toBe(257);
      expect(renderFresh(templates[1], { x: 3 }, options)).toMatch(/^3/);
      expect(parses()).toBe(258);
    }
  );

  it('keeps the templates in use while many others pass through', () => {
    const renderFresh = emptyCache();
    const hot = Array.from({ length: 200 }, () => fresh('{{ x }}'));
    for (let round = 0; round < 5; round++) {
      for (const template of hot) renderFresh(template, { x: round });
      for (let i = 0; i < 50; i++) renderFresh(fresh('{{ x }}'));
    }
    expect(parses()).toBe(200 + 5 * 50);
  });

  it('caches options without filters by value, checking them each call', () => {
    const template = fresh();
    for (let i = 0; i < 1000; i++) render(template, {}, { escape: false });
    expect(parses()).toBe(1);
    render(template, {}, { escape: false, limits: { depth: 100 } });
    expect(parses()).toBe(1);
    render(template);
    render(template, {}, { escape: false, limits: { depth: 99 } });
    expect(parses()).toBe(3);
    expect(() => render(template, {}, { escape: 'no' } as object)).toThrow(
      TypeError
    );
  });

  it('keeps one template compiled under up to 8 settings', () => {
    const template = fresh();
    function under(depth: number) {
      return { limits: { depth } };
    }
    for (let depth = 1; depth <= 8; depth++) render(template, {}, under(depth));
    render(template, {}, under(1));
    expect(parses()).toBe(8);
    render(template, {}, under(9));
    render(template, {}, under(1));
    expect(parses()).toBe(9);
    render(template, {}, under(2));
    expect(parses()).toBe(10);
  });

  it('keeps templates up to 256,000 characters, and renders longer ones uncached', () => {
    function sized(length: number) {
      const template = fresh('');
      return template + 'x'.repeat(length - template.length);
    }
    const longest = sized(256_000);
    render(longest);
    expect(render(longest)).toBe(longest);
    expect(parses()).toBe(1);
    const tooLong = sized(256_001);
    render(tooLong);
    expect(render(tooLong)).toBe(tooLong);
    expect(parses()).toBe(3);
  });

  it('keeps at most 4,000,000 characters of source, dropping the least recently used', () => {
    const renderFresh = emptyCache();
    const templates = Array.from({ length: 17 }, () =>
      fresh('x'.repeat(249_000))
    );
    for (const template of templates.slice(0, 16)) renderFresh(template);
    renderFresh(templates[0]);
    expect(parses()).toBe(16);
    renderFresh(templates[16]);
    renderFresh(templates[0]);
    expect(parses()).toBe(17);
    renderFresh(templates[1]);
    expect(parses()).toBe(18);
  });

  it('counts each compiled variant of a template toward that source', () => {
    const renderFresh = emptyCache();
    const templates = Array.from({ length: 9 }, () =>
      fresh('x'.repeat(249_000))
    );
    function renderBoth(template: string) {
      renderFresh(template);
      renderFresh(template, {}, { escape: false });
    }
    for (const template of templates.slice(0, 8)) renderBoth(template);
    renderBoth(templates[0]);
    expect(parses()).toBe(16);
    renderFresh(templates[8]);
    renderBoth(templates[0]);
    expect(parses()).toBe(17);
    renderFresh(templates[1]);
    expect(parses()).toBe(18);
  });

  it('counts a template under more settings than it keeps only once each', () => {
    const renderFresh = emptyCache();
    const kept = fresh('x'.repeat(210_000));
    const rotated = fresh('x'.repeat(200_000));
    for (let i = 0; i < 40; i++) {
      renderFresh(rotated, {}, { limits: { work: 1000 + (i % 9) } });
      renderFresh(kept);
    }
    const parsed = vi.mocked(parse).mock.calls.map(([source]) => source);
    expect(parsed.filter((source) => source === kept)).toHaveLength(1);
  });

  it('reads inline options afresh on each call', () => {
    const template = fresh('{{ html }}');
    const options = { escape: false };
    expect(render(template, { html: '<b>' }, options)).toMatch(/^<b>/);
    options.escape = true;
    expect(render(template, { html: '<b>' }, options)).toMatch(/^&lt;b&gt;/);
  });

  it('caches templates per filters object, read once', () => {
    const template = fresh('{{ html | tag }}');
    const filters = { tag: () => '<b>' };
    for (let i = 0; i < 1000; i++) render(template, {}, { filters });
    expect(parses()).toBe(1);
    filters.tag = () => 'changed';
    expect(render(template, {}, { filters })).toMatch(/^&lt;b&gt;/);
    expect(parses()).toBe(1);
  });

  it('reads the other options afresh with filters', () => {
    const template = fresh('{{ html | tag }}');
    const options = { escape: false, filters: { tag: () => '<b>' } };
    expect(render(template, {}, options)).toMatch(/^<b>/);
    options.escape = true;
    expect(render(template, {}, options)).toMatch(/^&lt;b&gt;/);
    options.filters = { tag: () => '<i>' };
    expect(render(template, {}, options)).toMatch(/^&lt;i&gt;/);
    expect(parses()).toBe(3);
  });

  it('compile per filters object, so the same name can mean different filters', () => {
    const template = fresh('{{ a | pick }}');
    const one = { filters: { pick: () => 'one' } };
    const two = { filters: { pick: () => 'two' } };
    expect(render(template, {}, one)).toMatch(/^one/);
    expect(render(template, {}, two)).toMatch(/^two/);
    expect(render(template, {}, one)).toMatch(/^one/);
    expect(parses()).toBe(2);
  });

  // Collecting garbage on demand needs a flag, so a child counts how many of
  // 1000 inline filters survive. The engine can hold on to the last few it
  // called, but a cache that kept them would keep all 1000.
  it('passed inline are not kept alive by the cache', () => {
    const script = fileURLToPath(
      new URL('../test/filter-memory.mjs', import.meta.url)
    );
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '--expose-gc', script],
      { encoding: 'utf8' }
    );
    expect(result.stdout.trim()).toMatch(/^\d+$/);
    expect(Number(result.stdout)).toBeLessThan(10);
  }, 60_000);

  it.each(['a-b?', '_x', 'snake_case', 'X1', 'a--', 'a?'])(
    'can be called by an accepted name such as %s',
    (name) => {
      const filters = { [name]: () => 'ok' };
      expect(render(`{{ 1 | ${name} }}`, {}, { filters })).toBe('ok');
    }
  );

  it('may use names objects inherit', () => {
    const filters = Object.defineProperty(
      { toString: () => 'mine' },
      '__proto__',
      { value: () => 'proto', enumerable: true }
    );
    expect(
      render('{{ a | toString }}{{ a | __proto__ }}', {}, { filters })
    ).toBe('mineproto');
  });
});
