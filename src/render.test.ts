import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  bestTime,
  compileFailure,
  limitFailure,
  renderFailure,
  renderTemplate,
  thrown,
} from '../test/helpers.ts';
import { LiquidError, LiquidLimitError, LiquidRenderError } from './errors.ts';
import { safe } from './escape.ts';
import { DEFAULT_LIMITS, swapLimits } from './limits.ts';
import { compile } from './index.ts';
import { parse } from './parse.ts';
import { render } from './render.ts';

/** Renders without escaping. */
function run(template: string, variables: object = {}) {
  return render(parse(template, { escape: false }), variables);
}

/** Renders with escaping on. */
function escaped(template: string, variables: object = {}) {
  return render(parse(template), variables);
}

function escape2(text: string) {
  return text.replaceAll('&', '&amp;');
}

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

    it('reads no inherited key after data code swaps the variables prototype', () => {
      const inherited = { secret: 'inherited' };
      const variables: Record<string, unknown> = {
        get swap() {
          Object.setPrototypeOf(variables, inherited);
          return 'x';
        },
      };
      expect(run('{{ swap }}[{{ secret }}]', variables)).toBe('x[]');
      expect(Object.getPrototypeOf(variables)).toBe(inherited);
    });

    it('wraps an error from the variables prototype trap', () => {
      let calls = 0;
      const variables = new Proxy(
        { a: 1 },
        {
          // The first call is the check that variables is an object.
          getPrototypeOf() {
            if (calls++ === 0) return Object.prototype;
            throw new Error('boom');
          },
        }
      );
      const error = renderFailure('{{ a }}', variables, { escape: false });
      expect((error.cause as Error).message).toBe('boom');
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
      const error = renderFailure(
        '{{ a.b.c }}',
        { a: { b: proxy } },
        { escape: false }
      );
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
      function spy(name: string, value: boolean) {
        return () => {
          calls.push(name);
          return value;
        };
      }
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
    function inline(open: (i: number) => string) {
      return (
        Array.from({ length: levels }, (_, i) => `${open(i)}<${i}>`).join('') +
        'x' +
        Array.from(
          { length: levels },
          (_, i) => `</${levels - 1 - i}>{% endif %}`
        ).join('')
      );
    }
    function spread(open: (i: number) => string) {
      return (
        Array.from({ length: levels }, (_, i) => `${open(i)}\n`).join('') +
        'x' +
        '\n{%\n  endif\n%}'.repeat(levels)
      );
    }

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
      const error = limitFailure(() =>
        run('{{ a }}\n{% if a %}{{ a }}\n{{ a }}{% endif %}', {
          a: 'x'.repeat(4),
        })
      );
      expect(error).toMatchObject({
        limit: 'length',
        max: 10,
        line: 3,
        column: 1,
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
      function spy(name: string, value: boolean) {
        return () => {
          calls.push(name);
          return value;
        };
      }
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
      const error = renderFailure(
        '{% if x < empty %}{% endif %}',
        {
          get x() {
            throw new Error('boom');
          },
        },
        { escape: false }
      );
      expect(error.cause).toBeInstanceOf(Error);
    });
  });

  describe('common templates', () => {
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
      const error = renderFailure(
        "{% if false %}\n{% elsif 1 < 'a' %}{% endif %}",
        {},
        { escape: false }
      );
      expect(error).toMatchObject({ line: 2, column: 4 });
      expect(error.message).toBe(
        'Comparison of Integer with String failed at line 2, column 4'
      );
    });

    it('names a whole float literal as a Float', () => {
      expect(renderFailure("{% if 'a' < 1.0 %}{% endif %}").message).toBe(
        'Comparison of String with Float failed at line 1, column 4'
      );
    });

    it('positions an error at the output that raised it', () => {
      const error = renderFailure(
        'a\n  {{ x.y }}',
        {
          x: {
            get y() {
              throw new Error('boom');
            },
          },
        },
        { escape: false }
      );
      expect(error).toMatchObject({ line: 2, column: 3 });
    });

    it('rejects range bounds that are not integers', () => {
      const error = renderFailure(
        '\n {{ (a..2) }}',
        { a: 1.5 },
        { escape: false }
      );
      expect(error.message).toBe(
        'Range bounds must be integers at line 2, column 2'
      );
      renderFailure('{{ (1.5..a) }}', { a: 2 }, { escape: false });
      renderFailure('{{ (1..a) }}', { a: Symbol('a') }, { escape: false });
      renderFailure('{{ (1..a) }}', { a: NaN }, { escape: false });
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
      const error = renderFailure(
        '\n  {{ a.y }}',
        {
          a: () => {
            try {
              render(inner, { x: throwing });
            } catch {
              // Swallowed, as a getter might.
            }
            return throwing;
          },
        },
        { escape: false }
      );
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

    it('keeps a safe value safe through other filters', () => {
      const s = safe('<b>');
      expect(escaped('{{ s | append: s }}', { s })).toBe('<b><b>');
      expect(escaped('{{ s | append: "<" }}', { s })).toBe('<b>&lt;');
      expect(escaped('{{ s | newline_to_br }}', { s: safe('<b>\n') })).toBe(
        '<b><br />\n'
      );
    });

    it('keeps a safe value safe with a float or range argument', () => {
      const s = safe('<b>');
      expect(
        escaped('{{ s | append: 2.0 }}|{{ s | default: 0.0 }}', { s })
      ).toBe('<b>2.0|<b>');
      expect(escaped('{{ s | append: (1..2) }}', { s })).toBe('<b>1..2');
    });

    it('keeps safe arguments safe when the input prints no HTML', () => {
      const s = safe('<b>');
      expect(escaped('{{ nil | default: s }}|{{ 0 | append: s }}', { s })).toBe(
        '<b>|0<b>'
      );
      expect(escaped('{{ nil | default: "<" }}')).toBe('&lt;');
    });

    it('passes a string argument on unescaped when the input prints no HTML', () => {
      expect(escaped('{{ nil | prepend: "a&b" | url_encode }}')).toBe('a%26b');
      expect(escaped('{{ 0 | append: "&" | size }}')).toBe('2');
    });

    it('joins safe items and numbers as safe', () => {
      expect(escaped('{{ a | join: "," }}', { a: [safe('<b>'), 1] })).toBe(
        '<b>,1'
      );
    });

    it('keeps a safe value safe as the item of a loop over it', () => {
      expect(
        escaped('{% for x in s %}{{ x }}{% endfor %}', { s: safe('<b>') })
      ).toBe('<b>');
    });

    it('compares safe values inside arrays and hashes as their text', () => {
      const variables = { a: [safe('<b>')], h: [{ k: safe('<b>') }] };
      expect(
        escaped(
          '{% if a contains "<b>" %}y{% endif %}{{ h | where: "k", "<b>" | size }}',
          variables
        )
      ).toBe('y1');
    });

    it('inspects a safe value inside an array as a string', () => {
      expect(run('{{ a | append: "" }}', { a: [safe('<b>'), 'i'] })).toBe(
        '["<b>", "i"]'
      );
    });

    it('escapes a safe value given a hash argument, which may hold HTML', () => {
      const s = safe('<b>');
      expect(escaped('{{ s | append: h }}', { s, h: { k: '<' } })).toBe(
        '&lt;b&gt;{&quot;k&quot;=&gt;&quot;&lt;&quot;}'
      );
    });

    it('gives filters the text of a safe value with escaping off', () => {
      const s = safe('<b>');
      expect(run('{{ s | append: "<" }}', { s })).toBe('<b><');
      expect(run('{{ s | append: s }}', { s })).toBe('<b><b>');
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
        const error = renderFailure(
          `\n {{ y }}${template}`,
          {},
          { escape: false }
        );
        expect(error.message).toMatch(
          /^Wrong number of arguments for filter "\w+" \(/
        );
        expect(error.message).toContain(`(${counts})`);
        expect(error).toMatchObject({ line: 2, column: 9 });
        expect(run(`{% if false %}${template}{% endif %}ok`)).toBe('ok');
      }
    );

    it('rejects arguments to newline_to_br with escaping on', () => {
      expect(renderFailure('{{ x | newline_to_br: 1 }}', {}).message).toMatch(
        /^Wrong number of arguments for filter "newline_to_br" \(given 1, expected 0\)/
      );
    });

    it('turns a native error from a filter into a LiquidRenderError', () => {
      const filters = {
        grow: () => {
          throw new RangeError('Invalid string length');
        },
      };
      const error = renderFailure('{{ x | grow }}', {}, { filters });
      expect(error.message).toMatch(/^Filter "grow" threw an error/);
      expect(error.cause).toBeInstanceOf(RangeError);
    });

    it('refuses to append past the longest string the engine can hold', () => {
      // Each side is half the longest string the engine can hold.
      const half = 'a'.repeat(2 ** 28);
      const error = limitFailure(() =>
        renderTemplate(
          '{{ x | append: x }}',
          { x: half },
          { escape: false, limits: { length: Infinity } }
        )
      );
      expect(error.limit).toBe('length');
    });

    it('positions errors raised inside a filter at the output', () => {
      const throwing = new (class {
        toString(): string {
          throw new Error('boom');
        }
      })();
      const error = renderFailure(
        '\n  {{ x | append: y }}',
        {
          x: 'a',
          y: throwing,
        },
        { escape: false }
      );
      expect(error).toMatchObject({ line: 2, column: 3 });
    });
  });

  describe('huge sparse arrays', () => {
    // Without a cap on what printing reads, these loop over billions of holes,
    // so they run in a child that a timeout can stop.
    it('stop at the length limit when printed or flattened', () => {
      const script = fileURLToPath(
        new URL('../test/sparse-print.mjs', import.meta.url)
      );
      const result = spawnSync(
        process.execPath,
        ['--experimental-strip-types', '--no-warnings', script],
        { encoding: 'utf8', timeout: 20_000 }
      );
      expect(result.stdout.trim().split('\n')).toEqual(
        Array(4).fill('LiquidLimitError')
      );
    }, 30_000);
  });

  describe('ranges', () => {
    it('prints outside loops', () => {
      expect(
        run('{{ (1..3) }}|{{ (3..1) }}|{{ (a..b) }}', { a: -1, b: '2' })
      ).toBe('1..3|3..1|-1..2');
    });

    it('keeps the digits of big bounds', () => {
      expect(
        run('{{ (a..b) }}', { a: 2n ** 64n, b: '-99999999999999999999' })
      ).toBe('18446744073709551616..-99999999999999999999');
    });

    it('compares by bounds', () => {
      expect(run('{% if (1..a) == (1..3) %}y{% endif %}', { a: 3n })).toBe('y');
      expect(run('{% if (1..3) contains a %}y{% endif %}', { a: 3n })).toBe(
        'y'
      );
      expect(run('{% if (1..3) contains a %}y{% endif %}', { a: [2] })).toBe(
        ''
      );
    });
  });

  describe('for loops', () => {
    it('iterates a Map and a null-prototype hash as pairs', () => {
      const template = '{% for p in h %}{{ p[0] }}={{ p[1] }};{% endfor %}';
      expect(
        renderTemplate(template, {
          h: new Map<unknown, unknown>([
            ['a', 1],
            [2, 'b'],
          ]),
        })
      ).toBe('a=1;2=b;');
      const hash = Object.assign(Object.create(null) as object, { x: 1 });
      expect(renderTemplate(template, { h: hash })).toBe('x=1;');
    });

    it('converts class instances and calls functions first', () => {
      class Items {
        toLiquid() {
          return [1, 2];
        }
      }
      const template = '{% for x in a %}{{ x }}{% else %}none{% endfor %}';
      expect(renderTemplate(template, { a: new Items() })).toBe('12');
      expect(renderTemplate(template, { a: () => ['f'] })).toBe('f');
      expect(renderTemplate(template, { a: new Set([1]) })).toBe('none');
      expect(renderTemplate(template, { a: 10n })).toBe('none');
    });

    it('calls a function item with the loop variables in scope as this', () => {
      const receivers: Record<string, unknown>[] = [];
      function item(this: Record<string, unknown>) {
        receivers.push({ ...this });
        expect(Object.getPrototypeOf(this)).toBeNull();
        return 'v';
      }
      const template =
        '{% for a in xs %}{% for b in ys %}{{ b }}{{ [k] }}{% endfor %}{% endfor %}';
      expect(renderTemplate(template, { xs: [1], ys: [item], k: 'b' })).toBe(
        'vv'
      );
      expect(receivers).toHaveLength(2);
      for (const receiver of receivers) {
        expect(Object.keys(receiver)).toEqual(['forloop', 'a', 'b']);
        expect(receiver).toMatchObject({
          a: 1,
          b: item,
          forloop: { index: 1 },
        });
      }
    });

    it('reads collections through own properties only', () => {
      const template =
        '{% for x in constructor %}{{ x }}{% else %}none{% endfor %}';
      expect(renderTemplate(template, {})).toBe('none');
      expect(
        renderTemplate(
          '{% for __proto__ in a %}{{ __proto__ }}{% endfor %}{{ __proto__ }}',
          {
            a: [1, 2],
          }
        )
      ).toBe('12');
    });

    it('shadows data with a nil item', () => {
      expect(
        renderTemplate('{% for x in a %}[{{ x }}]{% endfor %}{{ x }}', {
          a: [null],
          x: 'out',
        })
      ).toBe('[]out');
    });

    it('finds loop variables through bracketed roots', () => {
      expect(
        renderTemplate('{% for x in a %}{{ [n] }}{% endfor %}', {
          a: [1, 2],
          n: 'x',
          x: 'out',
        })
      ).toBe('12');
    });

    it('gives a nested loop of the same name its own variable and forloop', () => {
      expect(
        renderTemplate(
          '{% for x in a %}{{ x }}{{ forloop.index }}{% for x in b %}({{ x }}{{ forloop.index }}{{ [n] }}){% endfor %}{{ x }}{{ forloop.index }}{{ [n] }};{% endfor %}{{ x }}',
          { a: [1, 2], b: ['p', 'q'], n: 'x', x: 'out' }
        )
      ).toBe('11(p1p)(q2q)111;22(p1p)(q2q)222;out');
    });

    it('lets a variable named forloop hide the forloop', () => {
      expect(
        renderTemplate(
          '{% for forloop in a %}{{ forloop }}{{ ["forloop"] }}{% endfor %}',
          { a: ['x'] }
        )
      ).toBe('xx');
    });

    it('keeps parentloop as the outer forloop', () => {
      expect(
        renderTemplate(
          '{% for x in a %}{% for y in a %}{{ forloop.parentloop.index }}{{ forloop.parentloop.last }} {% endfor %}{% endfor %}',
          { a: [1, 2] }
        )
      ).toBe('1false 1false 2true 2true ');
    });

    it('gives each render its own loop state', () => {
      const template = compile(
        '{% for x in a limit: 1 %}{{ x }}{% endfor %}{% for x in a offset: continue %}{{ x }}{% endfor %}'
      );
      expect(template({ a: [1, 2, 3] })).toBe('123');
      expect(template({ a: [1, 2, 3] })).toBe('123');
    });

    it('keeps loop variables out of a nested render', () => {
      const inner = compile('[{{ x }}{{ forloop.index }}]');
      const template = compile('{% for x in a %}{{ x | nest }}{% endfor %}', {
        filters: { nest: () => inner({}) },
      });
      expect(template({ a: [1] })).toBe('[]');
    });

    it('wraps a collection that throws in a LiquidRenderError', () => {
      const throwing = {
        get k(): unknown {
          throw new Error('boom');
        },
      };
      const error = renderFailure('\n  {% for x in h %}{% endfor %}', {
        h: throwing,
      });
      expect(error).toMatchObject({ line: 2, column: 6 });
      const revocable = Proxy.revocable([], {});
      revocable.revoke();
      expect(() =>
        renderTemplate('{% for x in a %}{% endfor %}', { a: [revocable.proxy] })
      ).not.toThrow();
      const proxy = new Proxy([1], {
        get() {
          throw new Error('boom');
        },
      });
      renderFailure('{% for x in a %}{% endfor %}', { a: proxy });
    });

    it('rejects bad markup when compiling, even in a branch never taken', () => {
      const error = compileFailure(
        '{% if false %}\n  {% for x in a limit 2 %}{% endfor %}{% endif %}'
      );
      expect(error.message).toBe(
        'Expected ":" but found "2" in "x in a limit 2" at line 2, column 23'
      );
    });

    it('rejects a limit or offset that is not an integer', () => {
      const error = renderFailure('{% for x in a limit: n %}{% endfor %}', {
        a: [1],
        n: '1.5',
      });
      expect(error.message).toBe(
        'Limit must be an integer at line 1, column 4'
      );
      expect(
        renderFailure('{% for x in a offset: 2.0 %}{% endfor %}', { a: [1] })
          .message
      ).toMatch(/^Offset must be an integer/);
    });

    it('takes big integers as limits and offsets', () => {
      expect(
        renderTemplate('{% for x in a limit: n %}{{ x }}{% endfor %}', {
          a: [1, 2],
          n: 2n ** 70n,
        })
      ).toBe('12');
      expect(
        renderTemplate(
          '{% for x in a offset: 99999999999999999999 %}{{ x }}{% else %}none{% endfor %}',
          {
            a: [1],
          }
        )
      ).toBe('none');
    });

    it('evaluates a limit once', () => {
      let calls = 0;
      renderTemplate('{% for x in a limit: n %}{% endfor %}', {
        a: [1],
        n: () => ++calls,
      });
      expect(calls).toBe(1);
    });

    describe('break and continue', () => {
      it('apply to the innermost loop only', () => {
        expect(
          renderTemplate(
            '{% for i in (1..3) %}{% for j in (1..3) %}{% if j == 2 %}{% break %}{% endif %}{{ j }}{% endfor %}{{ i }},{% endfor %}'
          )
        ).toBe('11,12,13,');
      });

      it('stop the template outside a loop', () => {
        expect(
          renderTemplate('a{% if true %}{% break %}{% endif %}b{{ x }}', {
            x: 'x',
          })
        ).toBe('a');
      });
    });

    describe('the iterations limit', () => {
      function loop(n: number) {
        return `{% for i in (1..${n}) %}{% endfor %}`;
      }

      it('allows 100,000 passes', () => {
        expect(renderTemplate(loop(100_000))).toBe('');
      });

      it('stops the 100,001st pass at the for tag', () => {
        const error = limitFailure(() =>
          renderTemplate(`\n  ${loop(100_001)}`)
        );
        expect(error).toMatchObject({
          limit: 'iterations',
          max: 100_000,
          line: 2,
          column: 6,
        });
      });

      it('counts nested loops and loops in sequence', () => {
        const limits = { iterations: 10 };
        const nested =
          '{% for i in (1..2) %}{% for j in (1..4) %}{% endfor %}{% endfor %}';
        expect(renderTemplate(nested, {}, { limits })).toBe('');
        expect(() =>
          renderTemplate(
            `${nested}{% for i in (1..1) %}{% endfor %}`,
            {},
            { limits }
          )
        ).toThrow(LiquidLimitError);
        expect(() =>
          renderTemplate(
            '{% for i in (1..3) %}{% for j in (1..3) %}{% endfor %}{% endfor %}',
            {},
            { limits }
          )
        ).toThrow(LiquidLimitError);
      });

      it('counts arrays and hashes', () => {
        const limits = { iterations: 2 };
        const template = '{% for x in a %}{% endfor %}';
        expect(() =>
          renderTemplate(template, { a: [1, 2, 3] }, { limits })
        ).toThrow(LiquidLimitError);
        expect(() =>
          renderTemplate(template, { a: { x: 1, y: 2, z: 3 } }, { limits })
        ).toThrow(LiquidLimitError);
      });

      it('starts again for each render', () => {
        const template = compile(loop(3), { limits: { iterations: 3 } });
        expect(template()).toBe('');
        expect(template()).toBe('');
      });

      it('copies no more of a collection than the limit allows', () => {
        const sparse: unknown[] = [];
        sparse.length = 2 ** 32 - 1;
        const dense = Array.from({ length: 100_001 }, () => 1);
        const template = compile('{% for x in a %}{% endfor %}');
        function time(a: unknown[]) {
          return bestTime(() => {
            limitFailure(() => template({ a }));
          });
        }
        time(dense);
        expect(time(sparse)).toBeLessThan(time(dense) * 10);
        expect(
          renderTemplate(
            '{% for x in a reversed %}{{ forloop.length }}{% break %}{% endfor %}',
            { a: sparse }
          )
        ).toBe('4294967295');
      });

      it('reads only the items it visits from an array-like proxy', () => {
        let reads = 0;
        const proxy = new Proxy([], {
          get(target, key, receiver) {
            if (key === 'length') return 4e8;
            if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
            return Reflect.get(target, key, receiver) as unknown;
          },
        });
        const limits = { iterations: 10 };
        limitFailure(() =>
          renderTemplate(
            '{% for x in a %}{% endfor %}',
            { a: proxy },
            { limits }
          )
        );
        limitFailure(() =>
          renderTemplate(
            '{% for x in a reversed %}{% endfor %}',
            { a: proxy },
            { limits }
          )
        );
        expect(reads).toBeLessThan(30);
      });

      it('lets a break end a huge range early', () => {
        expect(
          renderTemplate(
            '{% for i in (1..1000000000000) %}{% if i > 3 %}{% break %}{% endif %}{{ i }}{% endfor %}'
          )
        ).toBe('123');
        expect(
          renderTemplate(
            '{% for i in (1..a) %}{% if i > 2 %}{% break %}{% endif %}{{ i }}{% endfor %}',
            { a: 2n ** 80n },
            { limits: { iterations: Infinity } }
          )
        ).toBe('12');
      });
    });

    describe('the length limit', () => {
      it('counts text repeated by a loop', () => {
        const limits = { length: 100 };
        const template = '{% for i in (1..n) %}0123456789{% endfor %}';
        expect(renderTemplate(template, { n: 10 }, { limits })).toHaveLength(
          100
        );
        const error = limitFailure(() =>
          renderTemplate(`\n${template}`, { n: 11 }, { limits })
        );
        expect(error).toMatchObject({ limit: 'length', line: 2, column: 4 });
      });

      it('counts text in nested loops and branches', () => {
        const limits = { length: 100 };
        expect(() =>
          renderTemplate(
            '{% for i in (1..5) %}{% for j in (1..5) %}{% if true %}12345{% endif %}{% endfor %}{% endfor %}',
            {},
            { limits }
          )
        ).toThrow(LiquidLimitError);
      });

      it('ends in a LiquidLimitError however high the limit', () => {
        const limits = { length: Infinity, iterations: 40 };
        const error = limitFailure(() =>
          renderTemplate(
            '{% for i in (1..40) %}{{ s }}{% endfor %}',
            { s: 'x'.repeat(2 ** 24) },
            { escape: false, limits }
          )
        );
        expect(error.max).toBe(2 ** 29 - 24);
        limitFailure(() =>
          renderTemplate(
            `{% for i in (1..40) %}${'x'.repeat(2 ** 24)}{% endfor %}`,
            {},
            { limits }
          )
        );
      });

      it('counts text after the last output', () => {
        const limits = { length: 10 };
        limitFailure(() =>
          renderTemplate('{{ a }}xxxxx', { a: '12345678' }, { limits })
        );
        limitFailure(() => renderTemplate('x'.repeat(11), {}, { limits }));
        expect(renderTemplate('x'.repeat(10), {}, { limits })).toHaveLength(10);
      });

      it('counts what came before the loop', () => {
        const limits = { length: 10 };
        expect(() =>
          renderTemplate(
            '{{ a }}{% for i in (1..3) %}x{% endfor %}',
            { a: '12345678' },
            { limits }
          )
        ).toThrow(LiquidLimitError);
      });
    });

    describe('scaling', () => {
      it('never builds the items of a range', () => {
        function time(n: number) {
          const template = compile(
            `{% for i in (1..${n}) limit: 3 %}{{ i }}{% endfor %}`
          );
          return bestTime(() => {
            for (let i = 0; i < 1000; i++) template();
          });
        }
        time(10);
        expect(time(1e15)).toBeLessThan(time(10) * 4);
      });

      it('renders long loops in linear time', () => {
        function time(n: number) {
          return bestTime(() =>
            renderTemplate('{% for i in (1..n) %}<{{ i }}>{% endfor %}', { n })
          );
        }
        time(1000);
        expect(time(64_000) / time(8000)).toBeLessThan(8 * 3);
      });
    });
  });

  describe('scaling', () => {
    it('renders long templates in linear time', () => {
      function template(n: number) {
        return '{% if a %}{{ x }}{% elsif b %}y{% else %}z{% endif %}\n'.repeat(
          n
        );
      }
      function time(n: number) {
        const source = template(n);
        return bestTime(() => run(source, { b: true }));
      }
      time(1000);
      expect(time(32_000) / time(4000)).toBeLessThan(8 * 3);
    });
  });
});

