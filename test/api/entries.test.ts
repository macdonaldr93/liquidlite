import fc from 'fast-check';
import * as core from '../../src/core.ts';
import * as library from '../../src/index.ts';
import * as filters from '../../src/filters/entry.ts';
import { decodeValue, seed, thrown } from '../helpers.ts';
import { liquidCase, type FuzzCase } from '../arbitraries.ts';

const { all, arrays, math, strings } = filters;

const STRINGS = [
  'append',
  'base64_decode',
  'base64_encode',
  'base64_url_safe_decode',
  'base64_url_safe_encode',
  'capitalize',
  'default',
  'downcase',
  'lstrip',
  'newline_to_br',
  'prepend',
  'remove',
  'remove_first',
  'remove_last',
  'replace',
  'replace_first',
  'replace_last',
  'rstrip',
  'slice',
  'split',
  'squish',
  'strip',
  'strip_html',
  'strip_newlines',
  'truncate',
  'truncatewords',
  'upcase',
  'url_decode',
  'url_encode',
];
const ARRAYS = [
  'compact',
  'concat',
  'find',
  'find_index',
  'first',
  'has',
  'join',
  'last',
  'map',
  'reject',
  'reverse',
  'size',
  'sort',
  'sort_natural',
  'sum',
  'uniq',
  'where',
];
const MATH = [
  'abs',
  'at_least',
  'at_most',
  'ceil',
  'divided_by',
  'floor',
  'minus',
  'modulo',
  'plus',
  'round',
  'times',
];
const HTML = ['escape', 'escape_once', 'h', 'raw'];

/** An output or an error, by class and message, so outcomes compare. */
function outcome(run: () => string): string {
  try {
    return `output ${run()}`;
  } catch (error) {
    return error instanceof Error
      ? `${error.name}: ${error.message}`
      : 'thrown';
  }
}

function variablesOf({ variables }: FuzzCase) {
  return decodeValue(variables) as Record<string, unknown>;
}

describe('the default entry', () => {
  it('exports exactly the public runtime values', async () => {
    expect(Object.keys(await import('../../src/index.ts')).sort()).toEqual([
      'LiquidError',
      'LiquidLimitError',
      'LiquidRenderError',
      'LiquidSyntaxError',
      'compile',
      'render',
      'safe',
    ]);
  });
});

describe('the core entry', () => {
  it('exports what the default entry exports', () => {
    expect(Object.keys(core).sort()).toEqual(Object.keys(library).sort());
    expect(core.safe).toBe(library.safe);
    expect(core.LiquidError).toBe(library.LiquidError);
  });

  it('renders tags, outputs and the escaping filters', () => {
    const template =
      '{% for x in xs %}{{ x }}{{ x | escape_once }}{{ x | raw }}{% endfor %}';
    expect(core.render(template, { xs: ['<'] })).toBe('&lt;&lt;<');
    expect(core.compile('{{ "&" | h }}{{ "&amp;" | escape }}')()).toBe(
      '&amp;&amp;amp;'
    );
  });

  it('has no other filter built in, and says where they are', () => {
    const error = thrown(() => core.compile('{{ x | upcase }}'));
    expect(error).toBeInstanceOf(core.LiquidSyntaxError);
    expect((error as Error).message).toBe(
      'Unknown filter "upcase" (built-in filters come from @bloombug/liquidlite/filters) at line 1, column 8'
    );
  });

  it('gives the hint with only custom filters passed in', () => {
    expect(() =>
      core.compile('{{ x | nope }}', { filters: { shout: (x: string) => x } })
    ).toThrow(/^Unknown filter "nope" \(built-in filters come from .*\) at/);
  });

  it('gives no hint once built-in filters are passed in', () => {
    for (const given of [all, { upcase: filters.upcase }]) {
      expect(() => core.compile('{{ x | nope }}', { filters: given })).toThrow(
        /^Unknown filter "nope" at line 1, column 8$/
      );
    }
  });

  it('renders as the default entry does when given every filter', () => {
    fc.assert(
      fc.property(liquidCase(), fc.boolean(), (testCase, escape) => {
        const variables = variablesOf(testCase);
        const { template } = testCase;
        expect(
          outcome(() =>
            core.render(template, variables, { escape, filters: all })
          )
        ).toBe(outcome(() => library.render(template, variables, { escape })));
      }),
      { seed, numRuns: 2000 }
    );
  });
});

