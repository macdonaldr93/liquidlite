import { thrown } from '../test/helpers.ts';
import { LiquidSyntaxError } from './errors.ts';
import { lineColumn, tokenize, type Token } from './tokenize.ts';

const text = (value: string, start: number): Token => ({
  type: 'text',
  value,
  start,
});
const output = (markup: string, start: number, offset: number): Token => ({
  type: 'output',
  start,
  offset,
  end: offset + markup.length,
});
const tag = (
  name: string,
  markup: string,
  start: number,
  offset: number
): Token => ({
  type: 'tag',
  name,
  start,
  offset,
  end: offset + markup.length,
});

/**
 * Each text token as [value, start], every other token as its type: enough to
 * see what trimming, raw and comment leave behind.
 */
const texts = (template: string) =>
  tokenize(template).map((token) =>
    token.type === 'text' ? [token.value, token.start] : token.type
  );

function syntaxError(template: string): LiquidSyntaxError {
  const error = thrown(() => tokenize(template));
  expect(error).toBeInstanceOf(LiquidSyntaxError);
  return error as LiquidSyntaxError;
}

describe('tokenize()', () => {
  describe('text', () => {
    it('gives nothing for an empty template', () => {
      expect(tokenize('')).toEqual([]);
    });

    it('gives one text token for plain text', () => {
      expect(tokenize('hello')).toEqual([text('hello', 0)]);
    });

    it('keeps braces that open nothing as text', () => {
      expect(tokenize('a }} b %} c } { d {x')).toEqual([
        text('a }} b %} c } { d {x', 0),
      ]);
    });
  });

  describe('output', () => {
    it('splits text around an output', () => {
      expect(tokenize('a{{ x }}b')).toEqual([
        text('a', 0),
        output('x', 1, 4),
        text('b', 8),
      ]);
    });

    it.each(['{{x}}', '{{   x   }}', '{{\n x \n}}', '{{- x -}}'])(
      'gives source x for %j',
      (template) => {
        expect(tokenize(template)).toEqual([
          output('x', 0, template.indexOf('x')),
        ]);
      }
    );

    it('gives an empty source for an empty output', () => {
      expect(tokenize('{{}}{{-}}')).toEqual([
        output('', 0, 2),
        output('', 4, 7),
      ]);
    });

    it('closes at the first }}, even inside a string', () => {
      expect(tokenize('{{ "}}" }}')).toEqual([
        output('"', 0, 3),
        text('" }}', 6),
      ]);
    });

    it('keeps a { inside the output', () => {
      expect(tokenize('{{ "{" }}')).toEqual([output('"{"', 0, 3)]);
    });

    it('reads {{{ x }}} as source "{ x" and text "}"', () => {
      expect(tokenize('{{{ x }}}')).toEqual([
        output('{ x', 0, 2),
        text('}', 8),
      ]);
    });

    it.each([
      ['an unclosed output', '{{ x'],
      ['an output ending in one }', '{{ x }'],
      ['a lone } inside an output', '{{ "a}b" }}'],
      ['a tag inside an output', '{{ x {% if %} }}'],
    ])('throws for %s', (_, template) => {
      const error = syntaxError(template);

      expect(error.line).toBe(1);
      expect(error.column).toBe(1);
    });
  });

  describe('tags', () => {
    it.each([
      '{%if x%}',
      '{% if x %}',
      '{%   if   x   %}',
      '{%\nif x\n%}',
      '{%- if x -%}',
    ])('gives name if and markup x for %j', (template) => {
      expect(tokenize(template)).toEqual([
        tag('if', 'x', template.indexOf('if'), template.indexOf('x')),
      ]);
    });

    it('takes the first word as the name', () => {
      expect(tokenize('{% end if %}{% if(x) %}')).toEqual([
        tag('end', 'if', 3, 7),
        tag('if', '(x)', 15, 17),
      ]);
    });

    it('gives empty markup for a tag without them', () => {
      expect(tokenize('{%else%}')).toEqual([tag('else', '', 2, 6)]);
    });

    it('reads a - right before %} as whitespace control', () => {
      expect(tokenize('{% if true-%} y{% endif %}')).toEqual([
        tag('if', 'true', 3, 6),
        text('y', 14),
        tag('endif', '', 18, 24),
      ]);
    });

    it.each([
      ['an unclosed tag', '{% if'],
      ['{%} with no %} after it', '{%}'],
      ['a tag without a name', '{% %}'],
      ['a tag whose name is not a word', "{% 'if' %}"],
    ])('throws for %s', (_, template) => {
      const error = syntaxError(template);

      expect(error.line).toBe(1);
      expect(error.column).toBe(1);
    });
  });

  describe('whitespace control', () => {
    it('trims the text on each side', () => {
      expect(texts('a \n{{- x -}}\t b')).toEqual([
        ['a', 0],
        'output',
        ['b', 14],
      ]);
      expect(texts('a {%- if x -%} b')).toEqual([['a', 0], 'tag', ['b', 15]]);
    });

    it('starts trimmed text at its first kept character', () => {
      expect(tokenize('{{ x -}}  b')).toEqual([
        output('x', 0, 3),
        text('b', 10),
      ]);
    });

    it('trims NUL, tab, newline, VT, FF, CR and space, but not NBSP', () => {
      expect(
        texts('a\u00a0\u0000\t\n\v\f\r {{- x -}} \t\r\n\v\f\u0000\u00a0b')
      ).toEqual([['a\u00a0', 0], 'output', ['\u00a0b', 25]]);
    });

    it('drops text trimmed to nothing', () => {
      expect(texts('{{ x -}}  {{- y }}')).toEqual(['output', 'output']);
    });

    it('trims only the text right next to the tag', () => {
      expect(texts('a {{ x }} {%- if -%}')).toEqual([
        ['a ', 0],
        'output',
        'tag',
      ]);
    });

    it('does not trim across a comment', () => {
      expect(
        texts('a {% comment %}{% endcomment %}{%- if %} {% # x %}{{- y }}')
      ).toEqual([['a ', 0], 'tag', [' ', 40], 'output']);
    });
  });

  describe('raw', () => {
    it('gives its body as one text token marked raw', () => {
      expect(tokenize('a{% raw %}{{ x }}{% endraw %}')).toEqual([
        text('a', 0),
        { type: 'text', value: '{{ x }}', start: 10, raw: true },
      ]);
      expect(tokenize('a')[0]).not.toHaveProperty('raw');
    });

    it('trims outside the raw tag, never its body', () => {
      expect(texts('a {%- raw -%} b {%- endraw -%} c')).toEqual([
        ['a', 0],
        [' b ', 13],
        ['c', 31],
      ]);
    });

    it('is not trimmed by the tag after it', () => {
      expect(texts('{% raw %}a {% endraw %}{{- x }}')).toEqual([
        ['a ', 9],
        'output',
      ]);
    });

    it('gives nothing for an empty body', () => {
      expect(tokenize('{% raw %}{% endraw %}')).toEqual([]);
    });

    it('keeps tags inside as text', () => {
      expect(texts('{% raw %}{% if %}{% comment %}{% endraw %}')).toEqual([
        ['{% if %}{% comment %}', 9],
      ]);
    });

    it.each([
      [
        'inside an output',
        '{% raw %}{{ x {% endraw %}y',
        [
          ['{{ x ', 9],
          ['y', 26],
        ],
      ],
      [
        'after an unclosed tag',
        '{% raw %}{% a {% endraw %}b',
        [
          ['{% a ', 9],
          ['b', 26],
        ],
      ],
      ['before a nameless tag', '{% raw %}{% endraw {% %}b', [['b', 24]]],
      ['inside {{% ... %}', '{% raw %}{{% endraw %}', [['{', 9]]],
      [
        'with markup',
        '{% raw %}x{% endraw y %}z',
        [
          ['x', 9],
          ['z', 24],
        ],
      ],
      [
        'only as a whole word',
        '{% raw %}x{% endrawx %}{% endraw %}',
        [['x{% endrawx %}', 9]],
      ],
    ])('ends at endraw %s, as Shopify does', (_, template, expected) => {
      expect(texts(template)).toEqual(expected);
    });

    it.each([
      ['an unclosed raw', '{% raw %}{{ x }}'],
      ['endraw followed by a named tag', '{% raw %}{% endraw {% b %}c'],
      ['an unclosed tag inside', '{% raw %}{% x'],
      ['an unclosed output inside', '{% raw %}{{ x'],
    ])('throws for %s', (_, template) => {
      const error = syntaxError(template);

      expect(error.column).toBe(4);
      expect(error.message).toContain(
        'Tag "raw" was never closed with {% endraw %}'
      );
    });

    it('throws for arguments', () => {
      expect(syntaxError('{% raw x %}{% endraw %}').message).toContain(
        'Tag "raw" takes no arguments'
      );
    });
  });

  describe('comment', () => {
    it('skips its body entirely', () => {
      expect(
        texts(
          'a{% comment %}{{ x }}{% if %}{% else %}{% %}{{ y }{% endcomment %}b'
        )
      ).toEqual([
        ['a', 0],
        ['b', 66],
      ]);
    });

    it('skips raw inside, even when it holds endcomment', () => {
      expect(
        texts(
          '{% comment %}{% raw %}{% endcomment %}{% endraw %}{% endcomment %}ok'
        )
      ).toEqual([['ok', 66]]);
    });

    it('ends a raw inside at {{% endraw %}', () => {
      expect(
        texts('{% comment %}{% raw %}{{% endraw %}{% endcomment %}ok')
      ).toEqual([['ok', 51]]);
    });

    it('matches nested comments', () => {
      expect(
        texts('{% comment %}{% comment %}{% endcomment %}x{% endcomment %}y')
      ).toEqual([['y', 59]]);
    });

    it('ends at endcomment with markup', () => {
      expect(texts('{% comment x %}y{% endcomment z %}ok')).toEqual([
        ['ok', 34],
      ]);
    });

    it('trims outside the comment', () => {
      expect(texts('a {%- comment -%} x {%- endcomment -%} b')).toEqual([
        ['a', 0],
        ['b', 39],
      ]);
    });

    it.each([
      ['an unclosed comment', '{% comment %}x'],
      [
        'an unclosed nested comment',
        '{% comment %}{% comment %}{% endcomment %}',
      ],
      ['an unclosed raw inside', '{% comment %}{% raw %}{% endcomment %}'],
      ['an unclosed tag inside', '{% comment %}{% x {% endcomment %}'],
      ['an unclosed output inside', '{% comment %}{{ x'],
      // Shopify's tokenizer reads {{ up to the {% and swallows endcomment.
      [
        'an unbalanced {{ before endcomment',
        '{% comment %}{{ {% endcomment %}',
      ],
    ])('throws for %s', (_, template) => {
      const error = syntaxError(template);

      expect(error.column).toBe(4);
      expect(error.message).toContain(
        'Tag "comment" was never closed with {% endcomment %}'
      );
    });
  });

  describe('inline comment', () => {
    it.each(['{% # note %}', '{%#note%}', '{%- # a\n  # b\n\n -%}'])(
      'gives no token for %j',
      (template) => {
        expect(tokenize(template)).toEqual([]);
      }
    );

    it('keeps the text around it', () => {
      expect(tokenize('a{% # note %}b')).toEqual([text('a', 0), text('b', 13)]);
    });

    it('trims outside the comment', () => {
      expect(texts('a {%- # x -%} b')).toEqual([
        ['a', 0],
        ['b', 14],
      ]);
    });

    it('throws when a later line does not start with #', () => {
      const error = syntaxError('{% # a\n b %}');

      expect(error.column).toBe(4);
      expect(error.message).toContain(
        'Inline comment "{% # a\\n b %}" has a line that does not start with #'
      );
    });
  });

  describe('positions', () => {
    it('reports the line and column of the error', () => {
      const error = syntaxError('one\ntwo\nthree {{ x');

      expect(error.line).toBe(3);
      expect(error.column).toBe(7);
      expect(error.message).toContain('at line 3, column 7');
    });

    it('counts \\r\\n as one line break', () => {
      const error = syntaxError('one\r\ntwo\r\n  {% if');

      expect(error.line).toBe(3);
      expect(error.column).toBe(3);
    });

    it('reports the outermost unclosed block', () => {
      const error = syntaxError('a\n{% comment %}\n{% raw %}\n');

      expect(error.line).toBe(2);
      expect(error.message).toContain('Tag "comment"');
    });

    it('reports the line of the tag name, as Shopify does', () => {
      const error = syntaxError('a\n{%\nraw x %}{% endraw %}');

      expect(error.line).toBe(3);
      expect(error.column).toBe(1);
    });

    it('quotes the start of the unclosed source in the message', () => {
      expect(syntaxError(`{{ ${'x'.repeat(100)}`).message).toContain(
        `"{{ ${'x'.repeat(60)}…"`
      );
    });

    it('lineColumn() is 1-based', () => {
      expect(lineColumn('ab\ncd', 0)).toEqual({ line: 1, column: 1 });
      expect(lineColumn('ab\ncd', 2)).toEqual({ line: 1, column: 3 });
      expect(lineColumn('ab\ncd', 3)).toEqual({ line: 2, column: 1 });
    });
  });

  // Loose bounds: they catch quadratic scans, not small slowdowns. Each input
  // is timed at n and 10n; linear work takes about 10 times as long.
  describe('scaling', () => {
    function time(fn: () => void): number {
      let best = Infinity;
      for (let run = 0; run < 5; run++) {
        const start = performance.now();
        fn();
        best = Math.min(best, performance.now() - start);
      }
      return best;
    }

    const run = (template: string) => () => {
      try {
        tokenize(template);
      } catch {
        // Unclosed inputs throw; only the time matters here.
      }
    };

    it.each([
      ['{{', (n: number) => '{{'.repeat(n)],
      ['{% ', (n: number) => '{% '.repeat(n)],
      ['plain text', (n: number) => 'abcdefghij'.repeat(n)],
      ['lone braces', (n: number) => '{a}'.repeat(n)],
      ['outputs', (n: number) => '{{x}}'.repeat(n)],
      ['tags', (n: number) => '{%x%}'.repeat(n)],
      ['{{ before {%', (n: number) => '{{ {%x%}'.repeat(n)],
      [
        'raw holding nameless tags',
        (n: number) => `{% raw %}${'{{ {% %}'.repeat(n)}`,
      ],
      [
        'comment holding tags',
        (n: number) => `{% comment %}${'{% a %}'.repeat(n)}`,
      ],
    ])('stays linear for %s', (_, build) => {
      const small = build(10_000);
      const large = build(100_000);
      run(small)();
      run(large)();

      expect(time(run(large))).toBeLessThan(20 * time(run(small)) + 5);
    });
  });
});
