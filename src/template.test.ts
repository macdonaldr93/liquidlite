import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { limitFailure, thrown } from '../test/helpers.ts';
import { compile, render } from './template.ts';
import { LiquidLimitError, LiquidSyntaxError } from './errors.ts';
import { safe } from './escape.ts';
import { parse } from './parse.ts';

vi.mock('./parse.ts', { spy: true });

function parses() {
  return vi.mocked(parse).mock.calls.length;
}

// The cache outlives each test, so every test renders templates of its own.
let unique = 0;
function fresh(template = '{{ name }}') {
  return `${template}<!--${unique++}-->`;
}

/** The TypeError `fn` throws. */
function typeError(fn: () => unknown): TypeError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(TypeError);
  return error as TypeError;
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

describe('render', () => {
  it('equals compile(template)(variables)', () => {
    const template = '{% if a %}{{ a | append: "!" }}{% endif %}';
    for (const variables of [{ a: '<x>' }, { a: false }, {}]) {
      expect(render(template, variables)).toBe(compile(template)(variables));
    }
    const options = { escape: false };
    expect(render(template, { a: '<x>' }, options)).toBe(
      compile(template, options)({ a: '<x>' })
    );
  });

  it('treats null and undefined variables as no variables', () => {
    expect(render('[{{ a }}]', null)).toBe('[]');
    expect(render('[{{ a }}]', undefined)).toBe('[]');
    expect(compile('[{{ a }}]')(null)).toBe('[]');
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
      const templates = Array.from({ length: 257 }, () => fresh());
      for (const template of templates.slice(0, 256)) {
        render(template, {}, options);
      }
      render(templates[0], {}, options);
      expect(parses()).toBe(256);
      render(templates[256], {}, options);
      render(templates[0], {}, options);
      expect(parses()).toBe(257);
      render(templates[1], {}, options);
      expect(parses()).toBe(258);
    }
  );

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
    const templates = Array.from({ length: 17 }, () =>
      fresh('x'.repeat(249_000))
    );
    for (const template of templates.slice(0, 16)) render(template);
    render(templates[0]);
    expect(parses()).toBe(16);
    render(templates[16]);
    render(templates[0]);
    expect(parses()).toBe(17);
    render(templates[1]);
    expect(parses()).toBe(18);
  });

  it('counts each compiled variant of a template toward that source', () => {
    const templates = Array.from({ length: 9 }, () =>
      fresh('x'.repeat(249_000))
    );
    function renderBoth(template: string) {
      render(template);
      render(template, {}, { escape: false });
    }
    for (const template of templates.slice(0, 8)) renderBoth(template);
    renderBoth(templates[0]);
    expect(parses()).toBe(16);
    render(templates[8]);
    renderBoth(templates[0]);
    expect(parses()).toBe(17);
    render(templates[1]);
    expect(parses()).toBe(18);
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
});

/** Runs `run` with `key` set on Object.prototype, as a polluted page would. */
function polluted(key: string, value: unknown, run: () => void): void {
  Object.defineProperty(Object.prototype, key, {
    value,
    configurable: true,
    writable: true,
  });
  try {
    run();
  } finally {
    Reflect.deleteProperty(Object.prototype, key);
  }
}

describe('a polluted Object.prototype', () => {
  const ways = [
    ['render', (t: string, v: object) => render(fresh(t), v)],
    ['render with options', (t: string, v: object) => render(fresh(t), v, {})],
    ['compile', (t: string, v: object) => compile(t)(v)],
    ['compile with options', (t: string, v: object) => compile(t, {})(v)],
  ] as const;

  it.each(ways)('leaves escaping on for %s', (_, run) => {
    polluted('escape', false, () => {
      expect(run('{{ x }}', { x: '<' })).toMatch(/^&lt;/);
    });
  });

  it.each(ways)('adds no filters for %s', (_, run) => {
    polluted('filters', { escape: (input: unknown) => input }, () => {
      expect(run('{{ x | escape }}', { x: '<' })).toMatch(/^&lt;/);
    });
    polluted(
      'shout',
      () => 'X',
      () => {
        expect(() => run('{{ x | shout }}', {})).toThrow(LiquidSyntaxError);
      }
    );
  });

  it.each(ways)('changes no limits for %s', (_, run) => {
    polluted('limits', { length: 1 }, () => {
      expect(run('{{ x }}', { x: 'abc' })).toMatch(/^abc/);
    });
    polluted('length', 1, () => {
      expect(run('{{ x }}', { x: 'abc' })).toMatch(/^abc/);
    });
  });

  it('leaves limits given as an object alone', () => {
    polluted('depth', 1, () => {
      const nested = '{% if a %}{% if a %}{% endif %}{% endif %}';
      expect(compile(nested, { limits: { length: 50 } })()).toBe('');
    });
  });
});

