import {
  depthError,
  limitFailure,
  nested,
  renderError,
  throwingCases,
} from '../test/helpers.ts';
import { compare, equals, isBlank, isEmpty } from './compare.ts';
import { LiquidLimitError } from './errors.ts';
import { DEFAULT_LIMITS, position, swapLimits, withLimits } from './limits.ts';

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
    ['whether text is blank', () => isBlank(' '.repeat(5000))],
    ['whether a hash is empty', () => isEmpty(wide)],
  ])('stops at %s', (_, read) => {
    const error = limitFailure(() =>
      withLimits({ ...DEFAULT_LIMITS, work: 4000 }, read, true)
    );
    expect(error).toMatchObject({ limit: 'work', max: 4000 });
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
