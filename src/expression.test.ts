import { growthRatio, thrown } from '../test/helpers.ts';
import { LiquidSyntaxError } from './errors.ts';
import {
  parseCondition,
  parseFor,
  parseOutput,
  type Expr,
  type FilterCall,
} from './expression.ts';
import { WholeFloat } from './numbers.ts';

/** Parses `source` as the whole template, so offsets are columns - 1. */
function output(source: string) {
  return parseOutput(source, 0, source.length);
}
function expr(source: string) {
  return output(source).expr;
}
function condition(source: string) {
  return parseCondition(source, 0, source.length);
}
function forMarkup(source: string) {
  return parseFor(source, 0, source.length);
}

function lit(value: unknown): Expr {
  return { kind: 'literal', value };
}
function path(root: string | Expr, ...keys: unknown[]) {
  return { kind: 'path', root, keys } as Expr;
}
function compare(op: string, left: Expr, right: Expr) {
  return {
    kind: 'compare',
    op,
    left,
    right,
  };
}
function call(
  name: string,
  start: number,
  args: Expr[] = [],
  keywords?: [string, Expr][]
): FilterCall {
  return keywords === undefined
    ? { name, args, start }
    : { name, args, keywords, start };
}

function syntaxError(fn: () => unknown): LiquidSyntaxError {
  const error = thrown(fn);
  expect(error).toBeInstanceOf(LiquidSyntaxError);
  return error as LiquidSyntaxError;
}