describe('limits', () => {
  it('applies depth while parsing', () => {
    const template = '{% if a %}{% if a %}{% endif %}{% endif %}';
    expect(compile(template, { limits: { depth: 2 } })()).toBe('');
    const error = limitFailure(() =>
      compile(template, { limits: { depth: 1 } })
    );
    expect(error).toMatchObject({ limit: 'depth', max: 1 });
  });

  it('applies length while rendering', () => {
    const short = compile('{{ s }}', { limits: { length: 7 } });
    expect(short({ s: 'abcdefg' })).toBe('abcdefg');
    const error = thrown(() => short({ s: 'abcdefgh' }));
    expect(error).toMatchObject({ limit: 'length', max: 7 });
  });

  it('are fixed when the template compiles', () => {
    const limits = { length: 7 };
    const short = compile('{{ s }}', { limits });
    limits.length = 100;
    expect(() => short({ s: 'abcdefgh' })).toThrow(LiquidLimitError);
  });

  it('are restored after a render, even one that throws', () => {
    const short = compile('{{ s }}', { limits: { length: 7 } });
    expect(() => short({ s: 'abcdefgh' })).toThrow(LiquidLimitError);
    expect(render('{{ s }}', { s: 'abcdefgh' })).toBe('abcdefgh');
  });

  it('belong to each template when one renders inside another', () => {
    const short = compile('{{ s }}', { limits: { length: 7 } });
    const outer = compile('{{ s | short }}-{{ long }}', {
      filters: { short: (s: unknown) => short({ s }) },
    });
    expect(outer({ s: 'ab', long: 'abcdef' })).toBe('ab-abcdef');
    expect(() => outer({ s: 'abcdefgh' })).toThrow(LiquidLimitError);
  });
});

describe('custom filters', () => {
  function shout(input: unknown) {
    return String(input).toUpperCase();
  }

  it('resolve by name when the template compiles', () => {
    expect(render('{{ a | shout }}', { a: 'hi' }, { filters: { shout } })).toBe(
      'HI'
    );
  });

  it('override built-in filters', () => {
    const filters = { append: () => 'mine' };
    expect(render('{{ a | append: "b" }}', {}, { filters })).toBe('mine');
  });

  it('skip the argument count check', () => {
    const filters = { shout, join: (...args: unknown[]) => args.length };
    expect(render('{{ a | shout: 1, 2 }}', { a: 'x' }, { filters })).toBe('X');
    expect(render('{{ a | join: 1, 2 }}', {}, { filters })).toBe('3');
  });

  it('have their result escaped unless it is safe', () => {
    const filters = { tag: () => '<b>', html: () => safe('<b>') };
    expect(render('{{ a | tag }}{{ a | html }}', {}, { filters })).toBe(
      '&lt;b&gt;<b>'
    );
  });

  it('are fixed when the template compiles', () => {
    const filters: Record<string, typeof shout> = { shout };
    const template = compile('{{ a | shout }}', { filters });
    filters.shout = () => 'changed';
    expect(template({ a: 'x' })).toBe('X');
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

  it('are not found through a polluted Object.prototype', () => {
    polluted('shout', shout, () => {
      expect(() => compile('{{ a | shout }}', { filters: {} })).toThrow(
        LiquidSyntaxError
      );
    });
  });

  it('leave unknown names, prototype names included, as syntax errors', () => {
    const filters = { shout };
    expect(() => compile('{{ a | nope }}', { filters })).toThrow(
      LiquidSyntaxError
    );
    for (const name of ['constructor', '__proto__', 'toString']) {
      const template = `{{ a | ${name} }}`;
      expect(() => compile(template)).toThrow(LiquidSyntaxError);
      expect(() => compile(template, { filters })).toThrow(LiquidSyntaxError);
    }
  });
});

describe('guards', () => {
  it('reject a template that is not a string', () => {
    const template = 5 as unknown as string;
    expect(typeError(() => compile(template)).message).toBe(
      'Template must be a string'
    );
    typeError(() => render(template));
  });

  it.each([[5], ['name'], [true], [[]], [new String('x')], [Object(1n)]])(
    'reject variables of %o',
    (variables) => {
      const message = 'Variables must be an object';
      const value = variables as unknown as object;
      expect(typeError(() => render('', value)).message).toBe(message);
      expect(typeError(() => compile('')(value)).message).toBe(message);
    }
  );

  it('reject variables that cannot be inspected with their own TypeError', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(typeError(() => render('', proxy)).message).toBe(
      'Variables must be an object'
    );
  });

  it('accept plain objects, null-prototype objects and Maps', () => {
    const bare = Object.assign(Object.create(null) as object, { a: 1 });
    expect(render('{{ a }}', bare)).toBe('1');
    expect(() => render('{{ a }}', new Map())).not.toThrow();
  });

  it('reject a symbol template with their own message', () => {
    const template = Symbol('t') as unknown as string;
    expect(typeError(() => render(template)).message).toBe(
      'Template must be a string'
    );
  });

  it('point compile(template, variables) at render', () => {
    const variables = { name: 'Ryan' } as unknown as object;
    expect(typeError(() => compile('{{ name }}', variables)).message).toMatch(
      /^Unknown option; .* use render\(template, variables\)/
    );
  });
});
