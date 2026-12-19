import {
  compileFailure,
  limitFailure,
  renderFailure,
  renderTemplate,
} from '../test/helpers.ts';
import { compile, render, safe } from './index.ts';
import { parse } from './parse.ts';

const off = { escape: false };

describe('assign and capture', () => {
  describe('safe values with escaping on', () => {
    const x = '<b>';

    it('escapes what a capture prints exactly once', () => {
      const template = '{% capture c %}{{ x }}{% endcapture %}{{ c }}';
      expect(renderTemplate(template, { x })).toBe('&lt;b&gt;');
      expect(renderTemplate(template, { x }, off)).toBe('<b>');
    });

    it('prints the template text a capture holds as it is', () => {
      expect(renderTemplate('{% capture c %}<i>{% endcapture %}{{ c }}')).toBe(
        '<i>'
      );
    });

    it.each(['escape', 'h', 'escape_once'])(
      'escapes an assign whose chain has %s exactly once',
      (name) => {
        const template = `{% assign t = x | ${name} %}{{ t }}`;
        expect(renderTemplate(template, { x })).toBe('&lt;b&gt;');
        expect(renderTemplate(template, { x }, off)).toBe('&lt;b&gt;');
      }
    );

    it('prints an assign whose chain has raw as it is', () => {
      const template = '{% assign t = x | raw %}{{ t }}';
      expect(renderTemplate(template, { x })).toBe('<b>');
      expect(renderTemplate(template, { n: 1 })).toBe('');
      expect(renderTemplate('{% assign t = n | raw %}{{ t }}', { n: 1 })).toBe(
        '1'
      );
    });

    it('escapes any other assign when it prints', () => {
      const template = "{% assign t = x | append: '&' %}{{ t }}";
      expect(renderTemplate(template, { x })).toBe('&lt;b&gt;&amp;');
      expect(renderTemplate(template, { x }, off)).toBe('<b>&');
    });

    it('keeps nil from an escaping chain', () => {
      expect(renderTemplate('{% assign t = y | escape %}[{{ t }}]')).toBe('[]');
    });

    it('copies a safe value through a plain assign', () => {
      const template = '{% assign t = s %}{% assign u = c %}{{ t }}{{ u }}';
      expect(renderTemplate(template, { s: safe('<i>') })).toBe('<i>');
      expect(
        renderTemplate(
          `{% capture c %}{{ x }}{% endcapture %}${template}`,
          { x, s: '' },
          {}
        )
      ).toBe('&lt;b&gt;');
    });

    it('leaves a safe value unchanged through escape and escape_once', () => {
      const template =
        '{% capture c %}{{ x }}{% endcapture %}{{ c | escape }}|{{ c | escape_once }}';
      expect(renderTemplate(template, { x })).toBe('&lt;b&gt;|&lt;b&gt;');
    });

    it('gives other filters the text, and keeps their result safe', () => {
      const template =
        "{% capture c %}{{ x }}{% endcapture %}{{ c | append: '!' }}";
      expect(renderTemplate(template, { x })).toBe('&lt;b&gt;!');
      expect(renderTemplate(template, { x }, off)).toBe('<b>!');
    });

    it('escapes the text of a safe filter argument with the result', () => {
      const template = "{% capture c %}<{% endcapture %}{{ 'x' | append: c }}";
      expect(renderTemplate(template)).toBe('x&lt;');
      expect(renderTemplate(template, {}, off)).toBe('x<');
    });

    it('gives custom filters text for input and arguments', () => {
      const filters = {
        kinds: (input: unknown, arg: unknown) =>
          `${typeof input},${typeof arg}`,
      };
      const template = '{% capture c %}a{% endcapture %}{{ c | kinds: c }}';
      expect(renderTemplate(template, {}, { filters })).toBe('string,string');
    });

    it.each([true, false])(
      'compares a capture as its text (escape: %s)',
      (escape) => {
        const template =
          "{% capture c %}a{% endcapture %}{% if c == 'a' %}eq{% endif %}{% if c != 'a' %}ne{% endif %}{% if c contains 'a' %}c{% endif %}{% if 'xa' contains c %}c2{% endif %}{% if c < 'b' %}lt{% endif %}{% case c %}{% when 'a' %}w{% endcase %}{% if c == x %}v{% endif %}";
        expect(renderTemplate(template, { x: 'a' }, { escape })).toBe(
          'eqcc2ltwv'
        );
      }
    );

    it.each([true, false])(
      'matches empty and blank against a capture (escape: %s)',
      (escape) => {
        const template =
          '{% capture e %}{% endcapture %}{% capture s %} {% endcapture %}{% if e == empty %}e{% endif %}{% if s == blank %}b{% endif %}{% if s == empty %}x{% endif %}{% if s contains empty %}c{% endif %}{% case s %}{% when blank %}w{% endcase %}';
        expect(renderTemplate(template, {}, { escape })).toBe('ebcw');
      }
    );

    it.each([true, false])(
      'looks up, loops over and counts with a capture (escape: %s)',
      (escape) => {
        const template =
          '{% capture n %}2{% endcapture %}{% capture k %}b{% endcapture %}{{ n.size }}{{ k.first }}|{% for i in (1..n) %}{{ i }}{% endfor %}|{% for i in (1..5) limit: n %}{{ i }}{% endfor %}|{% for c in k %}{{ c }}{% endfor %}|{{ a[k] }}{{ [k] }}';
        expect(
          renderTemplate(template, { a: { b: 'A' }, b: 'B' }, { escape })
        ).toBe('1b|12|12|b|AB');
      }
    );
  });

  describe('filters on safe values', () => {
    const x = 'A & B';
    const y = '<i>';
    const filters = {
      strip: (input: unknown) => String(input).trim(),
      replace: (input: unknown, from: unknown, to: unknown) =>
        String(input).replaceAll(String(from), String(to)),
      split: (input: unknown, by: unknown) => String(input).split(String(by)),
      size: (input: unknown) => String(input).length,
      count: (input: unknown) => (input as unknown[]).length,
      wrap: (input: unknown, options: unknown) => {
        const { open, close } = options as Record<string, unknown>;
        return `${String(open)}${String(input)}${String(close)}`;
      },
    };
    const capture = '{% capture t %} {{ x }} {% endcapture %}';
    const run = (template: string, escape = true) =>
      renderTemplate(capture + template, { x, y }, { escape, filters });

    it('keeps a string result safe', () => {
      expect(run('{{ t | strip }}')).toBe('A &amp; B');
      expect(run('{{ t | strip }}', false)).toBe('A & B');
    });

    it('escapes string arguments, from data or literals', () => {
      expect(run('{{ t | strip | append: y }}')).toBe('A &amp; B&lt;i&gt;');
      expect(run("{{ t | strip | append: '&' }}")).toBe('A &amp; B&amp;');
      expect(run('{{ t | strip | append: y }}', false)).toBe('A & B<i>');
    });

    it('works on the escaped text', () => {
      expect(run('{{ t | replace: "&", "and" | strip }}')).toBe('A and B');
      expect(run('{{ t | replace: "&", "and" | strip }}', false)).toBe(
        'A and B'
      );
    });

    it('escapes keyword arguments', () => {
      expect(run("{{ t | strip | wrap: open: '<', close: y }}")).toBe(
        '&lt;A &amp; B&lt;i&gt;'
      );
      expect(run("{{ t | strip | wrap: open: '<', close: y }}", false)).toBe(
        '<A & B<i>'
      );
    });

    it('marks the string items of an array result safe', () => {
      expect(run("{{ t | strip | split: ' ' }}")).toBe('A&amp;B');
      expect(run("{{ t | strip | split: ' ' }}", false)).toBe('A&B');
    });

    it('stays safe through a chain of filters', () => {
      expect(run("{{ t | strip | append: '&' | append: y }}")).toBe(
        'A &amp; B&amp;&lt;i&gt;'
      );
    });

    it('keeps an assign from an escaping chain safe through filters', () => {
      const template = "{% assign t = x | escape %}{{ t | append: '<' }}";
      expect(renderTemplate(template, { x })).toBe('A &amp; B&lt;');
      expect(renderTemplate(template, { x }, off)).toBe('A &amp; B<');
    });

    it('counts the escaped text of a safe value', () => {
      expect(run('{{ t | strip | size }}')).toBe('9');
      expect(run('{{ t | strip | size }}', false)).toBe('5');
    });

    it('leaves a non-string result as it is', () => {
      expect(run("{{ t | split: '&' | count }}")).toBe('2');
    });
  });

  describe('arguments that hold data', () => {
    const filters = {
      pick: (_input: unknown, value: unknown) => value,
      nest: () => [['<b>'], '<i>'],
    };
    const run = (template: string, variables: object) =>
      renderTemplate(`{% capture c %}x{% endcapture %}${template}`, variables, {
        filters,
      });

    it('leaves the result unsafe when an argument is an array or hash', () => {
      expect(run('{{ c | pick: a }}', { a: ['<script>'] })).toBe(
        '&lt;script&gt;'
      );
      expect(run('{{ c | pick: h }}', { h: { k: '<b>' } })).toBe(
        '{&quot;k&quot;=&gt;&quot;&lt;b&gt;&quot;}'
      );
    });

    it('marks only the top-level strings of an array result safe', () => {
      expect(run('{{ c | nest }}', {})).toBe('&lt;b&gt;<i>');
    });
  });

  describe('behaviour kept on purpose', () => {
    it('leaves arguments after escape raw: the author is in charge', () => {
      const variables = { x: '&', y: '<i>' };
      expect(renderTemplate('{{ x | escape | append: y }}', variables)).toBe(
        '&amp;<i>'
      );
      expect(
        renderTemplate(
          '{% assign t = x | escape | append: y %}{{ t }}',
          variables
        )
      ).toBe('&amp;<i>');
    });

    it('compares a capture by its HTML, so it may not equal its source', () => {
      const template =
        '{% capture c %}{{ x }}{% endcapture %}{% if c == x %}same{% else %}differs{% endif %}';
      expect(renderTemplate(template, { x: 'A & B' })).toBe('differs');
      expect(renderTemplate(template, { x: 'A & B' }, off)).toBe('same');
    });
  });

  describe('scope', () => {
    it('ignores prototype names', () => {
      const template =
        '{% assign __proto__ = 1 %}{% assign constructor = 2 %}{{ __proto__ }}{{ constructor }}{{ toString }}{{ hasOwnProperty }}';
      expect(renderTemplate(template)).toBe('12');
      expect(Object.prototype).not.toHaveProperty('constructor', 2);
      expect(renderTemplate('{{ constructor }}{{ __proto__ }}')).toBe('');
    });

    it('starts empty on every render, leaving variables alone', () => {
      const template = compile('[{{ a }}]{% assign a = 1 %}{{ a }}');
      const variables = { a: 0 };
      expect(template(variables)).toBe('[0]1');
      expect(template(variables)).toBe('[0]1');
      expect(variables).toEqual({ a: 0 });
    });

    it('keeps a nested render to its own scope', () => {
      const filters = {
        inner: () => render('{{ a }}{% assign a = 2 %}', {}),
      };
      expect(
        renderTemplate(
          '{% assign a = 1 %}{{ a | inner }}{{ a }}',
          {},
          { filters }
        )
      ).toBe('1');
    });

    it('lets a loop variable win inside the loop only', () => {
      const template =
        '{% assign i = 0 %}{% for i in (1..2) %}{% assign i = 9 %}{{ i }}{% endfor %}{{ i }}';
      expect(renderTemplate(template)).toBe('129');
    });
  });

  describe('limits', () => {
    it.each([24, 26, 28, 29])(
      'stops a string doubled %i times at the length limit',
      (passes) => {
        const template = `{% assign c = "<" %}{% for i in (1..${passes}) %}{% assign c = c | append: c %}{% endfor %}{{ c.first }}`;
        const error = limitFailure(() =>
          renderTemplate(template, {}, { limits: { length: 1000 } })
        );
        expect(error).toMatchObject({ limit: 'length' });
        expect(error.cause).toBeUndefined();
      }
    );

    it('checks the length of a filter result', () => {
      const filters = { grow: () => 'x'.repeat(11) };
      const error = limitFailure(() =>
        renderTemplate(
          '{% assign a = 1 | grow %}',
          {},
          {
            filters,
            limits: { length: 10 },
          }
        )
      );
      expect(error).toMatchObject({ limit: 'length' });
    });

    it('checks the length of what assign stores', () => {
      const error = limitFailure(() =>
        renderTemplate(
          '{% assign a = s %}',
          { s: 'x'.repeat(11) },
          {
            limits: { length: 10 },
          }
        )
      );
      expect(error).toMatchObject({ limit: 'length' });
    });

    it('counts what a capture holds against the length limit', () => {
      const limits = { length: 5 };
      expect(
        renderTemplate('{% capture c %}12345{% endcapture %}', {}, { limits })
      ).toBe('');
      const error = limitFailure(() =>
        renderTemplate('{% capture c %}123456{% endcapture %}', {}, { limits })
      );
      expect(error).toMatchObject({ limit: 'length' });
    });

    it('stops a capture that doubles itself', () => {
      const template =
        '{% capture a %}x{% endcapture %}{% for i in (1..100) %}{% capture a %}{{ a }}{{ a }}{% endcapture %}{% endfor %}';
      expect(
        limitFailure(() => renderTemplate(template, {}, off))
      ).toMatchObject({ limit: 'length' });
    });

    it('counts loop passes inside a capture', () => {
      const error = limitFailure(() =>
        renderTemplate(
          '{% capture c %}{% for i in (1..6) %}{% endfor %}{% endcapture %}',
          {},
          { limits: { iterations: 5 } }
        )
      );
      expect(error).toMatchObject({ limit: 'iterations' });
    });

    it('counts captures and cases as nested blocks', () => {
      const capture = (depth: number) =>
        '{% capture a %}'.repeat(depth) + '{% endcapture %}'.repeat(depth);
      expect(parse(capture(100))).toHaveLength(1);
      expect(limitFailure(() => parse(capture(101)))).toMatchObject({
        limit: 'depth',
      });
      const cases = '{% case 1 %}{% when 1 %}'.repeat(101);
      expect(
        limitFailure(() => parse(cases + '{% endcase %}'.repeat(101)))
      ).toMatchObject({ limit: 'depth' });
    });

    it('bounds assigned values by depth', () => {
      let deep: unknown[] = [];
      for (let i = 0; i < 150; i++) deep = [deep];
      const error = limitFailure(() =>
        renderTemplate('{% assign a = x %}{{ a }}', { x: deep })
      );
      expect(error).toMatchObject({ limit: 'depth' });
    });
  });

  describe('errors', () => {
    it.each([
      ['{% assign %}', 'Expected a variable name but found the end in ""'],
      ['{% assign a %}', 'Expected "=" but found the end in "a"'],
      ['{% assign a? = 1 %}', 'Expected a variable name but found "a?"'],
      ['{% capture %}{% endcapture %}', 'Expected a variable name'],
      ['{% capture a b %}{% endcapture %}', 'Unexpected "b"'],
      ['{% case %}{% endcase %}', 'Expected an expression'],
      ['{% case 1 %}{% when %}{% endcase %}', 'Expected an expression'],
      ['{% case 1 %}{% else x %}{% endcase %}', 'Unexpected "x" in "x"'],
      [
        '{% case 1 %}{% elsif true %}{% endcase %}',
        'expected {% when %}, {% else %} or {% endcase %}',
      ],
    ])('rejects %s', (template, message) => {
      expect(compileFailure(template).message).toContain(message);
    });

    it('positions markup after a case else at its token', () => {
      expect(
        compileFailure('{% case 1 %}\n{% else  1 %}{% endcase %}')
      ).toMatchObject({ line: 2, column: 10 });
    });
  });
});

describe('case', () => {
  it('compares each listed value with ==, rendering each match', () => {
    expect(
      renderTemplate(
        '{% case x %}{% when 1, "a" or y %}m{% when z %}z{% else %}e{% endcase %}',
        { x: [1], y: [1], z: [1] }
      )
    ).toBe('mz');
  });

  it('evaluates the subject once per listed value', () => {
    let calls = 0;
    const variables = {
      x: () => {
        calls++;
        return 2;
      },
    };
    expect(
      renderTemplate(
        '{% case x %}{% when 1, 2 %}a{% when 3 %}b{% endcase %}',
        variables
      )
    ).toBe('a');
    expect(calls).toBe(3);
  });

  it('positions errors at the when or assign being evaluated', () => {
    const x = {
      get y(): never {
        throw new Error('boom');
      },
    };
    expect(
      renderFailure('{% case 1 %}\n  {% when x.y %}{% endcase %}', { x })
    ).toMatchObject({ line: 2, column: 6 });
    expect(renderFailure('a\n {% assign a = x.y %}', { x })).toMatchObject({
      line: 2,
      column: 5,
    });
  });
});