describe('parseOutput()', () => {
  describe('literals', () => {
    it('reads strings in either quote, without escape sequences', () => {
      expect(expr('"a b"')).toEqual(lit('a b'));
      expect(expr("'a b'")).toEqual(lit('a b'));
      expect(expr('"a\\nb"')).toEqual(lit('a\\nb'));
      expect(expr("'a\\'")).toEqual(lit('a\\'));
      expect(expr('"it\'s"')).toEqual(lit("it's"));
      expect(expr('""')).toEqual(lit(''));
    });

    it('reads integers', () => {
      expect(expr('1')).toEqual(lit(1));
      expect(expr('-1')).toEqual(lit(-1));
      expect(expr('01')).toEqual(lit(1));
      expect(Object.is((expr('-0') as { value: number }).value, 0)).toBe(true);
    });

    it('reads floats, marking whole ones, and keeps their source', () => {
      expect(expr('1.5')).toEqual({
        kind: 'literal',
        value: 1.5,
        source: '1.5',
      });
      expect(expr('-0.5')).toEqual({
        kind: 'literal',
        value: -0.5,
        source: '-0.5',
      });
      expect(expr('1.0')).toEqual({
        kind: 'literal',
        value: new WholeFloat(1),
        source: '1.0',
      });
    });

    it('reads unsafe integers as BigInts, and keeps their source', () => {
      expect(expr('12345678901234567890')).toEqual({
        kind: 'literal',
        value: 12345678901234567890n,
        source: '12345678901234567890',
      });
      expect(expr('9007199254740991')).toEqual(lit(9007199254740991));
      expect(expr('-9007199254740992')).toEqual({
        kind: 'literal',
        value: -9007199254740992n,
        source: '-9007199254740992',
      });
    });

    it('reads keywords', () => {
      expect(expr('true')).toEqual(lit(true));
      expect(expr('false')).toEqual(lit(false));
      expect(expr('nil')).toEqual(lit(null));
      expect(expr('null')).toEqual(lit(null));
      // Outside a condition, empty and blank are plain empty strings.
      expect(expr('empty')).toEqual(lit(''));
      expect(expr('blank')).toEqual(lit(''));
    });

    it('treats a keyword followed by a lookup as a variable', () => {
      expect(expr('true.x')).toEqual(path('true', 'x'));
      expect(expr('nil[0]')).toEqual(path('nil', 0));
      expect(expr('empty.size')).toEqual(path('empty', { command: 'size' }));
    });

    it('shares frozen keyword and command nodes', () => {
      for (const source of ['nil', 'true', 'false', 'empty', 'blank']) {
        expect(Object.isFrozen(expr(source))).toBe(true);
      }
      for (const command of ['size', 'first', 'last']) {
        const node = expr(`a.${command}`) as { keys: unknown[] };
        expect(Object.isFrozen(node.keys[0])).toBe(true);
      }
    });

    it('gives nil for an empty output', () => {
      expect(output('')).toEqual({ expr: lit(null), filters: [] });
    });
  });

  describe('paths', () => {
    it('reads names and lookups', () => {
      expect(expr('a')).toEqual(path('a'));
      expect(expr('a.b.c')).toEqual(path('a', 'b', 'c'));
      expect(expr('a[0]')).toEqual(path('a', 0));
      expect(expr('a[-1]')).toEqual(path('a', -1));
      expect(expr('a["k"]')).toEqual(path('a', 'k'));
      expect(expr('a[b]')).toEqual(path('a', path('b')));
      expect(expr('a[b.c]')).toEqual(path('a', path('b', 'c')));
      expect(expr('a . b [ 0 ]')).toEqual(path('a', 'b', 0));
    });

    it('allows - and a final ? in names', () => {
      expect(expr('a-b')).toEqual(path('a-b'));
      expect(expr('a-1')).toEqual(path('a-1'));
      expect(expr('a.b?')).toEqual(path('a', 'b?'));
      expect(expr('_a')).toEqual(path('_a'));
    });

    it('makes size, first and last commands only after a dot', () => {
      expect(expr('a.size')).toEqual(path('a', { command: 'size' }));
      expect(expr('a.first.last')).toEqual(
        path('a', { command: 'first' }, { command: 'last' })
      );
      expect(expr('a["size"]')).toEqual(path('a', 'size'));
    });

    it('keeps keys that are not strings or integers as expressions', () => {
      expect(expr('a[1.5]')).toEqual(
        path('a', { kind: 'literal', value: 1.5, source: '1.5' })
      );
      expect(expr('a[nil]')).toEqual(path('a', lit(null)));
      expect(expr('a[(1..2)]')).toEqual(
        path('a', { kind: 'range', from: lit(1), to: lit(2) })
      );
    });

    it('reads a contains after a dot as a name', () => {
      expect(expr('a.contains')).toEqual(path('a', 'contains'));
      expect(expr('a. contains')).toEqual(path('a', 'contains'));
    });

    it('forgets the last token of a failed parse', () => {
      syntaxError(() => output('1.'));
      expect(syntaxError(() => output('contains')).message).toMatch(
        /^Expected expression but found "contains"/
      );
    });

    it('reads a bare bracket as the root', () => {
      expect(expr('["a"]')).toEqual(path('a'));
      expect(expr('[k].b')).toEqual({ ...path(path('k'), 'b'), names: [] });
    });
  });

  describe('ranges', () => {
    it('reads literal and variable bounds', () => {
      expect(expr('(1..3)')).toEqual({
        kind: 'range',
        from: lit(1),
        to: lit(3),
      });
      expect(expr('( a .. b )')).toEqual({
        kind: 'range',
        from: path('a'),
        to: path('b'),
      });
      expect(expr('(nil.."2")')).toEqual({
        kind: 'range',
        from: lit(null),
        to: lit('2'),
      });
    });

    it('rejects a constant bound that has no integer value', () => {
      const error = syntaxError(() => output('(true..1)'));
      expect(error.column).toBe(2);
      expect(error.message).toBe(
        'Range bound "true" is not a number at line 1, column 2'
      );
      const end = syntaxError(() => output('( 1 .. (1..2) )'));
      expect(end.column).toBe(8);
      expect(end.message).toMatch(/^Range bound "\(1\.\.2\)" is not a number/);
    });

    it('allows any bound next to a variable', () => {
      expect(expr('(true..a)')).toEqual({
        kind: 'range',
        from: lit(true),
        to: path('a'),
      });
    });
  });

  describe('filters', () => {
    it('reads a filter without arguments', () => {
      expect(output('x | f')).toEqual({
        expr: path('x'),
        filters: [call('f', 4)],
      });
    });

    it('reads positional arguments', () => {
      expect(output('x | f: 1, "a"').filters).toEqual([
        call('f', 4, [lit(1), lit('a')]),
      ]);
      expect(output('x|f:1').filters).toEqual([call('f', 2, [lit(1)])]);
      expect(output('x | f: "a|b", \',\'').filters).toEqual([
        call('f', 4, [lit('a|b'), lit(',')]),
      ]);
    });

    it('reads keyword arguments', () => {
      expect(output('x | f: 1, key: 2').filters).toEqual([
        call('f', 4, [lit(1)], [['key', lit(2)]]),
      ]);
      expect(output('x | f: key: 2').filters).toEqual([
        call('f', 4, [], [['key', lit(2)]]),
      ]);
      expect(output('x | f: k : a-b').filters).toEqual([
        call('f', 4, [], [['k', path('a-b')]]),
      ]);
    });

    it('looks for a keyword colon across a line break', () => {
      expect(output('x | f: a\n: 1').filters).toEqual([
        call('f', 4, [], [['a', lit(1)]]),
      ]);
    });

    it('keeps repeated keywords in source order', () => {
      expect(output('x | f: k: 1, k: 2').filters).toEqual([
        call(
          'f',
          4,
          [],
          [
            ['k', lit(1)],
            ['k', lit(2)],
          ]
        ),
      ]);
    });

    it('allows a positional argument after a keyword', () => {
      expect(output('x | f: key: 2, 1').filters).toEqual([
        call('f', 4, [lit(1)], [['key', lit(2)]]),
      ]);
    });

    it('reads a chain, offsetting starts into the template', () => {
      expect(parseOutput('{{ x | f: 1 | g }}', 3, 15)).toEqual({
        expr: path('x'),
        filters: [call('f', 7, [lit(1)]), call('g', 14)],
      });
    });
  });

  describe('errors', () => {
    it.each([
      ['x |', 4, 'Expected filter name but found the end'],
      ['x y', 3, 'Unexpected "y"'],
      ['x == 1', 3, 'Unexpected "=="'],
      ['x | 1', 5, 'Expected filter name but found "1"'],
      ['x | f:', 7, 'Expected expression but found the end'],
      ['x | f: 1,', 10, 'Expected expression but found the end'],
      ['x | f, 1', 6, 'Unexpected ","'],
      ['x | f: 1 2', 10, 'Unexpected "2"'],
      ['x | f: "a": 1', 11, 'Unexpected ":"'],
      ['"abc', 1, 'Unclosed string'],
      ['a "b', 3, 'Unclosed string'],
      ['a\u0000', 2, 'Unexpected "\\u0000"'],
      ['a\u0001', 2, 'Unexpected "\\u0001"'],
      ['a. 1', 4, 'Expected name but found "1"'],
      ['@', 1, 'Unexpected "@"'],
      ['é', 1, 'Unexpected "é"'],
      ['😀', 1, 'Unexpected "😀"'],
      ['a 𐀀', 3, 'Unexpected "𐀀"'],
      ['a \udc00b', 3, 'Unexpected "\\udc00"'],
      ['x @ y', 3, 'Unexpected "@"'],
      ['!', 1, 'Unexpected "!"'],
      ['-a', 1, 'Expected expression but found "-"'],
      ['?', 1, 'Expected expression but found "?"'],
      ['a ?', 3, 'Unexpected "?"'],
      ['1.', 2, 'Unexpected "."'],
      ['1.5.3', 4, 'Unexpected "."'],
      ['1-2', 2, 'Unexpected "-2"'],
      ['a.1', 3, 'Expected name but found "1"'],
      ['a.', 3, 'Expected name but found the end'],
      ['a[]', 3, 'Expected expression but found "]"'],
      ['a[', 3, 'Expected expression but found the end'],
      ['a[0', 4, 'Expected "]" but found the end'],
      ['a[0]]', 5, 'Unexpected "]"'],
      ['(1..3', 6, 'Expected ")" but found the end'],
      ['(1...3)', 5, 'Expected expression but found "."'],
      ['(1)', 3, 'Expected ".." but found ")"'],
      ['(1..3).first', 7, 'Unexpected "."'],
      ['contains', 1, 'Expected expression but found "contains"'],
      ['a ? b', 3, 'Unexpected "?"'],
    ])('rejects %j at column %i', (source, column, message) => {
      const error = syntaxError(() => output(source));
      expect(error.line).toBe(1);
      expect(error.column).toBe(column);
      expect(error.message).toBe(`${message} at line 1, column ${column}`);
    });

    describe('nesting', () => {
      function brackets(n: number) {
        return `${'a['.repeat(n)}0${']'.repeat(n)}`;
      }
      function ranges(n: number) {
        return `${'(a..'.repeat(n)}b${')'.repeat(n)}`;
      }

      it('parses 100 levels of brackets and parentheses', () => {
        expect(() => output(brackets(100))).not.toThrow();
        expect(() => output(ranges(100))).not.toThrow();
      });

      it('rejects level 101 at its opening bracket', () => {
        const error = syntaxError(() => output(brackets(101)));
        expect(error.column).toBe(202);
        expect(error.message).toMatch(/^Expression nested too deeply at /);
        expect(syntaxError(() => output(ranges(101))).column).toBe(401);
      });

      it('does not count ranges side by side as nesting', () => {
        const args = Array.from({ length: 101 }, () => '(1..2)').join(', ');
        expect(() => output(`x | f: ${args}`)).not.toThrow();
      });

      it('starts each parse at depth 0', () => {
        expect(
          syntaxError(() => output(`${'a['.repeat(99)}@`)).message
        ).toMatch(/^Unexpected "@"/);
        expect(() => output(brackets(100))).not.toThrow();
      });

      it('rejects 100k levels without overflowing the stack', () => {
        for (const fn of [
          () => output(brackets(100_000)),
          () => output('['.repeat(100_000)),
          () => condition(ranges(100_000)),
        ]) {
          expect(syntaxError(fn).message).toMatch(
            /^Expression nested too deeply/
          );
        }
      });
    });

    it('quotes a high surrogate that ends the markup alone', () => {
      const error = syntaxError(() => parseOutput('{{ a \ud83d}}', 3, 6));
      expect(error.message).toMatch(/^Unexpected "\\ud83d" at /);
    });

    it('reports positions in the template', () => {
      const template = 'a\n{{ x |\n  }}';
      const error = syntaxError(() => parseOutput(template, 5, 8));
      expect([error.line, error.column]).toEqual([2, 7]);
    });

    it('quotes a long token briefly', () => {
      const source = `a ${'b'.repeat(100)}`;
      expect(syntaxError(() => output(source)).message).toContain('…"');
    });
  });
});

