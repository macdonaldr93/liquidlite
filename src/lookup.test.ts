import { limitFailure, renderError } from '../test/helpers.ts';
import { compare } from './compare.ts';
import { DEFAULT_LIMITS, position, withLimits } from './limits.ts';
import { lookup, loopItems } from './lookup.ts';
import { Range } from './values.ts';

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

describe('the work limit on reads that take time in their size', () => {
  const wide = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [`k${i}`, i])
  );

  it.each([
    ['the size of text', () => lookup('é'.repeat(5000), 'size', true)],
    ['the size of a hash', () => lookup(wide, 'size', true)],
    ['the first pair of a hash', () => lookup(wide, 'first', true)],
  ])('stops at %s', (_, read) => {
    const error = limitFailure(() =>
      withLimits({ ...DEFAULT_LIMITS, work: 4000 }, read, true)
    );
    expect(error).toMatchObject({ limit: 'work', max: 4000 });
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