describe('custom filters', () => {
  /** What each call of `probe` received, and the template's output. */
  function probe(template: string, variables: object = {}, options = {}) {
    const calls: unknown[][] = [];
    const filters = {
      probe(this: unknown, ...args: unknown[]) {
        calls.push([this, ...args]);
        return 'ok';
      },
    };
    const output = renderTemplate(template, variables, { ...options, filters });
    return { calls, output };
  }

  describe('are called', () => {
    it('with the input, then positional arguments, and this undefined', () => {
      const { calls } = probe('{{ a | probe: 1, "x", b }}', { a: 'A', b: [2] });
      expect(calls).toEqual([[undefined, 'A', 1, 'x', [2]]]);
    });

    it('with keywords last, as one null-prototype object', () => {
      const { calls } = probe('{{ a | probe: k: 1, 2, j: "x" }}', { a: 'A' });
      const keywords = calls[0].at(-1) as object;
      expect(calls[0].slice(1, -1)).toEqual(['A', 2]);
      expect(Object.getPrototypeOf(keywords)).toBeNull();
      expect({ ...keywords }).toEqual({ k: 1, j: 'x' });
    });

    it('without arguments the call leaves out', () => {
      const { calls } = probe('{{ a | probe }}{{ a | probe: 1 }}', { a: 'A' });
      expect(calls.map((call) => call.length - 1)).toEqual([1, 2]);
    });

    it('with nil for a missing input', () => {
      expect(probe('{{ nope | probe }}').calls).toEqual([[undefined, null]]);
      const probeInput = vi.fn();
      compile('{{ a | probe }}', { filters: { probe: probeInput } })();
      expect(probeInput).toHaveBeenCalledWith(null);
    });

    it('with nil for a missing variable passed as an argument', () => {
      const { calls } = probe('{{ a | probe: nope, k: nope }}', { a: 'A' });
      expect(calls[0].slice(1, 3)).toEqual(['A', null]);
      expect({ ...(calls[0][3] as object) }).toEqual({ k: null });
    });

    it('with as many arguments as the template gives', () => {
      const { calls } = probe('{{ 0 | probe: 1, 2, 3, 4, 5, 6 }}');
      expect(calls[0]).toHaveLength(8);
    });

    it('without the argument count check of the built-in they override', () => {
      function join(...args: unknown[]) {
        return args.length;
      }
      const filters = { join };
      expect(renderTemplate('{{ 0 | join: 1, 2, 3 }}', {}, { filters })).toBe(
        '4'
      );
    });
  });

  describe('receive plain values', () => {
    it('a safe value as its HTML', () => {
      const html = safe('<b>');
      const { calls } = probe('{{ h | probe: h, k: h }}', { h: html });
      expect(calls[0].slice(1, 3)).toEqual(['<b>', '<b>']);
      expect({ ...(calls[0][3] as object) }).toEqual({ k: '<b>' });
    });

    it('a whole float as a number and a big integer as a BigInt', () => {
      const { calls } = probe(
        '{{ 2.0 | probe: 1.5 | times: 2 }}{{ 3.0 | times: 1.0 | probe }}{{ 99999999999999999999 | probe }}'
      );
      expect(calls.map((call) => call[1])).toEqual([
        2,
        3,
        99999999999999999999n,
      ]);
      expect(typeof calls[0][1]).toBe('number');
      expect(typeof calls[1][1]).toBe('number');
    });

    it('exact decimal results as floats', () => {
      const { calls } = probe('{{ 0.1 | plus: 0.2 | probe: 0.5 }}');
      expect(calls[0].slice(1)).toEqual([0.3, 0.5]);
    });

    it('a range as a new array of its integers', () => {
      const { calls } = probe(
        '{{ (1..3) | probe: (a..2) }}{{ (1..3) | probe }}',
        {
          a: 2n ** 64n,
        }
      );
      expect(calls[0].slice(1)).toEqual([[1, 2, 3], []]);
      expect(calls[1][1]).toEqual([1, 2, 3]);
      expect(calls[1][1]).not.toBe(calls[0][1]);
      const big = probe('{{ (a..b) | probe }}', {
        a: 2n ** 64n,
        b: 2n ** 64n + 1n,
      });
      expect(big.calls[0][1]).toEqual([2n ** 64n, 2n ** 64n + 1n]);
    });

    it('counting a range against the item budget before building it', () => {
      const filters = { probe: vi.fn() };
      limitFailure(() =>
        renderTemplate('{{ (1..1000000000) | probe }}', {}, { filters })
      );
      limitFailure(() =>
        renderTemplate(
          '{{ 1 | probe: (1..6), (1..5) }}',
          {},
          {
            filters,
            limits: { length: 10 },
          }
        )
      );
      expect(filters.probe).not.toHaveBeenCalled();
    });
  });

  describe('receive arrays and hashes', () => {
    function bare(entries: object) {
      return Object.assign(Object.create(null) as object, entries);
    }

    it('as copies, with engine values inside made plain', () => {
      const h = safe('<b>');
      const variables = {
        list: [h, [h, 1]],
        hash: { h, n: [h] },
        bare: bare({ h }),
        map: new Map<unknown, unknown>([['h', h]]),
      };
      const { calls } = probe(
        '{{ list | probe: hash, bare, map, k: list }}',
        variables
      );
      const [, list, hash, nullProto, map, keywords] = calls[0];
      expect(list).toEqual(['<b>', ['<b>', 1]]);
      expect(hash).toEqual({ h: '<b>', n: ['<b>'] });
      expect({ ...(nullProto as object) }).toEqual({ h: '<b>' });
      expect(map).toEqual(new Map([['h', '<b>']]));
      expect((keywords as { k: unknown }).k).toEqual(['<b>', ['<b>', 1]]);
      expect(variables.list[0]).toBe(h);
    });

    it('as they are when nothing inside needs to change', () => {
      const list = [1, ['a']];
      const hash = { a: list };
      const { calls } = probe('{{ list | probe: hash }}', { list, hash });
      expect(calls[0][1]).toBe(list);
      expect(calls[0][2]).toBe(hash);
    });

    it('with the parts a safe value splits into as strings', () => {
      const { calls } = probe('{{ h | split: "," | probe }}', {
        h: safe('<b>,<i>'),
      });
      expect(calls[0][1]).toEqual(['<b>', '<i>']);
    });

    it('with whole floats and ranges in keywords made plain', () => {
      const { calls } = probe(
        '{% assign f = 2.0 | times: 1 %}{% assign r = (1..2) %}{{ x | probe: f: f, r: r }}'
      );
      expect({ ...(calls[0][2] as object) }).toEqual({ f: 2, r: [1, 2] });
      expect(typeof (calls[0][2] as { f: unknown }).f).toBe('number');
    });

    it('that hold themselves, without looping', () => {
      const list: unknown[] = [safe('<b>')];
      list.push(list);
      const { calls } = probe('{{ list | probe }}', { list });
      const copy = calls[0][1] as unknown[];
      expect(copy[0]).toBe('<b>');
      expect(copy[1]).toBe(list);
    });

    it('counting what they read against the length limit', () => {
      const filters = { probe: vi.fn() };
      const limits = { length: 5 };
      const list = [safe('a'), 2, 3, 4, 5, 6];
      limitFailure(() =>
        renderTemplate('{{ list | probe }}', { list }, { filters, limits })
      );
      limitFailure(() =>
        renderTemplate(
          '{{ a | probe: a }}',
          { a: [safe('a'), 2, 3] },
          { filters, limits }
        )
      );
      expect(filters.probe).not.toHaveBeenCalled();
    });

    it('never as safe values they could change', () => {
      const bad = '<img>';
      const filters = {
        mut: (items: unknown) => {
          for (const item of items as object[]) {
            try {
              (item as { html: string }).html = bad;
            } catch {
              // Strings and frozen values can't be changed.
            }
          }
          return '';
        },
      };
      expect(
        renderTemplate(
          '{% capture c %}a,b{% endcapture %}{% assign p = c | split: "," %}{{ p | mut }}{{ c }}{{ p | join }}',
          {},
          { filters }
        )
      ).toBe('a,ba b');
      expect(Object.isFrozen(safe('x'))).toBe(true);
    });
  });

  describe('after an escaping filter', () => {
    const filters = {
      ret: (_input: unknown, value: unknown) => value,
      cat: (input: unknown, value: unknown) =>
        `${String(input)}${String(value)}`,
      id: (input: unknown) => input,
      html: () => safe('<i>'),
    };
    const variables = { x: 'hi', bad: '<img>' };
    function run(template: string) {
      return renderTemplate(template, variables, { filters });
    }

    it.each(['escape', 'h', 'escape_once'])(
      'leave escaping on after %s',
      (escaping) => {
        expect(run(`{{ x | ${escaping} | ret: bad }}`)).toBe('&lt;img&gt;');
        expect(run(`{{ x | ${escaping} | cat: bad }}`)).toBe('hi&lt;img&gt;');
        expect(run(`{{ x | ${escaping} | ret: bad | upcase }}`)).toBe(
          '&lt;IMG&gt;'
        );
        expect(
          run(
            `{% assign y = x | ${escaping} | ret: bad %}{{ y }}{{ y | upcase }}`
          )
        ).toBe('&lt;img&gt;&lt;IMG&gt;');
      }
    );

    it('escape again what was already escaped', () => {
      expect(run('{{ bad | escape | id }}')).toBe('&amp;lt;img&amp;gt;');
    });

    it('print a safe() result as it is', () => {
      expect(run('{{ x | escape | html }}')).toBe('<i>');
      expect(run('{% assign y = x | escape | html %}{{ y }}')).toBe('<i>');
    });

    it('leave the author in charge when an escaping filter follows', () => {
      expect(run('{{ x | ret: bad | escape }}')).toBe('&lt;img&gt;');
      expect(run('{{ x | ret: bad | raw }}')).toBe('<img>');
    });
  });

  describe('results', () => {
    it('are escaped unless they come from safe()', () => {
      const filters = { tag: () => '<b>', html: () => safe('<i>') };
      expect(
        renderTemplate('{{ a | tag }}{{ a | html }}', {}, { filters })
      ).toBe('&lt;b&gt;<i>');
    });

    it('are not kept safe for a safe input', () => {
      const filters = { same: (input: unknown) => input };
      const variables = { h: safe('<b>') };
      expect(
        renderTemplate('{{ h | same }}{{ h | same | upcase }}', variables, {
          filters,
        })
      ).toBe('&lt;b&gt;&lt;B&gt;');
      expect(
        renderTemplate('{% assign x = h | same %}{{ x }}', variables, {
          filters,
        })
      ).toBe('&lt;b&gt;');
    });

    it('are held to the length limit', () => {
      const limits = { length: 50 };
      const filters = {
        long: () => 'x'.repeat(51),
        many: () => Array.from({ length: 51 }, () => 1),
      };
      for (const name of ['long', 'many']) {
        const template = `\n {% assign x = 1 | ${name} %}`;
        expect(
          limitFailure(() => renderTemplate(template, {}, { filters, limits }))
        ).toMatchObject({ line: 2, column: 20 });
      }
      expect(
        renderTemplate(
          '{% assign x = 1 | many | size %}{{ x }}',
          {},
          {
            filters: { many: () => Array.from({ length: 50 }, () => 1) },
            limits,
          }
        )
      ).toBe('50');
    });

    it('that cannot be read give a LiquidRenderError', () => {
      const { proxy, revoke } = Proxy.revocable([], {});
      revoke();
      const filters = {
        revoked: () => proxy,
        symbol: () => Symbol('s'),
        getter: () => ({
          get a(): unknown {
            throw new Error('boom');
          },
        }),
      };
      for (const template of [
        '{{ x | revoked }}',
        '{{ x | revoked | upcase }}',
        '{{ x | getter }}',
        '{% assign y = x | revoked %}{% for i in y %}{% endfor %}',
        '{% assign y = x | getter %}{% if y.a %}{% endif %}',
      ]) {
        renderFailure(template, {}, { filters });
      }
      expect(renderTemplate('{{ x | symbol }}', {}, { filters })).toBe(
        'Symbol(s)'
      );
    });
  });

  describe('that return a promise', () => {
    it('give a LiquidRenderError at the filter, without awaiting it', () => {
      const then = vi.fn();
      const callable = Object.assign(() => 1, { then });
      const filters = {
        promise: () => Promise.resolve(1),
        thenable: () => ({ then }),
        callable: () => callable,
        // eslint-disable-next-line @typescript-eslint/require-await -- an async filter is what is tested
        async: async () => 1,
      };
      for (const name of Object.keys(filters)) {
        const error = renderFailure(`\n {{ x | ${name} }}`, {}, { filters });
        expect(error.message).toBe(
          `Filter "${name}" returned a promise; filters must be synchronous at line 2, column 9`
        );
      }
      expect(then).not.toHaveBeenCalled();
      const plain = { then: 1 };
      expect(
        renderTemplate(
          '{{ x | obj | size }}',
          {},
          { filters: { obj: () => plain } }
        )
      ).toBe('1');
    });
  });

  describe('that throw', () => {
    it('have a forged LiquidError wrapped, not passed through', () => {
      const forged = Object.create(LiquidError.prototype) as Error;
      const proxy = new Proxy(
        {},
        { getPrototypeOf: () => LiquidRenderError.prototype }
      );
      for (const thrown of [forged, proxy]) {
        const filters = {
          boom: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- a forgery is what is tested
            throw thrown;
          },
        };
        const error = renderFailure('{{ x | boom }}', {}, { filters });
        expect(error.message).toMatch(/^Filter "boom" threw an error/);
        expect(error.cause).toBe(thrown);
      }
    });

    it('give a LiquidRenderError at the filter, with the cause', () => {
      const cause = new Error('<secret>');
      const filters = {
        boom: () => {
          throw cause;
        },
      };
      const error = renderFailure(
        'a\n  {{ x | upcase | boom }}',
        {},
        {
          filters,
        }
      );
      expect(error.message).toBe(
        'Filter "boom" threw an error at line 2, column 19'
      );
      expect(error.cause).toBe(cause);
    });

    it('give a LiquidRenderError for anything thrown', () => {
      const filters = {
        boom: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- what is thrown is the point
          throw 'text';
        },
      };
      expect(renderFailure('{{ x | boom }}', {}, { filters }).cause).toBe(
        'text'
      );
    });

    it('have a LiquidError they throw wrapped, as their own failure', () => {
      const forged = new LiquidRenderError('Forged', { line: 9, column: 9 });
      const filters = {
        boom: () => {
          throw forged;
        },
      };
      const error = renderFailure('\n{{ x | boom }}', {}, { filters });
      expect(error.message).toBe(
        'Filter "boom" threw an error at line 2, column 8'
      );
      expect(error.cause).toBe(forged);
    });

    it('pass a LiquidLimitError through, so its limit stays accurate', () => {
      const limit = new LiquidLimitError('work', 5, { line: 9, column: 9 });
      const filters = {
        boom: () => {
          throw limit;
        },
      };
      expect(
        thrown(() => renderTemplate('{{ x | boom }}', {}, { filters }))
      ).toBe(limit);
    });
  });

  describe('whose template fails inside', () => {
    it('wrap its render error at the outer filter', () => {
      const inner = compile('{{ x | divided_by: 0 }}');
      const filters = { nest: () => inner({ x: 1 }) };
      const error = renderFailure('\n\n{{ x | nest }}', {}, { filters });
      expect(error.message).toBe(
        'Filter "nest" threw an error at line 3, column 8'
      );
      expect(error.cause).toBeInstanceOf(LiquidRenderError);
      expect(error.cause).toMatchObject({ line: 1, column: 1 });
    });

    it('wrap its syntax error at the outer filter', () => {
      const filters = { nest: () => compile('\n{% if %}')({}) };
      const error = renderFailure('{{ x | nest }}', {}, { filters });
      expect(error.message).toMatch(/^Filter "nest" threw an error at line 1/);
      expect(error.cause).toHaveProperty('name', 'LiquidSyntaxError');
    });

    it('wrap errors from a getter or toLiquid that renders it', () => {
      const inner = compile('{{ 1 | divided_by: 0 }}');
      const variables = {
        a: {
          get b(): unknown {
            return inner();
          },
        },
        c: new (class {
          toLiquid = () => inner();
        })(),
      };
      for (const template of ['\n {{ a.b }}', '\n {{ c }}']) {
        const error = renderFailure(template, variables);
        expect(error).toMatchObject({ line: 2, column: 2 });
        expect(error.cause).toBeInstanceOf(LiquidRenderError);
      }
    });

    it('pass its limit error through with its own limit and max', () => {
      const inner = compile('{% for i in (1..5) %}{% endfor %}', {
        limits: { iterations: 2 },
      });
      const filters = { nest: () => inner() };
      const error = limitFailure(() =>
        renderTemplate('{{ x | nest }}', {}, { filters })
      );
      expect(error).toMatchObject({ limit: 'iterations', max: 2 });
    });
  });

  describe('that render a template', () => {
    // A hundred parts each, so the templates fit within the limit.
    const limits = { length: 200 };
    function parts(count: number) {
      return Array(count).fill('a').join(',');
    }
    const inner = compile('{% assign p = s | split: "," %}', { limits });
    const failing = compile('{{ x | divided_by: 0 }}');
    const filters = {
      nest: () => inner({ s: parts(100) }),
      fail: () => {
        try {
          failing({ x: 1 });
        } catch {
          // The outer render carries on.
        }
        return 'caught';
      },
      failThenThrow: () => {
        filters.fail();
        throw new Error('boom');
      },
    };
    function outer(between: string, after: number) {
      return renderTemplate(
        `{% assign p = s | split: "," %}{{ x | ${between} }}\n{% assign q = t | split: "," %}{{ q | size }}`,
        { s: parts(100), t: parts(after) },
        { filters, limits }
      );
    }

    it('leave the item budget of the outer render as it was', () => {
      expect(outer('nest', 100)).toBe('\n100');
      expect(limitFailure(() => outer('nest', 101))).toMatchObject({
        line: 2,
      });
    });

    it('leave the outer render as it was when they throw', () => {
      expect(outer('fail', 100)).toBe('caught\n100');
      expect(limitFailure(() => outer('fail', 101))).toMatchObject({
        line: 2,
        column: 4,
      });
    });

    it('leave the outer position as it was when they throw', () => {
      const template =
        '\n\n  {{ x | fail | divided_by: 0 }}{{ x | failThenThrow }}';
      expect(renderFailure(template, {}, { filters })).toMatchObject({
        line: 3,
        column: 3,
      });
      const after = renderFailure(
        template.replace('divided_by: 0', 'size'),
        {},
        {
          filters,
        }
      );
      expect(after.message).toMatch(
        /^Filter "failThenThrow" threw an error at line 3, column 31/
      );
    });

    it('leave safe values safe', () => {
      const html = safe('<b>');
      const nested = {
        nest: () => safe(renderTemplate('{{ h }}', { h: '<i>' })),
      };
      expect(
        renderTemplate(
          '{{ h | nest }}{{ h }}',
          { h: html },
          {
            filters: nested,
          }
        )
      ).toBe('&lt;i&gt;<b>');
    });
  });
});
