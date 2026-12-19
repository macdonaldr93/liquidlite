import { compile } from '../index.ts';
import { safe } from '../escape.ts';
import { renderFailure } from '../../test/helpers.ts';
import {
  builtinArity,
  ESCAPING,
  filters,
  isDecoder,
  type Filter,
} from './index.ts';

/** The most positional arguments of each filter that has optional ones. */
const OPTIONAL: Record<string, number> = {
  compact: 1,
  default: 2,
  find: 2,
  find_index: 2,
  has: 2,
  join: 1,
  reject: 2,
  replace: 2,
  replace_first: 2,
  round: 1,
  slice: 2,
  sort: 1,
  sort_natural: 1,
  sum: 1,
  truncate: 2,
  truncatewords: 2,
  uniq: 1,
  where: 2,
};

function builtIn(name: string): Filter {
  const fn = filters[name];
  if (!fn) throw new Error(`no built-in ${name}`);
  return fn;
}

function show(template: string, variables: object, given: object) {
  return compile(template, { filters: given as Record<string, Filter> })(
    variables
  );
}

describe('filters', () => {
  it('has no prototype for a filter name to reach', () => {
    expect(Object.getPrototypeOf(filters)).toBeNull();
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(filters[name]).toBeUndefined();
    }
  });

  it('is frozen, as is the list of escaping filters', () => {
    expect(Object.isFrozen(filters)).toBe(true);
    expect(Object.isFrozen(ESCAPING)).toBe(true);
  });

  it('marks each filter with its most positional arguments', () => {
    for (const [name, fn] of Object.entries(filters)) {
      if (!fn) continue;
      expect([name, builtinArity(fn)]).toEqual([
        name,
        OPTIONAL[name] ?? fn.length - 1,
      ]);
    }
  });

  it('marks the decoders, whose results are never safe', () => {
    const marked = Object.keys(filters).filter((name) =>
      isDecoder(builtIn(name))
    );
    expect(marked).toEqual([
      'base64_decode',
      'base64_url_safe_decode',
      'url_decode',
    ]);
  });

  it('leaves any other function unmarked', () => {
    expect(builtinArity(() => 'x')).toBeUndefined();
    expect(isDecoder(() => 'x')).toBe(false);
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
      'compact',
      'concat',
      'default',
      'divided_by',
      'downcase',
      'escape',
      'escape_once',
      'find',
      'find_index',
      'first',
      'floor',
      'h',
      'has',
      'join',
      'last',
      'lstrip',
      'map',
      'minus',
      'modulo',
      'newline_to_br',
      'plus',
      'prepend',
      'raw',
      'reject',
      'remove',
      'remove_first',
      'remove_last',
      'replace',
      'replace_first',
      'replace_last',
      'reverse',
      'round',
      'rstrip',
      'size',
      'slice',
      'sort',
      'sort_natural',
      'split',
      'squish',
      'strip',
      'strip_html',
      'strip_newlines',
      'sum',
      'times',
      'truncate',
      'truncatewords',
      'uniq',
      'upcase',
      'url_decode',
      'url_encode',
      'where',
    ]);
    expect(filters.h).toBe(filters.escape);
  });

  it('names the filters that leave escaping to the author', () => {
    expect([...ESCAPING].sort()).toEqual(['escape', 'escape_once', 'h', 'raw']);
  });
});

describe('a built-in passed in the filters option', () => {
  const upcase = builtIn('upcase');
  const append = builtIn('append');

  it('keeps built-in semantics under a new name', () => {
    const html = safe('<b>a</b>');
    expect(show('{{ x | shout }}', { x: html }, { shout: upcase })).toBe(
      '<B>A</B>'
    );
    expect(show('{{ 2.0 | glue: "" }}', {}, { glue: append })).toBe('2.0');
  });

  it('keeps its arity check', () => {
    const error = renderFailure(
      '{{ x | shout: 1 }}',
      {},
      {
        filters: { shout: upcase },
      }
    );
    expect(error.message).toMatch(
      /^Wrong number of arguments for filter "shout" \(given 1, expected 0\)/
    );
  });

  it('stays a decoder under a new name', () => {
    const given = { dec: builtIn('url_decode') };
    const variables = { x: '%3Cb%3E', html: safe('%3Cb%3E') };
    expect(show('{{ x | escape | dec }}', variables, given)).toBe('&lt;b&gt;');
    expect(show('{{ html | dec }}', variables, given)).toBe('&lt;b&gt;');
  });

  it('is custom once wrapped', () => {
    const given = {
      shout: (x: unknown) => upcase(x),
      glue: (x: unknown, y: unknown) => append(x, y),
    };
    const html = safe('<b>a</b>');
    expect(show('{{ x | shout }}', { x: html }, given)).toBe(
      '&lt;B&gt;A&lt;/B&gt;'
    );
    expect(show('{{ 2.0 | glue: "" }}', {}, given)).toBe('2');
    expect(show('{{ "a" | shout: 1, 2 }}', {}, given)).toBe('A');
  });
});
