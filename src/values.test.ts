import { limitFailure, thrown } from '../test/helpers.ts';
import { compare, equals, isBlank, isEmpty } from './compare.ts';
import { LiquidLimitError, LiquidRenderError } from './errors.ts';
import {
  DEFAULT_LIMITS,
  hasTooManyDigits,
  position,
  swapLimits,
  withLimits,
} from './limits.ts';
import { lookup, loopItems } from './lookup.ts';
import { toOutput, toText } from './print.ts';
import { Range, truthy } from './values.ts';

/** A dotted command such as `.size`, as opposed to `["size"]`. */
function command(name: 'size' | 'first' | 'last') {
  return { name };
}
type Step = string | number | ReturnType<typeof command>;

/** Looks up `steps` from `root`, as a path `root.a[0].size` would. */
function walk(root: unknown, ...steps: Step[]): unknown {
  let value = root;
  for (const step of steps) {
    value =
      typeof step === 'object'
        ? lookup(value, step.name, true)
        : lookup(value, step);
  }
  return value;
}

function depthError(fn: () => unknown): LiquidLimitError {
  const error = limitFailure(fn);
  expect(error.max).toBe(100);
  return error;
}

/** `depth` arrays, each holding the next. */
function nested(depth: number, wrap = (inner: unknown): unknown => [inner]) {
  let value: unknown = 1;
  for (let i = 0; i < depth; i++) value = wrap(value);
  return value;
}

function throwingCases(boom: Error): [string, unknown][] {
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  function trap(): never {
    throw boom;
  }
  return [
    ['ownKeys trap', new Proxy({}, { ownKeys: trap })],
    ['getPrototypeOf trap', new Proxy({}, { getPrototypeOf: trap })],
    ['revoked proxy', revocable.proxy],
    ['proxied Map', new Proxy(new Map(), {})],
    ['fake Map', Object.create(Map.prototype)],
    [
      'throwing getter',
      {
        get x(): unknown {
          return trap();
        },
      },
    ],
  ];
}

function renderError(fn: () => unknown): LiquidRenderError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(LiquidRenderError);
  return error as LiquidRenderError;
}

const prototypeNames = Object.getOwnPropertyNames(Object.prototype).sort();

afterEach(() => {
  const names = Object.getOwnPropertyNames(Object.prototype).sort();
  if (names.join() !== prototypeNames.join()) {
    throw new Error('Object.prototype changed');
  }
});

