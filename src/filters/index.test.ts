import { LiquidLimitError } from '../errors.ts';
import { DEFAULT_LIMITS, swapLimits } from '../limits.ts';
import { ESCAPING, filters, MAX_ARGS } from './index.ts';
import { append, newlineToBr } from './string.ts';

describe('filters', () => {
  it('has no prototype for a filter name to reach', () => {
    expect(Object.getPrototypeOf(filters)).toBeNull();
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(filters[name]).toBeUndefined();
    }
  });

  it('is frozen, as are its companion tables', () => {
    expect(Object.isFrozen(filters)).toBe(true);
    expect(Object.isFrozen(ESCAPING)).toBe(true);
    expect(Object.isFrozen(MAX_ARGS)).toBe(true);
    expect(Object.getPrototypeOf(MAX_ARGS)).toBeNull();
  });

  it('holds the built-in filters', () => {
    expect(Object.keys(filters).sort()).toEqual([
      'abs',
      'append',
      'at_least',
      'at_most',
      'ceil',
      'divided_by',
      'escape',
      'escape_once',
      'floor',
      'h',
      'minus',
      'modulo',
      'newline_to_br',
      'plus',
      'raw',
      'round',
      'times',
    ]);
    expect(filters.h).toBe(filters.escape);
  });

  it('names the filters that leave escaping to the author', () => {
    expect([...ESCAPING].sort()).toEqual(['escape', 'escape_once', 'h', 'raw']);
  });
});

describe('append()', () => {
  it('joins the text of both values', () => {
    expect(append('a', 'b')).toBe('ab');
    expect(append(2, 3)).toBe('23');
    expect(append(undefined, 1.5)).toBe('1.5');
    expect(append('x', null)).toBe('x');
    expect(append([1, ['b']], { k: null })).toBe('[1, ["b"]]{"k"=>nil}');
  });
});

describe('newlineToBr()', () => {
  it('adds <br /> before each line break, dropping the \\r of \\r\\n', () => {
    expect(newlineToBr('<a>\r\nb\n\rc\r')).toBe('<a><br />\nb<br />\n\rc\r');
  });

  it('rejects text past the length limit before adding tags', () => {
    swapLimits({ ...DEFAULT_LIMITS, length: 4 });
    try {
      expect(newlineToBr('\n\n\n\n')).toBe('<br />\n'.repeat(4));
      expect(() => newlineToBr('\n'.repeat(5))).toThrow(LiquidLimitError);
    } finally {
      swapLimits(DEFAULT_LIMITS);
    }
  });

  it('works on the text of any value', () => {
    expect(newlineToBr(undefined)).toBe('');
    expect(newlineToBr(5)).toBe('5');
    expect(newlineToBr([1, '\n'])).toBe('[1, "\\n"]');
  });
});
