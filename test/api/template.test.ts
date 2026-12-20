import { limitFailure, thrown } from '../helpers.ts';
import {
  compile,
  LiquidLimitError,
  LiquidSyntaxError,
  render,
  safe,
} from '../../src/index.ts';

// The cache outlives each test, so every test renders templates of its own.
let unique = 0;
function fresh(template: string) {
  return `${template}<!--${unique++}-->`;
}

/** The TypeError `fn` throws. */
function typeError(fn: () => unknown): TypeError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(TypeError);
  return error as TypeError;
}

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

  it.each([
    [5],
    ['name'],
    [true],
    [[]],
    [new String('x')],
    [Object(1n)],
    [() => ({})],
  ])('reject variables of %o', (variables) => {
    const message = 'Variables must be an object';
    const value = variables as unknown as object;
    expect(typeError(() => render('', value)).message).toBe(message);
    expect(typeError(() => compile('')(value)).message).toBe(message);
  });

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
      /^Unknown option "\w+"\. .* use render\(template, variables\)/
    );
  });
});
