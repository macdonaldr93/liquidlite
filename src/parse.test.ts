import { bestTime, limitFailure, thrown } from '../test/helpers.ts';
import { LiquidSyntaxError } from './errors.ts';
import { escape, escapeOnce, raw } from './filters/html.ts';
import { parseCondition, parseFor, parseOutput } from './expression.ts';
import { all as filters } from './filters/entry.ts';
import { HTML } from './filters/html.ts';
import { table } from './filters/index.ts';
import { toSettings } from './options.ts';
import { parse as parseWith, arityMessage, type Node } from './parse.ts';

const BUILTINS = table(HTML, filters);

/** Parses with every filter built in, as the default entry does. */
function parse(source: string, options = {}) {
  return parseWith(source, options, BUILTINS);
}

function syntaxError(template: string): LiquidSyntaxError {
  const error = thrown(() => parse(template));
  expect(error).toBeInstanceOf(LiquidSyntaxError);
  return error as LiquidSyntaxError;
}

/** The message without its position, and the position. */
function failure(template: string) {
  const { message, line, column } = syntaxError(template);
  return {
    message: message.replace(/ at line \d+, column \d+$/, ''),
    line,
    column,
  };
}

function outputNode(node: Node | undefined) {
  if (typeof node !== 'object' || node.type !== 'output') {
    throw new Error('expected an output node');
  }
  return node;
}

/** The escape decision for the template's only output, and its filters. */
function decision(template: string, escaping = true) {
  const node = outputNode(parse(template, { escape: escaping })[0]);
  return { escape: node.escape, filters: node.filters.map(({ fn }) => fn) };
}

function ifNode(node: Node | undefined) {
  if (typeof node !== 'object' || node.type !== 'if') {
    throw new Error('expected an if node');
  }
  return node;
}