describe('lookup()', () => {
  it('reads own keys of plain and null-prototype objects', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare.a = 'A';
    expect(walk({ a: { b: 'B' } }, 'a', 'b')).toBe('B');
    expect(walk(bare, 'a')).toBe('A');
    expect(walk({ a: 1 }, 'b')).toBeUndefined();
    expect(walk({ a: 1 }, 'a', 'b')).toBeUndefined();
  });

  it('lets an own key named like a command win over the command', () => {
    const hash = { size: 9, first: 'F', last: 'L' };
    expect(walk(hash, command('size'))).toBe(9);
    expect(walk(hash, command('first'))).toBe('F');
    expect(walk(hash, command('last'))).toBe('L');
  });

  it('applies commands to hashes', () => {
    const hash = { a: 1, b: 2 };
    expect(walk(hash, command('size'))).toBe(2);
    expect(walk(hash, command('first'))).toEqual(['a', 1]);
    expect(walk(hash, command('first'), command('size'))).toBe(2);
    expect(walk(hash, command('last'))).toBeUndefined();
    expect(walk({}, command('first'))).toBeUndefined();
    expect(walk({}, command('size'))).toBe(0);
  });

  it('runs a command only after a dot', () => {
    expect(walk({ a: 1 }, 'size')).toBeUndefined();
    expect(walk([1, 2], 'size')).toBeUndefined();
    expect(walk('abc', 'first')).toBeUndefined();
  });

  it('reads Maps by any key', () => {
    const map = new Map<unknown, unknown>([
      ['a', 1],
      [0, 'zero'],
      ['size', 'S'],
    ]);
    expect(walk(map, 'a')).toBe(1);
    expect(walk(map, 0)).toBe('zero');
    expect(walk(map, 'b')).toBeUndefined();
    expect(walk(map, command('size'))).toBe('S');
    expect(walk(new Map([['k', 2]]), command('size'))).toBe(1);
    expect(walk(new Map([['k', 2]]), command('first'))).toEqual(['k', 2]);
  });

  it('reads arrays by integer index, negative from the end', () => {
    const list = [1, 2, 3];
    expect(walk(list, 0)).toBe(1);
    expect(walk(list, -1)).toBe(3);
    expect(walk(list, -3)).toBe(1);
    expect(walk(list, -4)).toBeUndefined();
    expect(walk(list, 3)).toBeUndefined();
    expect(walk(list, -0)).toBe(1);
    expect(walk(list, 1.5)).toBeUndefined();
    expect(walk(list, '0')).toBeUndefined();
    expect(walk(list, 'length')).toBeUndefined();
  });

  it('applies commands to arrays', () => {
    expect(walk([1, 2, 3], command('size'))).toBe(3);
    expect(walk([1, 2, 3], command('first'))).toBe(1);
    expect(walk([1, 2, 3], command('last'))).toBe(3);
    expect(walk([], command('first'))).toBeUndefined();
    expect(walk([[7, 8]], command('first'), command('last'))).toBe(8);
  });

  it('gives strings only size, first and last, counted in code points', () => {
    expect(walk('abc', 0)).toBeUndefined();
    expect(walk('abc', 'length')).toBeUndefined();
    expect(walk('abc', command('size'))).toBe(3);
    expect(walk('abc', command('first'))).toBe('a');
    expect(walk('abc', command('last'))).toBe('c');
    expect(walk('', command('first'))).toBe('');
    expect(walk('', command('last'))).toBe('');
    expect(walk('😀é😀', command('size'))).toBe(3);
    expect(walk('😀é😀', command('first'))).toBe('😀');
    expect(walk('😀é😀', command('last'))).toBe('😀');
    const lone = '\udc00a\ud800';
    expect(walk(lone, command('size'))).toBe(3);
    expect(walk(lone, command('first'))).toBe('\udc00');
    expect(walk(lone, command('last'))).toBe('\ud800');
  });

  it('gives nil for a command other than size, first or last', () => {
    expect(walk('abc', command('other' as 'size'))).toBeUndefined();
    expect(walk([1], command('other' as 'size'))).toBeUndefined();
  });

  it('gives 8 for size of an integer and bytes for a bigint', () => {
    expect(walk(5, command('size'))).toBe(8);
    expect(walk(5, command('size'), command('size'))).toBe(8);
    expect(walk(2n ** 63n, command('size'))).toBe(8);
    expect(walk(2n ** 64n, command('size'))).toBe(9);
    expect(walk(-(2n ** 70n), command('size'))).toBe(9);
    expect(walk(2n ** 100n, command('size'))).toBe(13);
    expect(walk(1.5, command('size'))).toBeUndefined();
    expect(walk(5, command('first'))).toBeUndefined();
  });

  it('gives nil for keys and commands on nil and booleans', () => {
    expect(walk(undefined, 'a')).toBeUndefined();
    expect(walk(null, command('size'))).toBeUndefined();
    expect(walk(true, command('size'))).toBeUndefined();
  });

  it('never reaches the prototype chain', () => {
    for (const name of [
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'valueOf',
    ]) {
      expect(walk({}, name)).toBeUndefined();
      expect(walk({}, name, 'prototype')).toBeUndefined();
      expect(walk(Object.create(null), name)).toBeUndefined();
      expect(walk([1], name)).toBeUndefined();
      expect(walk('x', name)).toBeUndefined();
      expect(walk(new Map(), name)).toBeUndefined();
    }
    const data = JSON.parse('{"__proto__": {"polluted": 1}}') as unknown;
    expect(walk(data, '__proto__', 'polluted')).toBe(1);
  });

  it('gives nil for class methods and getters', () => {
    class Product {
      get title() {
        return `T${this.price()}`;
      }

      price() {
        return 1;
      }
    }
    const product = new Product();
    expect(walk(product, 'title')).toBeUndefined();
    expect(walk(product, 'price')).toBeUndefined();
    expect(walk(product, 'constructor')).toBeUndefined();
    expect(walk({ product }, 'product', 'title')).toBeUndefined();
  });

  it('converts class instances with toLiquid() before toJSON()', () => {
    class Both {
      toLiquid() {
        return { from: 'liquid' };
      }

      toJSON() {
        return { from: 'json' };
      }
    }
    expect(walk({ x: new Both() }, 'x', 'from')).toBe('liquid');
    expect(walk({ x: new Both() }, 'x')).toEqual({ from: 'liquid' });
  });

  it('reads a class instance through its toJSON()', () => {
    class Money {
      readonly #cents: number;

      constructor(cents: number) {
        this.#cents = cents;
      }

      get amount() {
        return (this.#cents / 100).toFixed(2);
      }

      readonly currency = 'CAD';

      toJSON() {
        return { amount: this.amount, currency: this.currency };
      }
    }
    const variables = { price: new Money(1999) };
    expect(walk(variables, 'price', 'amount')).toBe('19.99');
    expect(walk(variables, 'price', 'currency')).toBe('CAD');
    expect(walk(variables, 'price', 'cents')).toBeUndefined();
  });

  it('calls functions with the owner as this, then continues', () => {
    const owner = {
      name: 'N',
      self(this: { name: string }) {
        return { name: this.name };
      },
      list: () => [1, 2],
    };
    expect(walk(owner, 'self', 'name')).toBe('N');
    expect(walk(owner, 'list', command('size'))).toBe(2);
    expect(walk([() => 'x'], 0)).toBe('x');
    expect(walk(new Map([['f', () => 'm']]), 'f')).toBe('m');
    expect(walk({ f: () => new Date(0) }, 'f')).toBe(
      '1970-01-01T00:00:00.000Z'
    );
  });

  it('wraps throwing callbacks in LiquidRenderError', () => {
    const boom = new Error('secret');
    function throws(): never {
      throw boom;
    }
    const cases: [unknown, string][] = [
      [
        {
          get x() {
            return throws();
          },
        },
        'x',
      ],
      [{ x: throws }, 'x'],
      [
        {
          x: new (class {
            toLiquid = throws;
          })(),
        },
        'x',
      ],
      [
        {
          x: new (class {
            toJSON = throws;
          })(),
        },
        'x',
      ],
    ];
    position.line = 3;
    position.column = 7;
    for (const [object, key] of cases) {
      const error = renderError(() => lookup(object, key));
      expect(error.cause).toBe(boom);
      expect(error.line).toBe(3);
      expect(error.column).toBe(7);
      expect(error.message).toBe('Lookup failed at line 3, column 7');
    }
  });

  it('wraps a throwing Proxy trap', () => {
    const boom = new Error('trap');
    const proxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw boom;
        },
      }
    );
    expect(renderError(() => lookup(proxy, 'a')).cause).toBe(boom);
  });

  it('passes a LiquidRenderError through unwrapped', () => {
    const inner = renderError(() => compare('<', 1, 'a'));
    const error = renderError(() =>
      lookup(
        {
          get x(): unknown {
            throw inner;
          },
        },
        'x'
      )
    );
    expect(error).toBe(inner);
  });
});

