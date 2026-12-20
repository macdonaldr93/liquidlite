import { limitFailure } from '../test/helpers.ts';
import { DEFAULT_LIMITS, withLimits } from './limits.ts';
import {
  bigText,
  calculate,
  Decimal,
  decimalMath,
  floatOf,
  floatText,
  leadingInteger,
  numberText,
  toFloat,
  toInteger,
  toNumber,
  WholeFloat,
} from './numbers.ts';

describe('floatText()', () => {
  it.each([
    [3, '3.0'],
    [-0, '-0.0'],
    [1.5, '1.5'],
    [-0.5, '-0.5'],
    [0.0001, '0.0001'],
    [0.00001, '1.0e-05'],
    [-0.000015, '-1.5e-05'],
    [1e-7, '1.0e-07'],
    [5e-324, '5.0e-324'],
    [1e14, '100000000000000.0'],
    [999999999999999, '999999999999999.0'],
    [1e15, '1.0e+15'],
    [9999999999999998, '9.999999999999998e+15'],
    [1234567890123456.8, '1234567890123456.8'],
    [1e16, '1.0e+16'],
    [1e21, '1.0e+21'],
    [1.5e300, '1.5e+300'],
    [Infinity, 'Infinity'],
    [-Infinity, '-Infinity'],
    [Number.NaN, 'NaN'],
  ])('prints %d as %s', (value, text) => {
    expect(floatText(value)).toBe(text);
  });
});

describe('numberText()', () => {
  it('prints safe integers as integers', () => {
    expect(numberText(42)).toBe('42');
    expect(numberText(-0)).toBe('0');
  });

  it('prints other numbers as floats, past 2^53 too', () => {
    expect(numberText(1e-7)).toBe('1.0e-07');
    expect(numberText(0.1)).toBe('0.1');
    expect(numberText(2 ** 53)).toBe('9.007199254740992e+15');
    expect(numberText(1e21)).toBe('1.0e+21');
  });
});

describe('toFloat()', () => {
  it('marks whole values, which would otherwise read as integers', () => {
    const float = toFloat(2);
    expect(float).toBeInstanceOf(WholeFloat);
    expect(String(float)).toBe('2.0');
    expect(toFloat(2.5)).toBe(2.5);
    expect(toFloat(Infinity)).toBe(Infinity);
  });

  it('calculates as its value does', () => {
    const float = toFloat(2);
    expect(+float).toBe(2);
    expect(Number(float) * 1.5).toBe(3);
  });
});

describe('toNumber()', () => {
  it.each([
    ['12px', 12],
    [' 3 ', 3],
    ['abc', 0],
    ['', 0],
    ['+1.5', 1],
    ['1.5e3', 1],
    ['1.', 1],
    ['.5', 0],
    ['1_000', 1000],
    ['1_0.5', 10],
  ])('reads %j as the integer %d', (text, number) => {
    expect(toNumber(text)).toBe(number);
  });

  it.each([
    ['1.5', 15, 1],
    [' -1.50 ', -150, 2],
    ['\n2.0\t', 20, 1],
    ['0.1000000000000000000001', 1000000000000000000001n, 22],
  ])('reads %j as an exact decimal', (text, digits, scale) => {
    expect(toNumber(text)).toEqual(new Decimal(digits, scale));
  });

  it('reads a float as the decimal it prints as', () => {
    expect(toNumber(0.1)).toEqual(new Decimal(1, 1));
    expect(toNumber(toFloat(2))).toEqual(new Decimal(2, 0));
    expect(toNumber(1e-7)).toEqual(new Decimal(1, 7));
    expect(toNumber(1.5e300)).toEqual(new Decimal(15, -299));
    expect(toNumber(2 ** 53)).toEqual(new Decimal(9007199254740992n, 0));
    expect(Object.is((toNumber(toFloat(-0)) as Decimal).digits, -0)).toBe(true);
  });

  it('keeps NaN and Infinity, which have no decimal form', () => {
    expect(toNumber(Infinity)).toBe(Infinity);
    expect(toNumber(Number.NaN)).toBeNaN();
  });

  it('keeps the digits of big integers', () => {
    expect(toNumber('99999999999999999999')).toBe(99999999999999999999n);
    expect(toNumber(5n)).toBe(5);
    expect(toNumber(-(2n ** 70n))).toBe(-(2n ** 70n));
  });

  it('takes safe integers as they are', () => {
    expect(toNumber(7)).toBe(7);
    expect(Object.is(toNumber(-0), 0)).toBe(true);
  });

  it.each([null, undefined, true, [1], { k: 1 }])('reads %j as 0', (value) => {
    expect(toNumber(value)).toBe(0);
  });
});

describe('floatOf()', () => {
  it('rounds a decimal to the nearest float', () => {
    expect(floatOf(new Decimal(3, 1))).toBe(0.3);
    expect(floatOf(new Decimal(10n ** 30n + 1n, 30))).toBe(1);
    expect(floatOf(new Decimal(15, -299))).toBe(1.5e300);
    expect(Object.is(floatOf(new Decimal(-0, 1)), -0)).toBe(true);
  });
});