describe('parseCondition()', () => {
  it('reads a lone expression', () => {
    expect(condition('a')).toEqual(path('a'));
  });

  it('reads every comparison, treating <> as !=', () => {
    for (const op of ['==', '!=', '<', '>', '<=', '>=', 'contains']) {
      expect(condition(`a ${op} 1`)).toEqual(compare(op, path('a'), lit(1)));
    }
    expect(condition('a<>1')).toEqual(compare('!=', path('a'), lit(1)));
  });

  it('makes empty and blank predicates only as whole operands', () => {
    expect(condition('a == empty')).toEqual(
      compare('==', path('a'), { kind: 'predicate', name: 'empty' })
    );
    expect(condition('blank')).toEqual({ kind: 'predicate', name: 'blank' });
    expect(condition('empty.size == 3')).toEqual(
      compare('==', path('empty', { command: 'size' }), lit(3))
    );
    expect(condition('a[empty]')).toEqual(path('a', ''));
  });

  it('folds and/or from the right', () => {
    expect(condition('a == 1 and b == 2 or c')).toEqual({
      kind: 'logic',
      op: 'and',
      left: compare('==', path('a'), lit(1)),
      right: {
        kind: 'logic',
        op: 'or',
        left: compare('==', path('b'), lit(2)),
        right: path('c'),
      },
    });
  });

  it('reads and/or as names where an expression is expected', () => {
    expect(condition('and')).toEqual(path('and'));
    expect(condition('a or or')).toEqual({
      kind: 'logic',
      op: 'or',
      left: path('a'),
      right: path('or'),
    });
  });

  it('folds a long chain without deep recursion', () => {
    const source = Array.from({ length: 100_000 }, () => 'a').join(' or ');
    let node = condition(source);
    let depth = 0;
    while (node.kind === 'logic') {
      node = node.right;
      depth++;
    }
    expect(depth).toBe(99_999);
  });

  it.each([
    ['x ==', 5, 'Expected expression but found the end'],
    ['not x', 5, 'Unexpected "x"'],
    ['x === 1', 5, 'Unexpected "="'],
    ['1 => 2', 3, 'Unexpected "="'],
    ['x and', 6, 'Expected expression but found the end'],
    ['1 == 1 == 1', 8, 'Unexpected "=="'],
    ['', 1, 'Expected expression but found the end'],
    ['x | f', 3, 'Unexpected "|"'],
  ])('rejects %j at column %i', (source, column, message) => {
    const error = syntaxError(() => condition(source));
    expect(error.column).toBe(column);
    expect(error.message).toBe(`${message} at line 1, column ${column}`);
  });
});

