import { all } from './entry.ts';
import { HTML } from './html.ts';
import { render } from '../index.ts';
import { arityOf, ESCAPING, isDecoder, type Filter } from './index.ts';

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

/** Whether `name` given `count` positional arguments fails its arity check. */
function failsArity(name: string, count: number): boolean {
  const args = count > 0 ? `: ${Array(count).fill('1').join(', ')}` : '';
  try {
    render(`{{ "a" | ${name}${args} }}`);
  } catch (error) {
    return / takes [\d.]+ arguments?, not \d+/.test((error as Error).message);
  }
  return false;
}

describe('built-in filters', () => {
  it('each take from their fewest to their most positional arguments', () => {
    for (const [name, fn] of builtIns) {
      const min = fn.length - 1;
      const max = OPTIONAL[name] ?? min;
      expect([name, failsArity(name, min - 1)]).toEqual([name, min > 0]);
      expect([name, failsArity(name, min)]).toEqual([name, false]);
      expect([name, failsArity(name, max)]).toEqual([name, false]);
      expect([name, failsArity(name, max + 1)]).toEqual([name, true]);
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
    expect(arityOf(() => 'x')).toBeUndefined();
    expect(isDecoder(() => 'x')).toBe(false);
  });

  it('name the filters that leave escaping to the author', () => {
    expect(Object.isFrozen(ESCAPING)).toBe(true);
    expect([...ESCAPING].sort()).toEqual(['escape', 'escape_once', 'h', 'raw']);
    expect(Object.keys(HTML).sort()).toEqual([...ESCAPING].sort());
    expect(HTML.h).toBe(HTML.escape);
  });
});