describe('a thrown value whose prototype trap throws', () => {
  it('still becomes LiquidRenderError in every export', () => {
    const hostile = {
      get a(): unknown {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- the hostile value under test
        throw new Proxy(
          {},
          {
            getPrototypeOf() {
              throw new Error('boom');
            },
          }
        );
      },
    };
    for (const fn of [
      () => lookup(hostile, 'a'),
      () => equals(hostile, { a: 1 }),
      () => compare('==', hostile, { a: 1 }),
      () => toText(hostile),
      () => toOutput(hostile),
    ]) {
      expect(thrown(fn)).toBeInstanceOf(LiquidRenderError);
    }
  });
});

describe('truthy()', () => {
  it('treats only nil and false as falsy', () => {
    for (const value of [null, undefined, false]) {
      expect(truthy(value)).toBe(false);
    }
    for (const value of [0, '', [], {}, 'false', true, 0n, Number.NaN]) {
      expect(truthy(value)).toBe(true);
    }
  });
});

describe('equals()', () => {
  it('compares scalars without coercion', () => {
    expect(equals(1, 1)).toBe(true);
    expect(equals(0, -0)).toBe(true);
    expect(equals('5', 5)).toBe(false);
    expect(equals(5, '5')).toBe(false);
    expect(equals(1, true)).toBe(false);
    expect(equals(0, false)).toBe(false);
    expect(equals('', null)).toBe(false);
    expect(equals(null, undefined)).toBe(true);
    expect(equals(Number.NaN, Number.NaN)).toBe(false);
  });

  it('compares bigints with numbers by value', () => {
    expect(equals(5n, 5)).toBe(true);
    expect(equals(5, 5n)).toBe(true);
    expect(equals(5n, '5')).toBe(false);
    expect(equals(2n ** 70n, 2n ** 70n)).toBe(true);
    expect(equals(2n ** 53n + 1n, 2 ** 53)).toBe(false);
  });

  it('compares arrays and hashes by value', () => {
    expect(equals([1, [2, 'x']], [1, [2, 'x']])).toBe(true);
    expect(equals([1, 2], [1, 2, 3])).toBe(false);
    expect(equals([1], ['1'])).toBe(false);
    expect(equals({ x: 1, y: [2] }, { y: [2], x: 1 })).toBe(true);
    expect(equals({ x: 1 }, { x: 1, y: null })).toBe(false);
    expect(equals({ x: null }, { y: null })).toBe(false);
    expect(equals({ x: 1 }, new Map([['x', 1]]))).toBe(true);
    expect(equals(new Map([[1, 1]]), { 1: 1 })).toBe(false);
    expect(equals({}, [])).toBe(false);
    expect(equals({ constructor: 1 }, {})).toBe(false);
  });

  it('treats functions in values as nil without calling them', () => {
    const spy = vi.fn(() => 1);
    expect(equals({ f: spy }, { f: null })).toBe(true);
    expect(equals([spy], [1])).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('throws a depth error for values nested past 100', () => {
    expect(equals(nested(100), nested(100))).toBe(true);
    expect(depthError(() => equals(nested(101), nested(101))).limit).toBe(
      'depth'
    );
    function hash(inner: unknown) {
      return { a: inner };
    }
    expect(
      depthError(() => equals(nested(101, hash), nested(101, hash))).limit
    ).toBe('depth');
  });

  it('throws a depth error rather than overflowing on cycles', () => {
    const a: unknown[] = [];
    a.push(a);
    const b: unknown[] = [];
    b.push(b);
    expect(depthError(() => equals(a, b)).limit).toBe('depth');
    const m = new Map<string, unknown>();
    m.set('m', m);
    const n = new Map<string, unknown>();
    n.set('m', n);
    expect(depthError(() => equals(m, n)).limit).toBe('depth');
  });

  it('wraps anything thrown in LiquidRenderError', () => {
    const boom = new Error('secret');
    for (const [, value] of throwingCases(boom)) {
      const error = renderError(() => equals(value, { x: 1 }));
      expect(error.cause).toBeInstanceOf(Error);
      expect(error.message).not.toContain('secret');
    }
  });
});

describe('compare()', () => {
  it('compares by value with == and !=', () => {
    expect(compare('==', [1], [1])).toBe(true);
    expect(compare('!=', '5', 5)).toBe(true);
    expect(compare('!=', 1, 1)).toBe(false);
  });

  it('orders numbers and strings', () => {
    expect(compare('<', '10', '9')).toBe(true);
    expect(compare('>', 2, 1.5)).toBe(true);
    expect(compare('<=', 2, 2)).toBe(true);
    expect(compare('>=', 1, 2)).toBe(false);
    expect(compare('>', 2n ** 70n, 5)).toBe(true);
  });

  it('orders strings by code point, so an emoji comes after U+FF00', () => {
    expect(compare('<', '\uff00', '😀')).toBe(true);
    expect(compare('>', '😀', '\uff00')).toBe(true);
    expect(compare('<=', 'ab', 'ab')).toBe(true);
    expect(compare('>=', 'a', 'ab')).toBe(false);
  });

  it('gives false when either side cannot be ordered', () => {
    expect(compare('<', 1, null)).toBe(false);
    expect(compare('<', null, 1)).toBe(false);
    expect(compare('<', [1], [2])).toBe(false);
    expect(compare('<', { a: 1 }, { a: 2 })).toBe(false);
    expect(compare('>', true, false)).toBe(false);
    expect(compare('<', 'a', [1])).toBe(false);
  });

  it('throws comparing a number with a string, naming only types', () => {
    position.line = 2;
    position.column = 4;
    const error = renderError(() => compare('<', 1, 'a'));
    expect(error.message).toBe(
      'Comparison of Integer with String failed at line 2, column 4'
    );
    expect(renderError(() => compare('>=', 1.5, 'a')).message).toMatch(
      /^Comparison of Float with String failed/
    );
    expect(renderError(() => compare('>', 'a', 1)).message).toMatch(
      /^Comparison of String with Integer failed/
    );
    expect(renderError(() => compare('<', 5n, 'a')).message).toMatch(
      /^Comparison of Integer with String failed/
    );
    expect(renderError(() => compare('<', 'a', 5n)).message).toMatch(
      /^Comparison of String with Integer failed/
    );
    expect(renderError(() => compare('<', 'a', 1.5)).message).toMatch(
      /^Comparison of String with Float failed/
    );
    expect(renderError(() => compare('<', 'a', 10n ** 400n)).message).toMatch(
      /^Comparison of String with Integer failed at/
    );
  });

  it('wraps a throwing getter or toJSON', () => {
    const boom = new Error('secret');
    const hash = {
      get x(): unknown {
        throw boom;
      },
    };
    const date = new (class {
      toJSON(): unknown {
        throw boom;
      }
    })();
    for (const fn of [
      () => compare('==', hash, { x: 1 }),
      () => compare('contains', 'a', date),
      () => compare('contains', 'a', [date]),
    ]) {
      const error = renderError(fn);
      expect(error.cause).toBe(boom);
      expect(error.message).toMatch(/^Comparison with "(==|contains)" failed/);
    }
  });

  it('checks contains on strings, arrays and hash keys', () => {
    expect(compare('contains', 'hello', 'ell')).toBe(true);
    expect(compare('contains', 'hello', 'x')).toBe(false);
    expect(compare('contains', 'a1', 1)).toBe(true);
    expect(compare('contains', 'abc', '')).toBe(true);
    expect(compare('contains', [1, 2], 2)).toBe(true);
    expect(compare('contains', [1, 2], '2')).toBe(false);
    expect(compare('contains', [[1]], [1])).toBe(true);
    expect(compare('contains', '', '')).toBe(true);
    expect(compare('contains', 'a[1]', [1])).toBe(true);
    expect(compare('contains', 'x{"a"=>1}', { a: 1 })).toBe(true);
    expect(compare('contains', { a: null }, 'a')).toBe(true);
    expect(compare('contains', { a: 1 }, 'constructor')).toBe(false);
    expect(compare('contains', new Map([[1, 1]]), 1)).toBe(true);
  });

  it('gives false for contains with nil or false operands', () => {
    expect(compare('contains', 'abc', null)).toBe(false);
    expect(compare('contains', 'false', false)).toBe(false);
    expect(compare('contains', null, 'a')).toBe(false);
    expect(compare('contains', [null], null)).toBe(false);
    expect(compare('contains', 1, 1)).toBe(false);
  });
});

describe('isEmpty() and isBlank()', () => {
  it('matches empty strings, arrays and hashes as empty', () => {
    for (const value of ['', [], {}, Object.create(null), new Map()]) {
      expect(isEmpty(value)).toBe(true);
    }
    for (const value of [null, undefined, false, ' ', [1], { a: 1 }, 0]) {
      expect(isEmpty(value)).toBe(false);
    }
  });

  it('also matches nil, false and whitespace as blank', () => {
    for (const value of [
      null,
      undefined,
      false,
      '',
      ' \n\t\r\f\v',
      [],
      {},
      new Map(),
    ]) {
      expect(isBlank(value)).toBe(true);
    }
    for (const value of [0, true, 'a', '\u00a0', [null], { a: null }]) {
      expect(isBlank(value)).toBe(false);
    }
  });

  it('treats a function as nil without calling it', () => {
    const spy = vi.fn(() => '');
    expect(isBlank(spy)).toBe(true);
    expect(isEmpty(spy)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('wraps anything thrown in LiquidRenderError', () => {
    const boom = new Error('secret');
    for (const [name, value] of throwingCases(boom)) {
      if (name === 'throwing getter') continue;
      for (const fn of [isEmpty, isBlank]) {
        expect(renderError(() => fn(value)).cause).toBeInstanceOf(Error);
      }
    }
  });
});

describe('the work limit on reads that take time in their size', () => {
  const wide = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [`k${i}`, i])
  );

  it.each([
    ['the size of text', () => lookup('é'.repeat(5000), 'size', true)],
    ['the size of a hash', () => lookup(wide, 'size', true)],
    ['the first pair of a hash', () => lookup(wide, 'first', true)],
    ['whether text is blank', () => isBlank(' '.repeat(5000))],
    ['whether a hash is empty', () => isEmpty(wide)],
  ])('stops at %s', (_, read) => {
    const error = limitFailure(() =>
      withLimits({ ...DEFAULT_LIMITS, work: 4000 }, read, true)
    );
    expect(error).toMatchObject({ limit: 'work', max: 4000 });
  });
});

describe('toOutput()', () => {
  it('prints scalars', () => {
    expect(toOutput(null)).toBe('');
    expect(toOutput(undefined)).toBe('');
    expect(toOutput('a')).toBe('a');
    expect(toOutput(true)).toBe('true');
    expect(toOutput(false)).toBe('false');
    expect(toOutput(5)).toBe('5');
    expect(toOutput(-0)).toBe('0');
    expect(toOutput(1.5)).toBe('1.5');
    expect(toOutput(12345678901234567890n)).toBe('12345678901234567890');
    expect(toOutput(Infinity)).toBe('Infinity');
    expect(toOutput(-Infinity)).toBe('-Infinity');
    expect(toOutput(Number.NaN)).toBe('NaN');
    expect(toOutput({ i: Infinity, j: -Infinity, n: Number.NaN })).toBe(
      '{"i"=>Infinity, "j"=>-Infinity, "n"=>NaN}'
    );
  });

  it('flattens arrays and joins them with nothing', () => {
    expect(toOutput([1, [2, null, [3, [true]]], 'a', []])).toBe('123truea');
    expect(toOutput([1, { a: [4, null] }])).toBe('1{"a"=>[4, nil]}');
    const shared = [1];
    expect(toOutput([shared, shared])).toBe('11');
  });

  it('throws on a recursive array', () => {
    const list: unknown[] = [1];
    list.push([list]);
    expect(renderError(() => toOutput(list)).message).toMatch(
      /^Array contains itself/
    );
  });

  it('throws a depth error for values nested past 100', () => {
    expect(toOutput(nested(100))).toBe('1');
    expect(depthError(() => toOutput(nested(101))).limit).toBe('depth');
    expect(depthError(() => toText(nested(101))).limit).toBe('depth');
    expect(
      depthError(() => toOutput(nested(101, (inner) => ({ a: inner })))).limit
    ).toBe('depth');
  });

  it('throws a depth error for a toLiquid that returns a new wrapper', () => {
    class Wrapper {
      toLiquid() {
        return { inner: new Wrapper() };
      }
    }
    expect(depthError(() => toOutput(new Wrapper())).limit).toBe('depth');
    expect(depthError(() => toOutput([new Wrapper()])).limit).toBe('depth');
  });

  it('wraps anything thrown in LiquidRenderError', () => {
    const boom = new Error('secret');
    for (const [, value] of throwingCases(boom)) {
      for (const fn of [toOutput, toText]) {
        expect(renderError(() => fn(value)).cause).toBeInstanceOf(Error);
      }
    }
  });

  it('prints hashes as {key=>value} pairs', () => {
    expect(
      toOutput({
        k: 1,
        n: [1, { z: null }],
        f: 1.5,
        t: true,
        b: 12345678901234567890n,
        e: {},
        l: [],
        u: undefined,
      })
    ).toBe(
      '{"k"=>1, "n"=>[1, {"z"=>nil}], "f"=>1.5, "t"=>true, "b"=>12345678901234567890, "e"=>{}, "l"=>[], "u"=>nil}'
    );
    expect(
      toOutput(
        new Map<unknown, unknown>([
          [1, 2],
          [null, 'x'],
        ])
      )
    ).toBe('{1=>2, nil=>"x"}');
  });

  it('escapes quotes, controls and #{ in strings inside hashes', () => {
    expect(
      toOutput({
        'a"b': 'q"\\',
        c: '\u0000\u0001\u0007\b\t\n\u000b\f\r\u001b\u001f\u007f\u0085\u009f\u00a0é\u2028\u2029😀',
        d: '#{x} #$x #@x #x',
      })
    ).toBe(
      [
        String.raw`{"a\"b"=>"q\"\\", "c"=>"\u0000\u0001\a\b\t\n\v\f\r\e\u001F\u007F\u0085\u009F`,
        '\u00a0é',
        String.raw`\u2028\u2029`,
        '😀',
        String.raw`", "d"=>"\#{x} \#$x \#@x #x"}`,
      ].join('')
    );
  });

  it('prints {...} and [...] for a hash or array that contains itself', () => {
    const hash: Record<string, unknown> = { x: 1 };
    hash.self = hash;
    expect(toOutput(hash)).toBe('{"x"=>1, "self"=>{...}}');
    const list: unknown[] = [1];
    list.push(list);
    expect(toOutput({ l: list })).toBe('{"l"=>[1, [...]]}');
    const shared = { a: 1 };
    expect(toOutput({ p: shared, q: shared })).toBe(
      '{"p"=>{"a"=>1}, "q"=>{"a"=>1}}'
    );
  });

  it('converts a Date, alone or nested, to its ISO string', () => {
    const date = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(toOutput(date)).toBe('2026-01-02T03:04:05.000Z');
    expect(toOutput([date])).toBe('2026-01-02T03:04:05.000Z');
    expect(toOutput({ d: date })).toBe('{"d"=>"2026-01-02T03:04:05.000Z"}');
  });

  it('prints functions as nil without calling them', () => {
    const logout = vi.fn(() => 'logged out');
    const user = { name: 'N', logout };
    expect(toOutput(user)).toBe('{"name"=>"N", "logout"=>nil}');
    expect(toOutput([user, logout])).toBe('{"name"=>"N", "logout"=>nil}');
    expect(toOutput(logout)).toBe('');
    expect(toText(logout)).toBe('');
    expect(toText([logout])).toBe('[nil]');
    expect(logout).not.toHaveBeenCalled();
  });

  it('prints a function that returns itself in a hash as nil', () => {
    function f(): unknown {
      return { f };
    }
    expect(toText(f)).toBe('');
    expect(toText(f())).toBe('{"f"=>nil}');
  });

  it('prints other class instances with toString', () => {
    class Tag {
      toString() {
        return 'tag';
      }
    }
    expect(toOutput(new Tag())).toBe('tag');
  });

  it('wraps a throwing toString, toJSON or getter', () => {
    const boom = new Error('secret');
    function throws(): never {
      throw boom;
    }
    for (const value of [
      new (class {
        toString = throws;
      })(),
      [
        new (class {
          toJSON = throws;
        })(),
      ],
      {
        get x() {
          return throws();
        },
      },
    ]) {
      const error = renderError(() => toOutput(value));
      expect(error.cause).toBe(boom);
      expect(error.message).not.toContain('secret');
    }
  });
});

describe('toText()', () => {
  it('prints arrays in inspect form, unflattened', () => {
    expect(toText([1, 'a', null, [2]])).toBe('[1, "a", nil, [2]]');
    expect(toText('a')).toBe('a');
    expect(toText(null)).toBe('');
  });
});

describe('hasTooManyDigits()', () => {
  afterEach(() => {
    swapLimits(DEFAULT_LIMITS);
  });

  it.each([1, 5, 20, 100, 1000])(
    'counts the decimal digits of BigInts, given a limit of %d',
    (length) => {
      swapLimits({ ...DEFAULT_LIMITS, length });
      const largest = 10n ** BigInt(length) - 1n;
      expect(hasTooManyDigits(largest)).toBe(false);
      expect(hasTooManyDigits(largest + 1n)).toBe(true);
      // The sign isn't a digit.
      expect(hasTooManyDigits(-largest)).toBe(false);
      expect(hasTooManyDigits(-largest - 1n)).toBe(true);
    }
  );
});

describe('the length limit on inspected strings', () => {
  afterEach(() => {
    swapLimits(DEFAULT_LIMITS);
  });

  it('inspects a string as long as the limit', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    expect(toText(['ab"c'])).toBe('["ab\\"c"]');
  });

  it('rejects a longer string before escaping it', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    const long = '"'.repeat(5);
    expect(() => toText([long])).toThrow(LiquidLimitError);
    expect(() => toOutput({ k: long })).toThrow(LiquidLimitError);
    expect(() => compare('contains', 'x', { k: long })).toThrow(
      LiquidLimitError
    );
  });
});

describe('the length limit on walks', () => {
  afterEach(() => {
    swapLimits(DEFAULT_LIMITS);
  });

  it('reads as many items as the limit, and no more', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    expect(equals([1, 2, 3, 4], [1, 2, 3, 4])).toBe(true);
    expect(() => equals([1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).toThrow(
      LiquidLimitError
    );
  });
});

describe('Range', () => {
  it('prints as its bounds, alone or inside other values', () => {
    expect(toOutput(new Range(1, 3))).toBe('1..3');
    expect(toText([new Range(-1, 2n ** 64n)])).toBe(
      '[-1..18446744073709551616]'
    );
  });

  it('counts and steps through its integers', () => {
    expect(new Range(2, 4).length).toBe(3);
    expect(new Range(4, 2).length).toBe(0);
    expect(new Range(2, 4).at(1)).toBe(3);
    const big = new Range(2n ** 64n, 2n ** 64n + 1n);
    expect(big.length).toBe(2);
    expect(big.at(1)).toBe(2n ** 64n + 1n);
  });

  it('gives both bounds one type', () => {
    expect(new Range(1, 2n ** 64n).from).toBe(1n);
  });

  it('counts exactly past 2^53, where its length is a float', () => {
    const huge = new Range(1, 10n ** 400n);
    expect(huge.size).toBe(10n ** 400n);
    expect(huge.length).toBe(Infinity);
    expect(new Range(2n ** 64n, 2n ** 64n + 1n).size).toBe(2);
    expect(new Range(10n ** 400n, 1).size).toBe(0);
    expect(new Range(2, 4).size).toBe(3);
  });

  it('equals a range with the same bounds', () => {
    expect(equals(new Range(1, 3), new Range(1n, 3n))).toBe(true);
    expect(equals(new Range(1, 3), new Range(1, 4))).toBe(false);
    expect(equals(new Range(1, 3), [1, 2, 3])).toBe(false);
    expect(equals([1, 2, 3], new Range(1, 3))).toBe(false);
  });

  it('contains the numbers between its bounds', () => {
    const range = new Range(1, 3);
    expect(compare('contains', range, 2.5)).toBe(true);
    expect(compare('contains', range, 3n)).toBe(true);
    expect(compare('contains', range, 4)).toBe(false);
    expect(compare('contains', range, '2')).toBe(false);
  });

  it('is truthy, and neither empty nor blank', () => {
    expect(truthy(new Range(3, 1))).toBe(true);
    expect(isEmpty(new Range(3, 1))).toBe(false);
    expect(isBlank(new Range(3, 1))).toBe(false);
  });
});

describe('loopItems()', () => {
  function visit(
    collection: unknown,
    start = 0,
    end = Infinity,
    reversed = false,
    most = Infinity
  ) {
    const items = loopItems(collection, start, end, reversed, most);
    return Array.from({ length: Math.min(items.length, 10) }, (_, i) =>
      items.at(i)
    );
  }

  it('slices arrays and ranges, in either order', () => {
    expect(visit([1, 2, 3], 1)).toEqual([2, 3]);
    expect(visit([1, 2, 3], 0, 2)).toEqual([1, 2]);
    expect(visit([1, 2, 3], 2, 1)).toEqual([]);
    expect(visit([1, 2, 3], 0, 2, true)).toEqual([2, 1]);
    expect(visit(new Range(1, 5), 1, 3)).toEqual([2, 3]);
    expect(visit(new Range(1, 5), 1, 3, true)).toEqual([3, 2]);
  });

  it('gives hashes as pairs and a string alone, whatever the indexes', () => {
    expect(visit({ a: 1, b: 2 }, 1)).toEqual([['b', 2]]);
    expect(visit(new Map([[1, 'x']]))).toEqual([[1, 'x']]);
    expect(visit('ab', 5, 0)).toEqual(['ab']);
    expect(visit('', 0)).toEqual([]);
  });

  it('copies only the first items, but counts them all', () => {
    const items = loopItems([1, 2, 3, 4], 0, Infinity, true, 2);
    expect(items.length).toBe(4);
    expect([items.at(0), items.at(1), items.at(2)]).toEqual([4, 3, undefined]);
  });

  it.each([null, undefined, 1, true, new Set([1])])(
    'gives nothing for %s',
    (value) => {
      expect(visit(value)).toEqual([]);
    }
  );
});