describe('parse()', () => {
  it('keeps text and outputs in order', () => {
    const template = 'a{{ x }}b';
    expect(parse(template)).toEqual([
      'a',
      {
        type: 'output',
        expr: parseOutput(template, 4, 5).expr,
        filters: [],
        escape: true,
        line: 1,
        column: 2,
      },
      'b',
    ]);
  });

  it('binds each filter to its function and arguments', () => {
    const template = '{{ x | append: "a" | escape }}';
    const { filters: calls } = outputNode(parse(template)[0]);
    const [append, escaping] = parseOutput(template, 3, 28).filters;
    expect(calls).toEqual([
      {
        name: 'append',
        fn: filters.append,
        args: append.args,
        custom: false,
        escapes: false,
        decodes: false,
        keepsSafe: true,
        start: 7,
        template,
      },
      {
        name: 'escape',
        fn: escape,
        args: [],
        custom: false,
        escapes: true,
        decodes: false,
        keepsSafe: false,
        start: 21,
        template,
      },
    ]);
    expect(escaping.name).toBe('escape');
  });

  it('keeps keyword arguments in source order', () => {
    const { filters: calls } = outputNode(
      parse('{{ x | append: b: 1, a: 2 }}')[0]
    );
    expect(calls[0].keywords?.map(([name]) => name)).toEqual(['b', 'a']);
  });

  it('binds a custom filter before a built-in one', () => {
    function append() {
      return 'mine';
    }
    const { filters: calls } = outputNode(
      parse('{{ x | append: 1 }}', toSettings({ filters: { append } }))[0]
    );
    expect(calls[0]).toMatchObject({ fn: append, custom: true });
    expect(calls[0].keepsSafe).toBe(false);
  });

  it('never finds a custom filter on the table prototype', () => {
    expect(() =>
      parse('{{ x | constructor }}', toSettings({ filters: {} }))
    ).toThrow(LiquidSyntaxError);
  });

  describe('arityMessage()', () => {
    it('accepts a count within the range', () => {
      expect(arityMessage('f', 0, 0, 0)).toBeUndefined();
      expect(arityMessage('f', 1, 0, 2)).toBeUndefined();
      expect(arityMessage('f', 2, 0, 2)).toBeUndefined();
    });

    it('describes a count outside it', () => {
      expect(arityMessage('f', 1, 0, 0)).toBe(
        'Filter "f" takes 0 arguments, not 1'
      );
      expect(arityMessage('f', 3, 1, 2)).toBe(
        'Filter "f" takes 1..2 arguments, not 3'
      );
      expect(arityMessage('f', 0, 1, 2)).toBe(
        'Filter "f" takes 1..2 arguments, not 0'
      );
      expect(arityMessage('f', 2, 1, 1)).toBe(
        'Filter "f" takes 1 argument, not 2'
      );
    });
  });

  describe('escaping', () => {
    it('escapes an output by default', () => {
      expect(decision('{{ x }}')).toEqual({ escape: true, filters: [] });
      expect(decision('{{ x | append: y }}')).toEqual({
        escape: true,
        filters: [filters.append],
      });
    });

    it.each([
      ['{{ x | escape }}', [escape]],
      ['{{ x | h }}', [escape]],
      ['{{ x | escape_once }}', [escapeOnce]],
      ['{{ x | raw }}', [raw]],
      ['{{ x | escape | append: y }}', [escape, filters.append]],
      ['{{ x | append: y | raw }}', [filters.append, raw]],
      ['{{ x | escape | newline_to_br }}', [escape, filters.newline_to_br]],
      ['{{ x | newline_to_br | escape }}', [filters.newline_to_br, escape]],
    ])('leaves %s to its author', (template, fns) => {
      expect(decision(template)).toEqual({ escape: false, filters: fns });
    });

    it('escapes the result of newline_to_br like any other filter', () => {
      expect(decision('{{ x | newline_to_br | append: y }}')).toEqual({
        escape: true,
        filters: [filters.newline_to_br, filters.append],
      });
    });

    it('leaves every output alone when escaping is off', () => {
      expect(decision('{{ x }}', false)).toEqual({
        escape: false,
        filters: [],
      });
      expect(decision('{{ x | newline_to_br }}', false)).toEqual({
        escape: false,
        filters: [filters.newline_to_br],
      });
    });

    it('marks the escaping filters', () => {
      const { filters: calls } = outputNode(
        parse('{{ x | append: y | newline_to_br | escape_once | raw }}')[0]
      );
      expect(calls.map(({ escapes }) => escapes)).toEqual([
        false,
        false,
        true,
        true,
      ]);
    });
  });

  it('parses an empty template to no nodes', () => {
    expect(parse('')).toEqual([]);
  });

  it('builds one branch per if, elsif and else', () => {
    const template = '{% if a %}1{% elsif b %}2{% else %}3{% endif %}';
    expect(parse(template)).toEqual([
      {
        type: 'if',
        branches: [
          {
            test: parseCondition(template, 6, 7),
            negate: false,
            body: ['1'],
            line: 1,
            column: 4,
          },
          {
            test: parseCondition(template, 20, 21),
            negate: false,
            body: ['2'],
            line: 1,
            column: 15,
          },
          { negate: false, body: ['3'], line: 1, column: 29 },
        ],
      },
    ]);
  });

  it('negates only the first branch of an unless', () => {
    const node = ifNode(
      parse('{% unless a %}1{% elsif b %}2{% else %}3{% endunless %}')[0]
    );
    expect(node.branches.map((branch) => branch.negate)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('nests blocks inside the branch they appear in', () => {
    const node = ifNode(
      parse('{% if a %}{% if b %}x{% endif %}{% else %}y{% endif %}')[0]
    );
    expect(ifNode(node.branches[0].body[0]).branches[0].body).toEqual(['x']);
    expect(node.branches[1].body).toEqual(['y']);
  });

  describe('positions', () => {
    it('points outputs at their {{', () => {
      expect(parse('ab\n  {{ x }}')[1]).toMatchObject({ line: 2, column: 3 });
    });

    it('points branches at the tag name, even across lines', () => {
      const node = ifNode(
        parse('x\n{%-\n  if a %}{% else %}{%\n\n elsif b %}{% endif %}')[1]
      );
      expect(node.branches.map(({ line, column }) => [line, column])).toEqual([
        [3, 3],
        [3, 13],
        [5, 2],
      ]);
    });

    it('positions condition errors inside the template', () => {
      expect(syntaxError('\n{% if a == %}{% endif %}')).toMatchObject({
        line: 2,
        column: 11,
      });
    });

    it('positions output errors inside the template', () => {
      expect(syntaxError('a\n{{- x x }}')).toMatchObject({
        line: 2,
        column: 7,
      });
    });

    it('tracks lines in linear time', () => {
      function time(n: number) {
        const template = `${'{{ x }}'.repeat(n)}\n`;
        return bestTime(() => parse(template), 2);
      }
      time(2000);
      const small = time(5000);
      const large = time(40_000);
      expect(large / small).toBeLessThan(8 * 3);
    });
  });

  describe('errors', () => {
    it('rejects an endif with no if', () => {
      expect(failure('a\n  {% endif %}')).toEqual({
        message: 'Unexpected tag "endif", no block is open',
        line: 2,
        column: 6,
      });
    });

    it('rejects else and elsif outside an if', () => {
      expect(failure('{% else %}')).toEqual({
        message: 'Unexpected tag "else", no block is open',
        line: 1,
        column: 4,
      });
      expect(failure('{%- elsif a %}').message).toBe(
        'Unexpected tag "elsif", no block is open'
      );
    });

    it('rejects when outside a case', () => {
      expect(failure('{% when 1 %}').message).toBe(
        'Unexpected tag "when", no block is open'
      );
      expect(failure('{% if a %}{% when 1 %}{% endif %}').message).toBe(
        'Unexpected tag "when", expected {% endif %}'
      );
    });

    it('positions an unclosed block at its opening tag', () => {
      expect(failure('x\n{%\n  if a %}{% if b %}{% endif %}y')).toEqual({
        message: 'Unclosed tag "if"',
        line: 3,
        column: 3,
      });
    });

    it('names the innermost unclosed block', () => {
      expect(failure('{% if a %}{% unless b %}')).toEqual({
        message: 'Unclosed tag "unless"',
        line: 1,
        column: 14,
      });
    });

    it('rejects a mismatched end tag', () => {
      expect(failure('{% if a %}\n{% endunless %}')).toEqual({
        message: 'Unexpected tag "endunless", expected {% endif %}',
        line: 2,
        column: 4,
      });
      expect(failure('{% unless a %}{% endif %}').message).toBe(
        'Unexpected tag "endif", expected {% endunless %}'
      );
      expect(failure('{% if a %}{% endfoo %}{% endif %}').message).toBe(
        'Unexpected tag "endfoo", expected {% endif %}'
      );
    });

    it('quotes a long tag name in a bounded message', () => {
      const name = `end${'x'.repeat(1000)}`;
      expect(failure(`{% ${name} %}`).message.length).toBeLessThan(120);
      expect(failure(`{% if a %}{% ${name} %}`).message.length).toBeLessThan(
        120
      );
      expect(failure(`{% ${name.slice(3)} %}`).message.length).toBeLessThan(
        120
      );
    });

    it('rejects an unknown tag', () => {
      expect(failure('{% if a %}{% foo bar %}{% endif %}')).toEqual({
        message: 'Unknown tag "foo"',
        line: 1,
        column: 14,
      });
    });

    it('reports errors in branches after an else', () => {
      expect(
        failure('{% if a %}{% else %}{% elsif b == %}{% endif %}').line
      ).toBe(1);
      expect(failure('{% if a %}{% else %}{% foo %}{% endif %}').message).toBe(
        'Unknown tag "foo"'
      );
    });

    it('rejects an empty condition', () => {
      expect(() => parse('{% if %}{% endif %}')).toThrow(LiquidSyntaxError);
      expect(() => parse('{% if a %}{% elsif %}{% endif %}')).toThrow(
        LiquidSyntaxError
      );
    });

    it.each([
      'render',
      'include',
      'layout',
      'section',
      'liquid',
      'echo',
      'cycle',
      'tablerow',
      'increment',
      'decrement',
      'ifchanged',
      'doc',
    ])('rejects the %s tag as not supported', (name) => {
      expect(failure(`{% if a %}\n {% ${name} x %}`)).toEqual({
        message: `Unsupported tag "${name}"`,
        line: 2,
        column: 5,
      });
    });

    it('rejects an unknown filter', () => {
      expect(failure('{{ x | nope }}')).toEqual({
        message: 'Unknown filter "nope"',
        line: 1,
        column: 8,
      });
    });

    it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
      'rejects %s, which only a prototype has, as an unknown filter',
      (name) => {
        expect(failure(`{{ x | append: 1 | ${name} }}`)).toEqual({
          message: `Unknown filter "${name}"`,
          line: 1,
          column: 20,
        });
      }
    );
  });

  describe('for loops', () => {
    it('builds a for node with its body and else', () => {
      const template =
        '{% for x in a limit: 2 %}{{ x }}{% else %}none{% endfor %}';
      const [node] = parse(template, { escape: false });
      expect(node).toEqual({
        type: 'for',
        ...parseFor(template, 7, 22),
        slot: 0,
        body: [
          {
            ...outputNode(parse('{{ x }}', { escape: false })[0]),
            expr: {
              kind: 'local',
              root: 'x',
              slot: 1,
              names: ['forloop', 'x'],
              keys: [],
            },
            column: 26,
          },
        ],
        else: ['none'],
        line: 1,
        column: 4,
      });
    });

    it('marks paths to the variables of enclosing loop bodies as locals', () => {
      function kinds(template: string) {
        return JSON.stringify(parse(template, { escape: false }))
          .match(/"kind":"(?:path|local)","root":"\w+"/g)
          ?.map((match) =>
            match.replace(/"kind":"(\w+)","root":"(\w+)"/, '$2:$1')
          );
      }
      expect(
        kinds(
          '{{ x }}{% for x in x %}{{ x }}{{ forloop.index }}{{ y }}{% for y in x %}{{ y }}{% else %}{{ y }}{{ x }}{% endfor %}{% endfor %}{{ x }}'
        )
      ).toEqual([
        'x:path',
        'x:path',
        'x:local',
        'forloop:local',
        'y:path',
        'x:local',
        'y:local',
        'y:path',
        'x:local',
        'x:path',
      ]);
    });

    it('leaves else undefined without one', () => {
      expect(parse('{% for x in a %}{% endfor %}')[0]).toHaveProperty(
        'else',
        undefined
      );
    });

    it('takes no tag named after an object method', () => {
      expect(failure('{% constructor %}').message).toBe(
        'Unknown tag "constructor"'
      );
      expect(
        failure('{% for x in a %}{% toString %}{% endfor %}').message
      ).toBe('Unknown tag "toString"');
    });

    it('parses break and continue, ignoring their markup', () => {
      expect(parse('{% break %}{% continue junk %}')).toEqual([
        { type: 'break' },
        { type: 'continue' },
      ]);
    });

    it('drops whitespace from a loop that prints only whitespace', () => {
      const [node] = parse(
        '{% for x in a %} {% if b %} {% endif %} {% else %} {% endfor %}'
      );
      expect(node).toMatchObject({ body: [{ type: 'if' }], else: [] });
    });

    it('keeps whitespace around break and continue', () => {
      const [node] = parse('{% for x in a %} {% break %} {% endfor %}');
      expect(node).toMatchObject({ body: [' ', { type: 'break' }, ' '] });
    });

    it('ends at a second else, emptying the else', () => {
      expect(parse('{% for x in a %}a{% else %}b{% else %}c')).toMatchObject([
        { type: 'for', body: ['a'], else: [] },
        'c',
      ]);
      expect(
        failure('{% for x in a %}{% else %}{% else %}{% endfor %}')
      ).toEqual({
        message: 'Unexpected tag "endfor", no block is open',
        line: 1,
        column: 40,
      });
    });

    it('rejects elsif and a mismatched end tag', () => {
      expect(failure('{% for x in a %}{% elsif b %}{% endfor %}').message).toBe(
        'Unexpected tag "elsif", expected {% endfor %}'
      );
      expect(failure('{% if a %}{% for x in a %}{% endif %}').message).toBe(
        'Unexpected tag "endif", expected {% endfor %}'
      );
      expect(
        failure('{% for x in a %}{% else %}{% elsif b %}{% endfor %}').message
      ).toBe('Unexpected tag "elsif", expected {% endfor %}');
    });

    it('positions an unclosed loop at its tag', () => {
      expect(failure('\n {% for x in a %}{% if b %}{% endif %}')).toEqual({
        message: 'Unclosed tag "for"',
        line: 2,
        column: 5,
      });
    });

    it('positions markup errors in the template', () => {
      expect(failure('\n{% for x in a junk %}{% endfor %}')).toMatchObject({
        line: 2,
        column: 15,
      });
    });
  });

  describe('depth', () => {
    function nested(depth: number) {
      return '{% if a %}'.repeat(depth) + '{% endif %}'.repeat(depth);
    }

    it('allows 100 nested blocks', () => {
      expect(parse(nested(100))).toHaveLength(1);
    });

    it('rejects the 101st nested block', () => {
      const error = limitFailure(() => parse(`\n${nested(101)}`));
      expect(error).toMatchObject({
        limit: 'depth',
        max: 100,
        line: 2,
        column: 100 * 10 + 4,
      });
    });

    it('counts for loops too', () => {
      const template =
        '{% for x in a %}'.repeat(51) +
        '{% if a %}'.repeat(50) +
        '{% endif %}'.repeat(50) +
        '{% endfor %}'.repeat(51);
      limitFailure(() => parse(template));
      expect(
        parse(template.slice('{% for x in a %}'.length, -'{% endfor %}'.length))
      ).toHaveLength(1);
    });

    it('counts unless blocks too', () => {
      const template =
        '{% unless a %}'.repeat(101) + '{% endunless %}'.repeat(101);
      limitFailure(() => parse(template));
    });

    it('allows any number of blocks in sequence', () => {
      expect(parse('{% if a %}{% endif %}'.repeat(1000))).toHaveLength(1000);
    });
  });
});
