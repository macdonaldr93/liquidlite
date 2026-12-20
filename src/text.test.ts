import { isPair, isWord, lineColumn } from './text.ts';

describe('isWord()', () => {
  it('takes every ASCII letter, digit and _', () => {
    for (const char of 'azAZ09_') {
      expect(isWord(char.charCodeAt(0))).toBe(true);
    }
    for (const char of '@[`{/:-') {
      expect(isWord(char.charCodeAt(0))).toBe(false);
    }
  });
});

describe('isPair()', () => {
  it('takes a high surrogate followed by a low one', () => {
    expect(isPair('\ud83d\ude00', 0)).toBe(true);
    expect(isPair('\udbff\udfff', 0)).toBe(true);
  });

  it('rejects lone surrogates', () => {
    expect(isPair('\ud800a', 0)).toBe(false);
    expect(isPair('\udc00\udc00', 0)).toBe(false);
    expect(isPair('\ud800', 0)).toBe(false);
  });
});

describe('lineColumn()', () => {
  it('is 1-based', () => {
    expect(lineColumn('ab\ncd', 0)).toEqual({ line: 1, column: 1 });
    expect(lineColumn('ab\ncd', 2)).toEqual({ line: 1, column: 3 });
    expect(lineColumn('ab\ncd', 3)).toEqual({ line: 2, column: 1 });
  });
});
