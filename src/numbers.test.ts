import { leadingInteger, toInteger } from './numbers.ts';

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

  it.each([1.5, Number.NaN, Infinity, true, null, [1], { k: 1 }])(
    'rejects %j',
    (value) => {
      expect(toInteger(value)).toBeUndefined();
    }
  );
});