describe('parseFor()', () => {
  it('reads the variable and collection', () => {
    expect(forMarkup('item in products')).toEqual({
      variable: 'item',
      collection: path('products'),
      name: 'item-products',
      reversed: false,
      limit: undefined,
      offset: undefined,
    });
  });

  it('reads reversed and attributes, the last of each winning', () => {
    expect(forMarkup('x in a reversed, limit: 2 offset:n limit: 3')).toEqual({
      variable: 'x',
      collection: path('a'),
      name: 'x-a',
      reversed: true,
      limit: lit(3),
      offset: path('n'),
    });
  });

  it('reads offset: continue', () => {
    expect(forMarkup('x in a offset: continue').offset).toBe('continue');
    expect(forMarkup('x in a offset: continue.y').offset).toEqual(
      path('continue', 'y')
    );
    expect(forMarkup("x in a offset: ['continue']").offset).toEqual(
      path('continue')
    );
  });

  it('reads the names enclosing loops set as locals at their slots', () => {
    const source = 'x in a.b';
    const names = ['forloop', 'a'];
    expect(parseFor(source, 0, source.length, names).collection).toEqual({
      kind: 'local',
      root: 'a',
      slot: 1,
      names,
      keys: ['b'],
    });
    expect(parseOutput('{{ ["a"] }}', 3, 8, names).expr).toEqual({
      kind: 'local',
      root: 'a',
      slot: 1,
      names,
      keys: [],
    });
    expect(parseOutput('{{ [a] }}', 3, 6, names).expr).toEqual({
      ...path({ kind: 'local', root: 'a', slot: 1, names, keys: [] }),
      names,
    });
  });

  it('reads a name at its innermost slot', () => {
    const names = ['forloop', 'a', 'forloop', 'a'];
    expect(parseOutput('{{ a }}', 3, 4, names).expr).toMatchObject({
      kind: 'local',
      slot: 3,
    });
    expect(parseOutput('{{ forloop }}', 3, 10, names).expr).toMatchObject({
      kind: 'local',
      slot: 2,
    });
  });

  it('names the loop by its markup without spaces', () => {
    expect(forMarkup("x in a[ 'b c' ] . d").name).toBe("x-a['b c'].d");
    expect(forMarkup('x in a[ "b c" ]').name).toBe('x-a["b c"]');
    expect(forMarkup('i in ( 1 .. n )').name).toBe('i-(1..n)');
  });

  it.each([
    ['', 'Expected variable name but found the end'],
    ['1 in a', 'Expected variable name but found "1"'],
    ['x a', 'Expected "in" but found "a"'],
    ['x.y in a', 'Expected "in" but found "."'],
    ['x in', 'Expected expression but found the end'],
    ['x in a junk', 'Expected "limit" or "offset" but found "junk"'],
    ['x in a limit', 'Expected ":" but found the end'],
    ['x in a limit: 1,', 'Expected "limit" or "offset" but found the end'],
    ['x in a | f', 'Unexpected "|"'],
  ])('rejects %j', (source, message) => {
    const error = syntaxError(() => forMarkup(source));
    expect(error.message.replace(/ at line 1, column \d+$/, '')).toBe(message);
  });
});

describe('scaling', () => {
  // Load can slow either side of one ratio, so the median of several is
  // bounded instead. Linear parsing gives about 10; quadratic about 100.
  function medianGrowth(setup: (n: number) => () => unknown, n: number) {
    setup(n)();
    const ratios = Array.from({ length: 5 }, () => growthRatio(setup, n));
    return ratios.sort((a, b) => a - b)[2];
  }

  it.each([
    ['filters', (n: number) => `x${' | f: "a", k: b.c[0]'.repeat(n)}`],
    ['lookups', (n: number) => `a${'.b[0]["c"]'.repeat(n)}`],
    ['an unclosed string', (n: number) => `"${'a '.repeat(n)}`],
  ])('parses %s in linear time', (_, make) => {
    function parse(n: number) {
      const source = make(n);
      return () => {
        try {
          output(source);
        } catch {
          // An error is a result too; only the time matters.
        }
      };
    }
    expect(medianGrowth(parse, 2000)).toBeLessThan(30);
  });
});