describe('decimalMath()', () => {
  function d(digits: number | bigint, scale: number) {
    return new Decimal(digits, scale);
  }

  it('adds and subtracts at the finer scale', () => {
    expect(decimalMath(d(1, 1), d(2, 1), '+')).toEqual(d(3, 1));
    expect(decimalMath(d(15, 1), d(25, 2), '-')).toEqual(d(125, 2));
  });

  it('multiplies exactly', () => {
    expect(decimalMath(d(11, 1), d(3, 0), '*')).toEqual(d(33, 1));
  });

  it('takes a floored modulo', () => {
    expect(decimalMath(d(7, 0), d(25, 1), '%')).toEqual(d(20, 1));
    expect(decimalMath(d(-7, 0), d(25, 1), '%')).toEqual(d(5, 1));
    expect(Object.is(decimalMath(d(-40, 1), d(2, 0), '%').digits, 0)).toBe(
      true
    );
  });

  it('divides to more digits than a float keeps', () => {
    expect(floatOf(decimalMath(d(1, 0), d(3, 0), '/'))).toBe(1 / 3);
    expect(floatOf(decimalMath(d(-75, 1), d(2, 0), '/'))).toBe(-3.75);
  });

  it('keeps the sign of zero as floats do', () => {
    expect(Object.is(decimalMath(d(-0, 1), d(0, 0), '+').digits, 0)).toBe(true);
    expect(Object.is(decimalMath(d(-0, 1), d(0, 1), '-').digits, -0)).toBe(
      true
    );
    expect(Object.is(decimalMath(d(0, 1), d(-1, 0), '*').digits, -0)).toBe(
      true
    );
  });
});

describe('leadingInteger()', () => {
  it.each([
    ['12px', 12],
    ['  -3', -3],
    ['\n+4', 4],
    ['1_000', 1000],
    ['1__0', 1],
    ['1.9', 1],
    ['-0', 0],
    ['- 3', 0],
    ['abc', 0],
    ['', 0],
  ])('reads %j as %d', (text, integer) => {
    expect(leadingInteger(text)).toBe(integer);
  });

  it('keeps the digits of big integers', () => {
    expect(leadingInteger('99999999999999999999x')).toBe(99999999999999999999n);
    expect(leadingInteger('9007199254740991')).toBe(9007199254740991);
  });
});

describe('toInteger()', () => {
  it.each([
    [' 2 ', 2],
    ['+2', 2],
    ['-1', -1],
    ['1_0', 10],
    ['010', 8],
    ['0_3', 3],
    ['00', 0],
    ['0x1F', 31],
    ['-0x3', -3],
    ['0b11', 3],
    ['0o7', 7],
    ['0d08', 8],
  ])('reads %j as %d', (text, integer) => {
    expect(toInteger(text)).toBe(integer);
  });

  it.each([
    '',
    '2x',
    '1.5',
    '1__0',
    '_1',
    '1_',
    '08',
    '0x',
    '0x_3',
    '0b_1',
    '0b2',
    '1e5',
    '- 1',
    '1\u00a0',
  ])('rejects %j', (text) => {
    expect(toInteger(text)).toBeUndefined();
  });

  it('takes integers as they are', () => {
    expect(toInteger(5)).toBe(5);
    expect(Object.is(toInteger(-0), 0)).toBe(true);
    expect(toInteger(2n ** 70n)).toBe(2n ** 70n);
    expect(toInteger(5n)).toBe(5);
  });

  it('rejects floats, even whole ones', () => {
    expect(toInteger(toFloat(2))).toBeUndefined();
    // Past 2^53 a number has lost its precision, so it reads as a float.
    expect(toInteger(2 ** 53)).toBeUndefined();
  });

  it.each([
    ['1.5', 1.5],
    ['NaN', Number.NaN],
    ['Infinity', Infinity],
    ['true', true],
    ['null', null],
    ['[1]', [1]],
    ['{ k: 1 }', { k: 1 }],
  ])('rejects %s', (_, value) => {
    expect(toInteger(value)).toBeUndefined();
  });
});

describe('calculate()', () => {
  it.each([
    [2, 3, '+', 5],
    [2, 3, '-', -1],
    [4, -3, '*', -12],
    [-7, 2, '/', -4],
    [7, -2, '/', -4],
    [-7, 2, '%', 1],
    [7, -2, '%', -1],
    [6, 3, '%', 0],
  ] as const)('gives %d %s %d as %d', (a, b, op, result) => {
    expect(calculate(a, b, op)).toBe(result);
  });

  it('keeps every digit past 2^53', () => {
    expect(calculate(Number.MAX_SAFE_INTEGER, 2, '+')).toBe(2n ** 53n + 1n);
    expect(calculate(2 ** 30, 2 ** 30, '*')).toBe(2n ** 60n);
    expect(calculate(2n ** 70n, -(2n ** 70n), '+')).toBe(0);
    expect(calculate(-(10n ** 20n) - 1n, 10n ** 20n, '/')).toBe(-2);
    expect(calculate(-(10n ** 20n) - 1n, 10n ** 20n, '%')).toBe(
      10n ** 20n - 1n
    );
  });
});

describe('the work limit on long digits', () => {
  const digits = '9'.repeat(2000);

  it.each([
    ['leadingInteger()', () => leadingInteger(digits)],
    ['toInteger()', () => toInteger(digits)],
    ['toNumber() on a decimal', () => toNumber(`${digits}.5`)],
    ['bigText()', () => bigText(BigInt(digits))],
  ])('stops %s before it converts them', (_, convert: () => unknown) => {
    // 2,000 digits cost 2,400 units, more than the whole limit.
    const error = limitFailure(() =>
      withLimits({ ...DEFAULT_LIMITS, work: 2000 }, convert, true)
    );
    expect(error).toMatchObject({ limit: 'work', max: 2000 });
  });
});
