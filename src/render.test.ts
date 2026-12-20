import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  bestTime,
  compileFailure,
  limitFailure,
  renderFailure,
  renderTemplate,
  thrown,
  withLength,
} from '../test/helpers.ts';
import { LiquidLimitError, LiquidRenderError } from './errors.ts';
import { safe } from './escape.ts';
import { compile } from './index.ts';
import { all as everyFilter } from './filters/entry.ts';
import { HTML } from './filters/html.ts';
import { table } from './filters/index.ts';
import { parse as parseWith } from './parse.ts';
import { render } from './render.ts';

const BUILTINS = table(HTML, everyFilter);

/** Parses with every filter built in, as the default entry does. */
function parse(source: string, options = {}) {
  return parseWith(source, options, BUILTINS);
}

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
      const opens = Array.from(
        { length: levels },
        (_, i) => `${open(i)}<${i}>`
      );
      const closes = Array.from(
        { length: levels },
        (_, i) => `</${levels - 1 - i}>{% endif %}`
      );
      return `${opens.join('')}x${closes.join('')}`;
    }
    function spread(open: (i: number) => string) {
      const opens = Array.from({ length: levels }, (_, i) => `${open(i)}\n`);
      return `${opens.join('')}x${'\n{%\n  endif\n%}'.repeat(levels)}`;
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
      const template = `${'{% if a %}'.repeat(100)}x${'{% endif %}'.repeat(100)}`;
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
    it('stops at the output that makes the result too long', () => {
      withLength(10, () => {
        expect(run('{{ a }}{{ a }}', { a: 'x'.repeat(5) })).toBe(
          'x'.repeat(10)
        );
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
    });

    it.each([
      ['{{ a }}', { a: { k: '"'.repeat(11) } }],
      ['{% if "x" contains a %}y{% endif %}', { a: { k: '"'.repeat(11) } }],
      ['{{ a | append: "" }}', { a: ['\n'.repeat(11)] }],
      ['{{ a | newline_to_br }}', { a: '\n'.repeat(11) }],
    ])('stops %s before it grows a long string', (template, variables) => {
      withLength(10, () => {
        expect(() => run(template, variables)).toThrow(LiquidLimitError);
      });
    });

    it('stops an assign that stores a value longer than the limit', () => {
      withLength(50, () => {
        const template = '{% assign s = a %}';
        expect(run(template, { a: 'x'.repeat(50) })).toBe('');
        const error = limitFailure(() => run(template, { a: 'x'.repeat(51) }));
        expect(error).toMatchObject({ limit: 'length', max: 50 });
      });
    });

    it('counts text toward the length', () => {
      withLength(10, () => {
        expect(() => run('123456789{{ a }}', { a: 'xx' })).toThrow(
          LiquidLimitError
        );
      });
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
    it('wraps a host error thrown while printing, keeping it as the cause', () => {
      const boom = new Error('boom');
      const x = {
        get a() {
          throw boom;
        },
      };
      const error = renderFailure('\n {{ x }}', { x });
      expect(error).toBeInstanceOf(LiquidRenderError);
      expect(error).toMatchObject({
        message: 'Printing failed at line 2, column 2',
        line: 2,
        column: 2,
      });
      expect(error.cause).toBe(boom);
    });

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
      expect(error.message).toBe('Non-integer range bound at line 2, column 2');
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

    it('names what host data broke', () => {
      const throwing = {
        get x(): unknown {
          throw new Error('boom');
        },
      };
      expect(
        renderFailure('{{ l | uniq | size }}', { l: [throwing, { x: 1 }] })
          .message
      ).toBe('Filter "uniq": Comparison failed at line 1, column 8');
      const list = new Proxy([], {
        get(target, key) {
          if (key === 'length') throw new Error('boom');
          return Reflect.get(target, key) as unknown;
        },
      });
      const error = renderFailure('{% for i in l %}{% endfor %}', { l: list });
      expect(error.message).toBe(
        'Reading a collection failed at line 1, column 4'
      );
      expect(error.cause).toEqual(new Error('boom'));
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
      for (const renderWith of [run, escaped]) {
        expect(
          renderWith('{{ s | escape }}|{{ s | escape_once }}|{{ s | h }}', {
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

    it('gives plain text when no safe value goes into a filter', () => {
      expect(
        escaped('{{ 2.0 | remove_first: nil | append: "&" | last }}')
      ).toBe('&amp;');
      expect(escaped('{{ a | join: "&" | size }}', { a: [1, 2] })).toBe('3');
    });

    it('escapes plain text that meets a safe argument, once', () => {
      const s = safe('<b>');
      expect(escaped('{{ t | append: s }}', { s, t: 'a&' })).toBe('a&amp;<b>');
      expect(escaped('{{ t | escape | append: s }}', { s, t: '<' })).toBe(
        '&lt;<b>'
      );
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
      it('prints text as long as the limit', () => {
        withLength(10, () => {
          expect(escaped('{{ x }}', { x: 'a'.repeat(10) })).toBe(
            'a'.repeat(10)
          );
        });
      });

      it('rejects longer text before escaping it', () => {
        withLength(10, () => {
          expect(() => escaped('{{ x }}', { x: '<'.repeat(11) })).toThrow(
            LiquidLimitError
          );
        });
      });

      it('checks an array as its elements are joined', () => {
        withLength(10, () => {
          const a = ['a'.repeat(6), ['a'.repeat(6)]];
          for (const renderWith of [run, escaped]) {
            expect(() => renderWith('{{ a }}', { a })).toThrow(
              LiquidLimitError
            );
          }
          expect(() => escaped('{{ a }}', { a: ['<', '<', '<'] })).toThrow(
            LiquidLimitError
          );
        });
      });

      it.each([
        '{{ x | escape | append: "" }}',
        '{{ x | h | append: "" }}',
        '{{ x | escape_once | append: "" }}',
      ])('rejects longer text before %s escapes it', (template) => {
        withLength(10, () => {
          expect(() => escaped(template, { x: '<'.repeat(11) })).toThrow(
            LiquidLimitError
          );
        });
      });
    });

    it('passes keyword arguments as one final hash', () => {
      expect(run('{{ x | append: b: 1, a: 2, b: 3 }}', { x: '<' })).toBe(
        '<{"b"=>3, "a"=>2}'
      );
    });
  });

  describe('filters', () => {
    it.each([
      ['{{ x | append }}', 'takes 1 argument, not 0'],
      ['{{ x | append: 1, 2 }}', 'takes 1 argument, not 2'],
      ['{{ x | escape: 1 }}', 'takes 0 arguments, not 1'],
      ['{{ x | escape: a: 1 }}', 'takes 0 arguments, not 1'],
      ['{{ x | newline_to_br: 1 }}', 'takes 0 arguments, not 1'],
      ['{{ x | slice }}', 'takes 1\\.\\.2 arguments, not 0'],
      ['{{ x | slice: 1, 2, 3 }}', 'takes 1\\.\\.2 arguments, not 3'],
    ])(
      'rejects %s, with the wrong number of arguments, at the filter when rendered',
      (template, counts) => {
        const error = renderFailure(
          `\n {{ y }}${template}`,
          {},
          { escape: false }
        );
        expect(error.message).toMatch(
          new RegExp(`^Filter "\\w+" ${counts} at line 2, column 16$`)
        );
        expect(run(`{% if false %}${template}{% endif %}ok`)).toBe('ok');
      }
    );

    it('rejects arguments to newline_to_br with escaping on', () => {
      expect(renderFailure('{{ x | newline_to_br: 1 }}', {}).message).toMatch(
        /^Filter "newline_to_br" takes 0 arguments, not 1/
      );
    });

    it('turns a native error from a filter into a LiquidRenderError', () => {
      const filters = {
        grow: () => {
          throw new RangeError('Invalid string length');
        },
      };
      const error = renderFailure('{{ x | grow }}', {}, { filters });
      expect(error.message).toMatch(/^Filter "grow" failed/);
      expect(error.cause).toBeInstanceOf(RangeError);
    });

    it('refuses to append past the longest string the engine can hold', () => {
      // Each side is half the longest string the engine can hold.
      const half = 'a'.repeat(2 ** 28);
      const error = limitFailure(() =>
        renderTemplate(
          '{{ x | append: x }}',
          { x: half },
          { escape: false, limits: { length: Infinity, work: Infinity } }
        )
      );
      expect(error.limit).toBe('length');
    });

    describe('a built-in that fails', () => {
      it.each([
        ['{{ 1 | divided_by: 0 }}', {}, 'divided_by', 'Divided by 0'],
        ['{{ 1 | modulo: 0 }}', {}, 'modulo', 'Divided by 0'],
        ['{{ "x" | slice: "a" }}', {}, 'slice', 'Invalid integer'],
        [
          '{{ 1 | round: 3000000000 }}',
          {},
          'round',
          'Decimal places must be from -2147483648 to 2147483647',
        ],
        ['{{ l | sort }}', { l: [1, 'a'] }, 'sort', "Can't sort mixed types"],
        [
          '{{ l | concat: 1 }}',
          { l: [] },
          'concat',
          'Argument must be an array',
        ],
      ])('names the filter in %s', (template, variables, name, reason) => {
        const error = renderFailure(template, variables);
        const column = template.indexOf(name) + 1;
        expect(error.message).toBe(
          `Filter "${name}": ${reason} at line 1, column ${column}`
        );
        expect(error).toMatchObject({ line: 1, column });
        expect(error.cause).toBeUndefined();
      });

      it('keeps the text of an arity error, positioned at the filter', () => {
        expect(renderFailure('{{ 1 | upcase: 2 }}').message).toBe(
          'Filter "upcase" takes 0 arguments, not 1 at line 1, column 8'
        );
      });

      it('names the filter as the template calls it', () => {
        const filters = { split_by: everyFilter.divided_by };
        expect(
          renderFailure('{{ 1 | split_by: 0 }}', {}, { filters }).message
        ).toBe('Filter "split_by": Divided by 0 at line 1, column 8');
      });

      it('points at the failing filter of a chain', () => {
        const error = renderFailure(
          '{{ 10 | plus: 1 | divided_by: 0 | append: "x" }}'
        );
        expect(error.message).toBe(
          'Filter "divided_by": Divided by 0 at line 1, column 19'
        );
      });

      it('points at a filter in an assign and in a block', () => {
        expect(
          renderFailure('\n{% assign a = 1 | divided_by: 0 %}')
        ).toMatchObject({ line: 2, column: 19 });
        expect(
          renderFailure(
            '{% for i in (1..2) %}{% if true %}\n  {{ i | divided_by: 0 }}{% endif %}{% endfor %}'
          )
        ).toMatchObject({ line: 2, column: 10 });
      });

      it('counts CRLF as one line break and emoji as two columns', () => {
        expect(renderFailure('a\r\n\r\n{{ 1 | divided_by: 0 }}')).toMatchObject(
          { line: 3, column: 8 }
        );
        expect(renderFailure('😀{{ 1 | divided_by: 0 }}')).toMatchObject({
          line: 1,
          column: 10,
        });
      });

      it('keeps the cause of an error from host data', () => {
        const throwing = new (class {
          toString(): string {
            throw new Error('boom');
          }
        })();
        const error = renderFailure(
          '\n  {{ x | append: y }}',
          { x: 'a', y: throwing },
          { escape: false }
        );
        expect(error.message).toBe(
          'Filter "append": Printing failed at line 2, column 10'
        );
        expect(error.cause).toEqual(new Error('boom'));
      });

      it('passes a limit error through at the output', () => {
        const error = limitFailure(() =>
          renderTemplate(
            '\n {{ x | append: x }}',
            { x: 'a'.repeat(20) },
            {
              limits: { length: 25 },
            }
          )
        );
        expect(error.message).toBe('Length exceeded 25 at line 2, column 2');
      });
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
    });
  });

  describe('the work limit within one expression', () => {
    // Its size reads 15,625 units of work and checks none of them.
    const huge = 1n << 1_000_000n;
    const limits = { work: 10_000 };

    /** Variables whose `spy` records each read. */
    function spied() {
      const reads: string[] = [];
      const variables = {
        n: huge,
        a: {},
        get spy() {
          reads.push('spy');
          return 1;
        },
      };
      return { reads, variables };
    }

    it.each([
      ['each operand of and', '{% if n.size and spy %}{% endif %}'],
      ['each operand of or', '{% if false or n.size or spy %}{% endif %}'],
      ['each computed key', '{{ a[n.size][spy] }}'],
      ['each filter argument', '{{ "a" | slice: n.size, spy }}'],
      ['each keyword argument', '{{ 1 | default: 2, k: n.size, j: spy }}'],
      ['a predicate comparison', '{% if n.size == blank or spy %}{% endif %}'],
    ])('checks after %s', (_, template) => {
      const { reads, variables } = spied();
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits })
      );
      expect(error).toMatchObject({ limit: 'work', max: 10_000 });
      expect(reads).toEqual([]);
    });

    it.each([
      ['an output', '{{ n.size | f }}'],
      ['an assign', '{% assign x = n.size | f %}'],
      ['a custom filter argument', '{{ 1 | f: n.size, spy }}'],
    ])("checks %s's expression before a filter runs", (_, template) => {
      const { reads, variables } = spied();
      function f() {
        reads.push('f');
      }
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits, filters: { f } })
      );
      expect(error).toMatchObject({ limit: 'work', max: 10_000 });
      expect(reads).toEqual([]);
    });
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
      expect(
        renderTemplate('{% for x in a %}{% endfor %}', { a: [revocable.proxy] })
      ).toBe('');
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
        'Expected ":" but found "2" at line 2, column 23'
      );
    });

    it('rejects a limit or offset that is not an integer', () => {
      const error = renderFailure('{% for x in a limit: n %}{% endfor %}', {
        a: [1],
        n: '1.5',
      });
      expect(error.message).toBe('Non-integer limit at line 1, column 4');
      expect(
        renderFailure('{% for x in a offset: 2.0 %}{% endfor %}', { a: [1] })
          .message
      ).toMatch(/^Non-integer offset/);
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
        expect(
          limitFailure(() =>
            renderTemplate(
              '{% for x in a %}{% endfor %}',
              { a: proxy },
              { limits }
            )
          )
        ).toMatchObject({ limit: 'iterations' });
        expect(
          limitFailure(() =>
            renderTemplate(
              '{% for x in a reversed %}{% endfor %}',
              { a: proxy },
              { limits }
            )
          )
        ).toMatchObject({ limit: 'iterations' });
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
        expect(
          limitFailure(() =>
            renderTemplate(
              `{% for i in (1..40) %}${'x'.repeat(2 ** 24)}{% endfor %}`,
              {},
              { limits }
            )
          )
        ).toMatchObject({ limit: 'length' });
      });

      it('counts text after the last output', () => {
        const limits = { length: 10 };
        expect(
          limitFailure(() =>
            renderTemplate('{{ a }}xxxxx', { a: '12345678' }, { limits })
          )
        ).toMatchObject({ limit: 'length' });
        expect(
          limitFailure(() => renderTemplate('x'.repeat(11), {}, { limits }))
        ).toMatchObject({ limit: 'length' });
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
