import { thrown } from '../test/helpers.ts';
import { LiquidLimitError, LiquidRenderError } from './errors.ts';
import { safe } from './escape.ts';
import { DEFAULT_LIMITS, swapLimits } from './limits.ts';
import { parse } from './parse.ts';
import { render } from './render.ts';

/** Renders as Shopify does, without escaping. */
const run = (template: string, variables: object = {}) =>
  render(parse(template, { escape: false }), variables);

/** Renders with escaping on. */
const escaped = (template: string, variables: object = {}) =>
  render(parse(template), variables);

function renderError(template: string, variables: object = {}, render = run) {
  const error = thrown(() => render(template, variables));
  expect(error).toBeInstanceOf(LiquidRenderError);
  return error as LiquidRenderError;
}

/** Milliseconds for the best of three runs of `fn`. */
function best(fn: () => unknown): number {
  let fastest = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    fn();
    fastest = Math.min(fastest, performance.now() - start);
  }
  return fastest;
}

const escape2 = (text: string) => text.replaceAll('&', '&amp;');

describe('render()', () => {
  it('prints text and outputs', () => {
    expect(run('Hi {{ name }}!', { name: 'Ada' })).toBe('Hi Ada!');
  });

  it('looks up paths, bracketed roots and commands', () => {
    const variables = { a: { b: [1, 2, 3] }, k: 'a', i: -1 };
    expect(
      run(
        '{{ a.b[1] }}|{{ [k].b.size }}|{{ a.b[i] }}|{{ a["b"].first }}',
        variables
      )
    ).toBe('2|3|3|1');
  });

  describe('paths', () => {
    it('reads string keys through objects, Maps and null prototypes', () => {
      const bare = Object.assign(Object.create(null) as object, { c: 'd' });
      const variables = {
        m: new Map<unknown, unknown>([
          ['a', { b: bare }],
          [1, 'one'],
        ]),
      };
      expect(run('{{ m.a.b.c }}|{{ m.x.y }}|{{ m["a"].b.c }}', variables)).toBe(
        'd||d'
      );
    });

    it('gives nil for string keys of arrays, strings and numbers', () => {
      const variables = { a: [1], s: 'abc', n: 5, nil: null };
      expect(
        run('[{{ a.x }}][{{ s.length }}][{{ n.x }}][{{ nil.x }}]', variables)
      ).toBe('[][][][]');
    });

    it('treats an array as an array, whatever its prototype', () => {
      const a = Object.setPrototypeOf([1, 2], Map.prototype) as object;
      const hidden = new Proxy([], {
        getPrototypeOf() {
          throw new Error('boom');
        },
      });
      expect(run('[{{ a.x }}][{{ k }}]', { a, k: hidden })).toBe('[][]');
    });

    it('calls functions in a path with their owner as this', () => {
      const owners: unknown[] = [];
      const map = new Map<string, unknown>();
      const object = {
        f(this: unknown) {
          owners.push(this);
          return map;
        },
      };
      map.set('g', function (this: unknown) {
        owners.push(this);
        return 'x';
      });
      expect(run('{{ o.f.g }}', { o: object })).toBe('x');
      expect(owners).toEqual([object, map]);
    });

    it('converts instances found in a path, but not plain objects', () => {
      class Item {
        toLiquid() {
          return { name: 'a', toLiquid: () => 'unused' };
        }
      }
      class Json {
        toJSON() {
          return { name: 'b' };
        }
      }
      expect(
        run('{{ x.item.name }}|{{ x.json.name }}', {
          x: { item: new Item(), json: new Json() },
        })
      ).toBe('a|b');
    });

    it('checks an object again after a computed key runs data code', () => {
      const a: Record<string, unknown> = { x: 'own' };
      const key = {
        get name() {
          Object.setPrototypeOf(a, Array.prototype);
          return 'x';
        },
      };
      expect(run('[{{ a[k.name] }}]', { a, k: key })).toBe('[]');
    });

    it('wraps errors from any step in a LiquidRenderError', () => {
      const proxy = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error('boom');
          },
        }
      );
      const error = renderError('{{ a.b.c }}', { a: { b: proxy } });
      expect((error.cause as Error).message).toBe('boom');
    });
  });

  it('prints nothing for an empty output', () => {
    expect(run('[{{ }}]')).toBe('[]');
  });

  describe('if, elsif and else', () => {
    const template =
      '{% if a %}1{% elsif b %}2{% elsif c %}3{% else %}4{% endif %}';

    it.each([
      [true, true, true, '1'],
      [true, false, false, '1'],
      [false, true, true, '2'],
      [false, false, true, '3'],
      [false, false, false, '4'],
    ])('a=%s b=%s c=%s gives %s', (a, b, c, expected) => {
      expect(run(template, { a, b, c })).toBe(expected);
    });

    it.each([
      ['{% if a %}1{% endif %}', '1', ''],
      ['{% if a %}1{% else %}2{% endif %}', '1', '2'],
      ['{% if a %}1{% elsif true %}2{% endif %}', '1', '2'],
      ['{% if a %}1{% elsif false %}2{% endif %}', '1', ''],
      ['{% if a %}1{% elsif false %}2{% else %}3{% endif %}', '1', '3'],
    ])('%s', (source, whenTrue, whenFalse) => {
      expect(run(source, { a: true })).toBe(whenTrue);
      expect(run(source, { a: false })).toBe(whenFalse);
    });

    it('ignores branches after the first else', () => {
      expect(
        run('{% if false %}a{% else %}b{% elsif true %}c{% else %}d{% endif %}')
      ).toBe('b');
    });

    it('evaluates conditions only until one is true', () => {
      const calls: string[] = [];
      const spy = (name: string, value: boolean) => () => {
        calls.push(name);
        return value;
      };
      run('{% if a %}{% elsif b %}{% elsif c %}{% endif %}', {
        a: spy('a', false),
        b: spy('b', true),
        c: spy('c', true),
      });
      expect(calls).toEqual(['a', 'b']);
    });
  });

  describe('unless', () => {
    const template = '{% unless a %}1{% elsif b %}2{% else %}3{% endunless %}';

    it.each([
      [false, false, '1'],
      [false, true, '1'],
      [true, true, '2'],
      [true, false, '3'],
    ])('a=%s b=%s gives %s', (a, b, expected) => {
      expect(run(template, { a, b })).toBe(expected);
    });

    it('renders else when the condition is true', () => {
      expect(run('{% unless a %}1{% else %}2{% endunless %}', { a: 0 })).toBe(
        '2'
      );
    });
  });

  describe('nesting', () => {
    const levels = 10;
    const inline = (open: (i: number) => string) =>
      Array.from({ length: levels }, (_, i) => `${open(i)}<${i}>`).join('') +
      'x' +
      Array.from(
        { length: levels },
        (_, i) => `</${levels - 1 - i}>{% endif %}`
      ).join('');
    const spread = (open: (i: number) => string) =>
      Array.from({ length: levels }, (_, i) => `${open(i)}\n`).join('') +
      'x' +
      '\n{%\n  endif\n%}'.repeat(levels);

    it('renders ten levels on one line', () => {
      const template = inline((i) => `{% if v${i} %}`);
      const all = Object.fromEntries(
        Array.from({ length: levels }, (_, i) => [`v${i}`, true])
      );
      expect(run(template, all)).toBe(
        '<0><1><2><3><4><5><6><7><8><9>x</9></8></7></6></5></4></3></2></1></0>'
      );
      expect(run(template, { ...all, v5: false })).toBe(
        '<0><1><2><3><4></4></3></2></1></0>'
      );
      expect(run(template, { ...all, v0: false })).toBe('');
    });

    it('renders ten levels spread across lines', () => {
      const template = spread((i) => `{%\n  if\n  v${i}\n%}`);
      const all = Object.fromEntries(
        Array.from({ length: levels }, (_, i) => [`v${i}`, true])
      );
      expect(run(template, all).trim()).toBe('x');
      expect(run(template, { ...all, v9: false }).trim()).toBe('');
    });

    it('renders else branches at every level', () => {
      let template = 'x';
      for (let i = 0; i < levels; i++) {
        template = `{% if v${i} %}${template}{% else %}${i}{% endif %}`;
      }
      expect(run(template, { v9: true, v8: true, v7: false })).toBe('7');
      expect(run(template, {})).toBe('9');
    });

    it('renders 100 levels', () => {
      const template =
        '{% if a %}'.repeat(100) + 'x' + '{% endif %}'.repeat(100);
      expect(run(template, { a: 1 })).toBe('x');
    });
  });

  describe('blank blocks', () => {
    it('prints nothing for a block of only whitespace', () => {
      expect(run('[{% if a %}\n \t{% else %}\r\n{% endif %}]', { a: 1 })).toBe(
        '[]'
      );
      expect(run('[{% if a %}\n \t{% else %}\r\n{% endif %}]')).toBe('[]');
    });

    it('keeps whitespace when any branch has text', () => {
      expect(run('[{% if a %} {% else %}x{% endif %}]', { a: 1 })).toBe('[ ]');
    });

    it('keeps whitespace when a branch has an output', () => {
      expect(run('[{% if a %} {{ x }}{% endif %}]', { a: 1 })).toBe('[ ]');
    });

    it('counts a raw body as text, even when it is whitespace', () => {
      expect(
        run('[{% if a %} {% raw %} {% endraw %}{% endif %}]', { a: 1 })
      ).toBe('[  ]');
    });

    it('treats comments and empty raw blocks as blank', () => {
      expect(
        run(
          '[{% if a %} {% comment %}x{% endcomment %} {% # y %} {% raw %}{% endraw %} {% endif %}]',
          { a: 1 }
        )
      ).toBe('[]');
    });

    it('treats only ASCII whitespace as blank', () => {
      expect(run('[{% if a %}\u00a0{% endif %}]', { a: 1 })).toBe('[\u00a0]');
      expect(run('[{% if a %}\0{% endif %}]', { a: 1 })).toBe('[\0]');
    });

    it('treats text trimmed to nothing as blank', () => {
      expect(run('[{% if a -%}   {%- endif %}]', { a: 1 })).toBe('[]');
    });

    it('drops whitespace around a nested blank block', () => {
      expect(
        run('[{% if a %}\n {% if b %} \n{% endif %} \n{% endif %}]', {
          a: 1,
          b: 1,
        })
      ).toBe('[]');
    });

    it('keeps whitespace around a nested block that prints', () => {
      expect(
        run('[{% if a %} {% if b %}x{% endif %} {% endif %}]', { a: 1, b: 1 })
      ).toBe('[ x ]');
    });

    it('keeps whitespace around a nested block whose else prints', () => {
      expect(
        run('[{% if t %} {% if f %} {% else %}x{% endif %} {% endif %}]', {
          t: 1,
        })
      ).toBe('[ x ]');
    });

    it('applies to unless and to elsif branches', () => {
      expect(run('[{% unless a %} \n {% endunless %}]')).toBe('[]');
      expect(run('[{% if a %}{% elsif b %} \n {% endif %}]', { b: 1 })).toBe(
        '[]'
      );
      expect(run('[{% if a %}{% elsif b %} x {% endif %}]', { b: 1 })).toBe(
        '[ x ]'
      );
    });

    it('keeps whitespace at the top level', () => {
      expect(run(' {% if a %}{% endif %} ')).toBe('  ');
    });
  });

  describe('length', () => {
    afterEach(() => {
      swapLimits(DEFAULT_LIMITS);
    });

    it('stops at the output that makes the result too long', () => {
      swapLimits({ ...DEFAULT_LIMITS, length: 10 });
      expect(run('{{ a }}{{ a }}', { a: 'x'.repeat(5) })).toBe('x'.repeat(10));
      const error = thrown(() =>
        run('{{ a }}\n{% if a %}{{ a }}\n  {{ a }}{% endif %}', {
          a: 'x'.repeat(4),
        })
      );
      expect(error).toBeInstanceOf(LiquidLimitError);
      expect(error).toMatchObject({
        limit: 'length',
        max: 10,
        line: 3,
        column: 3,
      });
    });

    it.each([
      ['{{ a }}', { a: { k: '"'.repeat(11) } }],
      ['{% if "x" contains a %}y{% endif %}', { a: { k: '"'.repeat(11) } }],
      ['{{ a | append: "" }}', { a: ['\n'.repeat(11)] }],
      ['{{ a | newline_to_br }}', { a: '\n'.repeat(11) }],
    ])('stops %s before it grows a long string', (template, variables) => {
      swapLimits({ ...DEFAULT_LIMITS, length: 10 });
      expect(() => run(template, variables)).toThrow(LiquidLimitError);
    });

    it('counts text toward the length', () => {
      swapLimits({ ...DEFAULT_LIMITS, length: 10 });
      expect(() => run('123456789{{ a }}', { a: 'xx' })).toThrow(
        LiquidLimitError
      );
    });

    it('rejects one value longer than the default limit', () => {
      expect(() => run('{{ a }}', { a: 'x'.repeat(10_000_001) })).toThrow(
        LiquidLimitError
      );
    });

    it('stops before the result outgrows what a string can hold', () => {
      expect(() =>
        run('{{a}}'.repeat(600), { a: 'x'.repeat(1_000_000) })
      ).toThrow(LiquidLimitError);
    });
  });

  describe('conditions', () => {
    it('folds and/or from the right', () => {
      expect(
        run('{% if false and false or true %}y{% else %}n{% endif %}')
      ).toBe('n');
      expect(
        run('{% if true or false and false %}y{% else %}n{% endif %}')
      ).toBe('y');
    });

    it('stops at the first operand that decides the result', () => {
      const calls: string[] = [];
      const spy = (name: string, value: boolean) => () => {
        calls.push(name);
        return value;
      };
      run('{% if a and b or c %}{% endif %}', {
        a: spy('a', true),
        b: spy('b', true),
        c: spy('c', true),
      });
      expect(calls).toEqual(['a', 'b']);
    });

    it('evaluates 100,000 operands without recursing', () => {
      const ors = `{% if ${'a or '.repeat(99_999)}b %}y{% endif %}`;
      const ands = `{% if ${'a and '.repeat(99_999)}b %}y{% endif %}`;
      expect(run(ors, { b: true })).toBe('y');
      expect(run(ands, { a: true, b: true })).toBe('y');
      expect(run(ands, { a: true })).toBe('');
    });

    it('treats a bare empty or blank as true', () => {
      expect(run('{% if empty %}y{% endif %}{% if blank %}y{% endif %}')).toBe(
        'yy'
      );
    });

    it.each([
      ['x == empty', { x: '' }, 'y'],
      ['empty == x', { x: [] }, 'y'],
      ['x != empty', { x: {} }, 'n'],
      ['x == empty', {}, 'n'],
      ['x == blank', {}, 'y'],
      ['x == blank', { x: ' \n' }, 'y'],
      ['blank != x', { x: 'a' }, 'y'],
      ['empty == empty', {}, 'n'],
      ['empty != empty', {}, 'y'],
      ['blank == blank', {}, 'n'],
      ['x contains empty', { x: 'abc' }, 'y'],
      ['x contains empty', { x: '' }, 'y'],
      ['x contains empty', { x: [''] }, 'n'],
      ['x contains empty', {}, 'n'],
      ['empty contains x', { x: '' }, 'n'],
      ['x < empty', { x: 'a' }, 'n'],
      ['x >= empty', { x: 1 }, 'n'],
      ['empty > x', { x: 1 }, 'n'],
    ])('%s with %j', (condition, variables, expected) => {
      expect(
        run(`{% if ${condition} %}y{% else %}n{% endif %}`, variables)
      ).toBe(expected);
    });

    it('still looks up the other side of an empty comparison', () => {
      const error = renderError('{% if x < empty %}{% endif %}', {
        get x() {
          throw new Error('boom');
        },
      });
      expect(error.cause).toBeInstanceOf(Error);
    });
  });

  // Bugs in liquidlite 1.4.1, the last 1.x release, that 2.0 must not repeat.
  describe('regressions from 1.4.1', () => {
    it('finishes a false if after an endif on the same line', () => {
      expect(
        run('{% if a %}A{% endif %} {% if b %}B{% endif %}', { a: 1 })
      ).toBe('A ');
    });

    it('finishes many ifs on one line', () => {
      const template = '{% if a %}A{% endif %}{% if b %}B{% endif %}'.repeat(
        500
      );
      expect(run(template, { b: 1 })).toBe('B'.repeat(500));
    });

    it('prints replacement patterns in values as text', () => {
      expect(run('<li>{{ a }}</li>'.repeat(20), { a: "$'" })).toBe(
        "<li>$'</li>".repeat(20)
      );
      expect(run('<a title="{{ a }}">', { a: '$`' })).toBe('<a title="$`">');
      expect(run('[{{ a }}]', { a: '$&' })).toBe('[$&]');
    });

    it('prints a value holding {{ b }} as text', () => {
      expect(run('{{ a }}|{{ b }}', { a: '{{ b }}', b: 'x' })).toBe(
        '{{ b }}|x'
      );
    });

    it('hides everything inside a false if, including nested blocks', () => {
      expect(
        run('[{% if false %}{% if true %}x{% endif %}leak{% endif %}]')
      ).toBe('[]');
      expect(
        run(
          '[{% if a %}{% if b %}x{% endif %}{% if c %}y{% endif %}leak{% endif %}]',
          {
            b: 1,
            c: 1,
          }
        )
      ).toBe('[]');
    });

    it('follows Liquid truthiness', () => {
      const truthy = [0, '', 'false', Number.NaN, [], {}];
      for (const x of truthy) {
        expect(run('{% if x %}y{% else %}n{% endif %}', { x })).toBe('y');
      }
      expect(run('{% if x %}y{% else %}n{% endif %}', { x: null })).toBe('n');
      expect(
        run('{% if true %}y{% endif %}{% if x == true %}y{% endif %}', {
          x: true,
        })
      ).toBe('yy');
    });

    it('compares with 0', () => {
      expect(
        run('{% if x == 0 %}y{% endif %}{% if x < 1 %}y{% endif %}', { x: 0 })
      ).toBe('yy');
    });

    it('never coerces strings and numbers', () => {
      for (const condition of [
        '5 == "5"',
        "'12px' == 12",
        "'1.0' == 1",
        'a == "1,2"',
      ]) {
        expect(
          run(`{% if ${condition} %}y{% else %}n{% endif %}`, { a: [1, 2] })
        ).toBe('n');
      }
    });

    it('keeps nil, empty and false apart', () => {
      expect(run('{% if x == empty %}y{% else %}n{% endif %}')).toBe('n');
      expect(run('{% if x == false %}y{% else %}n{% endif %}')).toBe('n');
      expect(
        run('{% if x == "false" %}y{% else %}n{% endif %}', { x: 'false' })
      ).toBe('y');
    });

    it('prints 0 and false, and joins arrays with nothing', () => {
      expect(
        run('{{ z }}|{{ f }}|{{ a }}', { z: 0, f: false, a: [1, [2, 3]] })
      ).toBe('0|false|123');
    });

    it('calls a function rather than printing its source', () => {
      expect(run('{{ f }}', { f: () => 'called' })).toBe('called');
    });

    it('supports else, and/or and contains', () => {
      expect(run('{% if x %}a{% else %}b{% endif %}')).toBe('b');
      expect(run('{% if a and b %}y{% else %}n{% endif %}', { a: true })).toBe(
        'n'
      );
      expect(run('{% if a or b %}y{% else %}n{% endif %}', { b: true })).toBe(
        'y'
      );
      expect(run("{% if s contains 'b' %}y{% endif %}", { s: 'abc' })).toBe(
        'y'
      );
    });

    it('keeps raw text and hides comments', () => {
      expect(
        run(
          '{% raw %}{{ x }}{% endraw %}[{% comment %}{{ x }}{% endcomment %}]',
          { x: 1 }
        )
      ).toBe('{{ x }}[]');
    });

    it('never reads prototypes', () => {
      class Product {
        title = 'x';
        method() {
          return 'source';
        }
      }
      expect(
        run('[{{ constructor }}][{{ p.method }}][{{ toString }}]', {
          p: new Product(),
        })
      ).toBe('[][][]');
      expect(run('{% if constructor %}y{% else %}n{% endif %}')).toBe('n');
      expect(run('{% if __proto__ %}y{% else %}n{% endif %}')).toBe('n');
    });

    it('parses conditions with quotes, spaces and no spaces', () => {
      expect(run("{% if a == 'x  y' %}y{% endif %}", { a: 'x  y' })).toBe('y');
      expect(run('{% if a == "x" %}y{% endif %}', { a: 'x' })).toBe('y');
      expect(run('{% if a>1 %}y{% endif %}', { a: 2 })).toBe('y');
      expect(run('{% if a  ==  1 %}y{% endif %}', { a: 1 })).toBe('y');
      expect(run('{%if a%}y{%endif%}', { a: 1 })).toBe('y');
    });

    it('rejects broken conditions as syntax errors', () => {
      for (const condition of ['not x', 'x ==']) {
        expect(
          thrown(() => parse(`{% if ${condition} %}{% endif %}`))
        ).toHaveProperty('name', 'LiquidSyntaxError');
      }
    });
  });

  describe('errors', () => {
    it('positions an error at the branch that raised it', () => {
      const error = renderError(
        "{% if false %}\n{% elsif 1 < 'a' %}{% endif %}"
      );
      expect(error).toMatchObject({ line: 2, column: 4 });
      expect(error.message).toBe(
        'Comparison of Integer with String failed at line 2, column 4'
      );
    });

    it('positions an error at the output that raised it', () => {
      const error = renderError('a\n  {{ x.y }}', {
        x: {
          get y() {
            throw new Error('boom');
          },
        },
      });
      expect(error).toMatchObject({ line: 2, column: 3 });
    });

    it('rejects ranges outside loops', () => {
      expect(renderError('{{ (1..3) }}').message).toMatch(/^Ranges /);
      renderError('{% if (1..3) %}{% endif %}');
    });

    it('wraps hostile values in a LiquidRenderError', () => {
      const revocable = Proxy.revocable({}, {});
      revocable.revoke();
      expect(() => run('{{ x.y }}', { x: revocable.proxy })).toThrow(
        LiquidRenderError
      );
      expect(() =>
        run('{% if x == y %}{% endif %}', { x: [1], y: revocable.proxy })
      ).toThrow(LiquidRenderError);
    });

    it('restores the position after a nested render', () => {
      const inner = parse('\n\n\n{{ x.y }}');
      const throwing = {
        get y(): unknown {
          throw new Error('boom');
        },
      };
      const error = renderError('\n  {{ a.y }}', {
        a: () => {
          try {
            render(inner, { x: throwing });
          } catch {
            // Swallowed, as a getter might.
          }
          return throwing;
        },
      });
      expect(error).toMatchObject({ line: 2, column: 3 });
    });
  });

  describe('escaping', () => {
    const x = '<a href="x">\'&\'</a>';
    const entities = '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;';

    it('escapes outputs by default', () => {
      expect(escaped('<p>{{ x }}</p>', { x })).toBe(`<p>${entities}</p>`);
      expect(escaped('{{ "<b>" }}')).toBe('&lt;b&gt;');
    });

    it('escapes what the output prints', () => {
      expect(
        escaped('{{ a }}|{{ h }}|{{ n }}', {
          a: ['<', ['>']],
          h: { k: '<' },
          n: null,
        })
      ).toBe('&lt;&gt;|{&quot;k&quot;=&gt;&quot;&lt;&quot;}|');
    });

    it.each([
      ['{{ x | escape }}', entities],
      ['{{ x | escape_once }}', entities],
      ['{{ x | raw }}', x],
      ['{{ x | escape | append: y }}', `${entities}<b>`],
      ['{{ x | append: y }}', `${entities}&lt;b&gt;`],
      ['{{ x | escape | escape }}', escape2(entities)],
    ])('escapes %s once, as its chain says', (template, output) => {
      expect(escaped(template, { x, y: '<b>' })).toBe(output);
    });

    it.each([
      ['{{ x | escape | newline_to_br }}', '&lt;i&gt;<br />\n&amp;'],
      ['{{ x | newline_to_br }}', '&lt;i&gt;&lt;br /&gt;\n&amp;'],
      ['{{ x | newline_to_br | escape }}', '&lt;i&gt;&lt;br /&gt;\n&amp;'],
      [
        '{{ x | newline_to_br | append: y }}',
        '&lt;i&gt;&lt;br /&gt;\n&amp;&lt;b&gt;',
      ],
    ])('escapes %s once around newline_to_br', (template, output) => {
      expect(escaped(template, { x: '<i>\n&', y: '<b>' })).toBe(output);
    });

    it('escapes each element of a flattened array', () => {
      expect(escaped('{{ a }}', { a: ['<a>', 'b'] })).toBe('&lt;a&gt;b');
      expect(escaped('{{ a }}', { a: [1, ['<', [null]], { k: '>' }] })).toBe(
        '1&lt;{&quot;k&quot;=&gt;&quot;&gt;&quot;}'
      );
    });

    it('prints safe elements of an array as they are', () => {
      const items = [safe('<b>'), '<i>', [safe('<u>'), '&']];
      expect(escaped('{{ items }}', { items })).toBe('<b>&lt;i&gt;<u>&amp;');
      expect(run('{{ items }}', { items })).toBe('<b><i><u>&');
    });

    it('prints a safe value as it is', () => {
      const html = safe('<b>');
      expect(escaped('{{ html }}|{{ a.b }}', { html, a: { b: html } })).toBe(
        '<b>|<b>'
      );
      expect(escaped('{{ html }}', { html: { html: '<b>' } })).toBe(
        '{&quot;html&quot;=&gt;&quot;&lt;b&gt;&quot;}'
      );
    });

    it('leaves a safe value unchanged through escape and escape_once', () => {
      const html = safe('<b>&amp;');
      for (const render of [run, escaped]) {
        expect(
          render('{{ s | escape }}|{{ s | escape_once }}|{{ s | h }}', {
            s: html,
          })
        ).toBe('<b>&amp;|<b>&amp;|<b>&amp;');
      }
    });

    it('gives other filters the text of a safe value', () => {
      const s = safe('<b>');
      expect(escaped('{{ s | append: s }}', { s })).toBe('&lt;b&gt;&lt;b&gt;');
      expect(run('{{ s | append: "!" }}', { s })).toBe('<b>!');
      expect(escaped('{{ s | newline_to_br }}', { s: safe('<b>\n') })).toBe(
        '&lt;b&gt;&lt;br /&gt;\n'
      );
    });

    it('turns off only default escaping with escape: false', () => {
      expect(run('{{ x }}|{{ x | newline_to_br }}', { x: '<i>\n' })).toBe(
        '<i>\n|<i><br />\n'
      );
      expect(
        run('{{ x | escape }}|{{ x | escape_once }}', { x: '<&amp;' })
      ).toBe('&lt;&amp;amp;|&lt;&amp;');
    });

    describe('the length limit', () => {
      afterEach(() => {
        swapLimits(DEFAULT_LIMITS);
      });

      it('prints text as long as the limit', () => {
        swapLimits({ ...DEFAULT_LIMITS, length: 10 });
        expect(escaped('{{ x }}', { x: 'a'.repeat(10) })).toBe('a'.repeat(10));
      });

      it('rejects longer text before escaping it', () => {
        swapLimits({ ...DEFAULT_LIMITS, length: 10 });
        expect(() => escaped('{{ x }}', { x: '<'.repeat(11) })).toThrow(
          LiquidLimitError
        );
      });

      it('checks an array as its elements are joined', () => {
        swapLimits({ ...DEFAULT_LIMITS, length: 10 });
        const a = ['a'.repeat(6), ['a'.repeat(6)]];
        for (const render of [run, escaped]) {
          expect(() => render('{{ a }}', { a })).toThrow(LiquidLimitError);
        }
        expect(() => escaped('{{ a }}', { a: ['<', '<', '<'] })).toThrow(
          LiquidLimitError
        );
      });

      it.each([
        '{{ x | escape | append: "" }}',
        '{{ x | h | append: "" }}',
        '{{ x | escape_once | append: "" }}',
      ])('rejects longer text before %s escapes it', (template) => {
        swapLimits({ ...DEFAULT_LIMITS, length: 10 });
        expect(() => escaped(template, { x: '<'.repeat(11) })).toThrow(
          LiquidLimitError
        );
      });
    });

    it.todo('treats capture results as safe');
    it.todo('treats an assign whose chain escapes as safe');

    it('passes keyword arguments as one final hash', () => {
      expect(run('{{ x | append: b: 1, a: 2, b: 3 }}', { x: '<' })).toBe(
        '<{"b"=>3, "a"=>2}'
      );
    });
  });

  describe('filters', () => {
    it.each([
      ['{{ x | append }}', 'given 0, expected 1'],
      ['{{ x | append: 1, 2 }}', 'given 2, expected 1'],
      ['{{ x | escape: 1 }}', 'given 1, expected 0'],
      ['{{ x | escape: a: 1 }}', 'given 1, expected 0'],
      ['{{ x | newline_to_br: 1 }}', 'given 1, expected 0'],
    ])(
      'rejects %s, with the wrong number of arguments, when rendered',
      (template, counts) => {
        const error = renderError(`\n {{ y }}${template}`);
        expect(error.message).toMatch(
          /^Wrong number of arguments for filter "\w+" \(/
        );
        expect(error.message).toContain(`(${counts})`);
        expect(error).toMatchObject({ line: 2, column: 9 });
        expect(run(`{% if false %}${template}{% endif %}ok`)).toBe('ok');
      }
    );

    it('rejects arguments to newline_to_br with escaping on', () => {
      expect(
        renderError('{{ x | newline_to_br: 1 }}', {}, escaped).message
      ).toMatch(
        /^Wrong number of arguments for filter "newline_to_br" \(given 1, expected 0\)/
      );
    });

    it('turns a native error from a filter into a LiquidRenderError', () => {
      // Each side is half the longest string the engine can hold.
      const half = 'a'.repeat(2 ** 28);
      const error = renderError('{{ x | append: x }}', { x: half });
      expect(error.message).toMatch(/^Filter "append" threw an error/);
      expect(error.cause).toBeInstanceOf(RangeError);
    });

    it('positions errors raised inside a filter at the output', () => {
      const throwing = new (class {
        toString(): string {
          throw new Error('boom');
        }
      })();
      const error = renderError('\n  {{ x | append: y }}', {
        x: 'a',
        y: throwing,
      });
      expect(error).toMatchObject({ line: 2, column: 3 });
    });
  });

  describe('scaling', () => {
    it('renders long templates in linear time', () => {
      const template = (n: number) =>
        '{% if a %}{{ x }}{% elsif b %}y{% else %}z{% endif %}\n'.repeat(n);
      const time = (n: number) => {
        const source = template(n);
        return best(() => run(source, { b: true }));
      };
      time(1000);
      expect(time(32_000) / time(4000)).toBeLessThan(8 * 3);
    });
  });
});
