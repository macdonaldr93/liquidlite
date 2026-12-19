import { all } from './entry.ts';
import { HTML } from './html.ts';
import { builtinArity, ESCAPING, isDecoder, type Filter } from './index.ts';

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

const builtIns = Object.entries<Filter>({ ...HTML, ...all } as Record<
  string,
  Filter
>);

describe('built-in filters', () => {
  it('are each marked with their most positional arguments', () => {
    for (const [name, fn] of builtIns) {
      expect([name, builtinArity(fn)]).toEqual([
        name,
        OPTIONAL[name] ?? fn.length - 1,
      ]);
    }
  });

  it('mark the decoders, whose results are never safe', () => {
    const marked = builtIns.filter(([, fn]) => isDecoder(fn));
    expect(marked.map(([name]) => name).sort()).toEqual([
      'base64_decode',
      'base64_url_safe_decode',
      'url_decode',
    ]);
  });

  it('leave any other function unmarked', () => {
    expect(builtinArity(() => 'x')).toBeUndefined();
    expect(isDecoder(() => 'x')).toBe(false);
  });

  it('name the filters that leave escaping to the author', () => {
    expect(Object.isFrozen(ESCAPING)).toBe(true);
    expect([...ESCAPING].sort()).toEqual(['escape', 'escape_once', 'h', 'raw']);
    expect(Object.keys(HTML).sort()).toEqual([...ESCAPING].sort());
    expect(HTML.h).toBe(HTML.escape);
  });
});
