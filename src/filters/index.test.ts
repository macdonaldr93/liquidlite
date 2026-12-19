import { ESCAPING, filters, MAX_ARGS } from './index.ts';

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
      'base64_decode',
      'base64_encode',
      'base64_url_safe_decode',
      'base64_url_safe_encode',
      'capitalize',
      'ceil',
      'default',
      'divided_by',
      'downcase',
      'escape',
      'escape_once',
      'floor',
      'h',
      'lstrip',
      'minus',
      'modulo',
      'newline_to_br',
      'plus',
      'prepend',
      'raw',
      'remove',
      'remove_first',
      'remove_last',
      'replace',
      'replace_first',
      'replace_last',
      'round',
      'rstrip',
      'size',
      'slice',
      'split',
      'squish',
      'strip',
      'strip_html',
      'strip_newlines',
      'times',
      'truncate',
      'truncatewords',
      'upcase',
      'url_decode',
      'url_encode',
    ]);
    expect(filters.h).toBe(filters.escape);
  });

  it('names the filters that leave escaping to the author', () => {
    expect([...ESCAPING].sort()).toEqual(['escape', 'escape_once', 'h', 'raw']);
  });
});
