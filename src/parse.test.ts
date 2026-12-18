import { thrown } from '../test/helpers.ts';
import { LiquidLimitError, LiquidSyntaxError } from './errors.ts';
import { parseCondition, parseOutput } from './expression.ts';
import { parse, type Node } from './parse.ts';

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

const ifNode = (node: Node | undefined) => {
  if (typeof node !== 'object' || node.type !== 'if') {
    throw new Error('expected an if node');
  }
  return node;
};

describe('parse()', () => {
  it('keeps text and outputs in order', () => {
    const template = 'a{{ x }}b';
    expect(parse(template)).toEqual([
      'a',
      {
        type: 'output',
        output: parseOutput('x', 4, template),
        line: 1,
        column: 2,
      },
      'b',
    ]);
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
            test: parseCondition('a', 6, template),
            negate: false,
            body: ['1'],
            line: 1,
            column: 4,
          },
          {
            test: parseCondition('b', 20, template),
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
      const time = (n: number) => {
        const template = `${'{{ x }}'.repeat(n)}\n`;
        const start = performance.now();
        parse(template);
        return performance.now() - start;
      };
      time(2000);
      const small = Math.min(time(5000), time(5000));
      const large = Math.min(time(40_000), time(40_000));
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

    it('positions an unclosed block at its opening tag', () => {
      expect(failure('x\n{%\n  if a %}{% if b %}{% endif %}y')).toEqual({
        message: 'Tag "if" was never closed with {% endif %}',
        line: 3,
        column: 3,
      });
    });

    it('names the innermost unclosed block', () => {
      expect(failure('{% if a %}{% unless b %}')).toEqual({
        message: 'Tag "unless" was never closed with {% endunless %}',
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
        message: `Tag "${name}" is not supported`,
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
  });

  describe('depth', () => {
    const nested = (depth: number) =>
      '{% if a %}'.repeat(depth) + '{% endif %}'.repeat(depth);

    it('allows 100 nested blocks', () => {
      expect(parse(nested(100))).toHaveLength(1);
    });

    it('rejects the 101st nested block', () => {
      const error = thrown(() => parse(`\n${nested(101)}`));
      expect(error).toBeInstanceOf(LiquidLimitError);
      expect(error).toMatchObject({
        limit: 'depth',
        max: 100,
        line: 2,
        column: 100 * 10 + 4,
      });
    });

    it('counts unless blocks too', () => {
      const template =
        '{% unless a %}'.repeat(101) + '{% endunless %}'.repeat(101);
      expect(thrown(() => parse(template))).toBeInstanceOf(LiquidLimitError);
    });

    it('allows any number of blocks in sequence', () => {
      expect(parse('{% if a %}{% endif %}'.repeat(1000))).toHaveLength(1000);
    });
  });
});
