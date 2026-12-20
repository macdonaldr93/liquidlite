import { thrown } from '../test/helpers.ts';
import { compare, equals, isBlank, isEmpty } from './compare.ts';
import { LiquidRenderError } from './errors.ts';
import { lookup } from './lookup.ts';
import { toOutput, toText } from './print.ts';
import { Range, truthy } from './values.ts';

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