describe('the filters entry', () => {
  it('exports each filter by its Liquid name, default as defaultTo', () => {
    expect(Object.keys(filters).sort()).toEqual(
      [
        ...STRINGS.filter((name) => name !== 'default'),
        'defaultTo',
        ...ARRAYS,
        ...MATH,
        'all',
        'arrays',
        'math',
        'strings',
      ].sort()
    );
  });

  it('groups the filters', () => {
    expect(Object.keys(strings)).toEqual(STRINGS);
    expect(Object.keys(arrays)).toEqual(ARRAYS);
    expect(Object.keys(math)).toEqual(MATH);
    expect(Object.keys(all).sort()).toEqual(
      [...STRINGS, ...ARRAYS, ...MATH].sort()
    );
    for (const [name, fn] of Object.entries(all)) {
      const exported = name === 'default' ? 'defaultTo' : name;
      expect(fn).toBe(filters[exported as keyof typeof filters]);
    }
  });

  it('makes each group frozen, with no prototype', () => {
    for (const group of [strings, arrays, math, all]) {
      expect(Object.isFrozen(group)).toBe(true);
      expect(Object.getPrototypeOf(group)).toBeNull();
    }
  });

  it('holds what the default entry has built in, but the HTML filters', () => {
    for (const name of [...Object.keys(all), ...HTML]) {
      expect(() => library.compile(`{{ x | ${name} }}`)).not.toThrow();
    }
    expect(() => library.compile('{{ x | nope }}')).toThrow(
      /^Unknown filter "nope" at line 1, column 8$/
    );
  });

  it('gives a filter called outside a render no name to report', () => {
    const error = thrown(() => filters.divided_by(1, 0));
    expect(error).toBeInstanceOf(library.LiquidRenderError);
    expect((error as Error).message).toMatch(/^Divided by 0 at /);
  });
});

describe('a built-in passed in the filters option', () => {
  const { append, downcase, upcase } = filters;

  function show(template: string, variables: object, given: object) {
    return core.compile(template, {
      filters: given as Record<string, library.Filter>,
    })(variables);
  }

  it('keeps built-in semantics under a new name', () => {
    const html = core.safe('<b>a</b>');
    expect(show('{{ x | shout }}', { x: html }, { shout: upcase })).toBe(
      '<B>A</B>'
    );
    expect(show('{{ 2.0 | glue: "" }}', {}, { glue: append })).toBe('2.0');
  });

  it('keeps its arity check', () => {
    const error = thrown(() =>
      show('{{ x | shout: 1 }}', {}, { shout: upcase })
    );
    expect(error).toBeInstanceOf(core.LiquidRenderError);
    expect((error as Error).message).toMatch(
      /^Filter "shout" takes 0 arguments, not 1/
    );
  });

  it('keeps its arity check when its length is redefined', () => {
    const { replace } = filters;
    const { length } = replace;
    Object.defineProperty(replace, 'length', { value: 0 });
    try {
      expect(() => library.render('{{ "a" | replace }}')).toThrow(
        /^Filter "replace" takes 1..2 arguments, not 0/
      );
      expect(() => show('{{ "a" | swap }}', {}, { swap: replace })).toThrow(
        /^Filter "swap" takes 1..2 arguments, not 0/
      );
    } finally {
      Object.defineProperty(replace, 'length', { value: length });
    }
  });

  it('stays a decoder under a new name', () => {
    const given = { dec: filters.url_decode };
    const variables = { x: '%3Cb%3E', html: core.safe('%3Cb%3E') };
    expect(show('{{ x | escape | dec }}', variables, given)).toBe('&lt;b&gt;');
    expect(show('{{ html | dec }}', variables, given)).toBe('&lt;b&gt;');
  });

  it('throws when it comes from another copy of liquidlite', () => {
    const foreign = Object.defineProperty(
      (input: string) => input,
      Symbol.for('@bloombug/liquidlite.builtin'),
      { value: true }
    );
    for (const render of [core.render, library.render]) {
      expect(() =>
        render('{{ x }}', {}, { filters: { upcase: foreign } })
      ).toThrow(
        new TypeError('Filter "upcase" comes from another copy of liquidlite')
      );
    }
    expect(Object.keys(upcase)).toEqual([]);
  });

  it('is custom once wrapped', () => {
    const given = {
      shout: (x: unknown) => upcase(x),
      glue: (x: unknown, y: unknown) => append(x, y),
    };
    const html = core.safe('<b>a</b>');
    expect(show('{{ x | shout }}', { x: html }, given)).toBe(
      '&lt;B&gt;A&lt;/B&gt;'
    );
    expect(show('{{ 2.0 | glue: "" }}', {}, given)).toBe('2');
    expect(show('{{ "a" | shout: 1, 2 }}', {}, given)).toBe('A');
  });

  it('overrides the default entry’s built-in of that name', () => {
    const given = { filters: { upcase: downcase } };
    expect(library.render('{{ "A" | upcase }}', {}, given)).toBe('a');
  });
});
