import {
  add,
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
  it('prints whole numbers as integers, with every digit', () => {
    expect(numberText(42)).toBe('42');
    expect(numberText(-0)).toBe('0');
    expect(numberText(2 ** 70)).toBe('1180591620717411303424');
  });

  it('prints other numbers as floats', () => {
    expect(numberText(1e-7)).toBe('1.0e-07');
    expect(numberText(0.1)).toBe('0.1');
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
    ['1.5', 1.5],
    [' -1.5 ', -1.5],
    ['+1.5', 1],
    ['1.5e3', 1],
    ['1.', 1],
    ['.5', 0],
    ['1_000', 1000],
  ])('reads %j as %d', (text, number) => {
    expect(toNumber(text)).toBe(number);
  });

  it('reads a whole decimal as a float', () => {
    expect(String(toNumber('2.0'))).toBe('2.0');
  });

  it('keeps the digits of big integers', () => {
    expect(toNumber('99999999999999999999')).toBe(99999999999999999999n);
    expect(toNumber(2 ** 60)).toBe(2n ** 60n);
    expect(toNumber(5n)).toBe(5);
  });

  it('takes numbers as they are', () => {
    const float = toFloat(1);
    expect(toNumber(float)).toBe(float);
    expect(toNumber(1.5)).toBe(1.5);
    expect(Object.is(toNumber(-0), 0)).toBe(true);
  });

  it.each([null, undefined, true, [1], { k: 1 }])('reads %j as 0', (value) => {
    expect(toNumber(value)).toBe(0);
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

  it('keeps unsafe integers exact as BigInts', () => {
    expect(toInteger(2 ** 53)).toBe(2n ** 53n);
    expect(toInteger(-(2 ** 60))).toBe(-(2n ** 60n));
  });

  it('rejects floats, even whole ones', () => {
    expect(toInteger(toFloat(2))).toBeUndefined();
  });

  it.each([1.5, Number.NaN, Infinity, true, null, [1], { k: 1 }])(
    'rejects %j',
    (value) => {
      expect(toInteger(value)).toBeUndefined();
    }
  );
});

describe('add()', () => {
  it('adds safe integers as numbers', () => {
    expect(add(2, 3)).toBe(5);
  });

  it('keeps every digit of a sum past 2^53', () => {
    expect(add(Number.MAX_SAFE_INTEGER, 2)).toBe(2n ** 53n + 1n);
    expect(add(2n ** 70n, -(2n ** 70n))).toBe(0);
  });
});
