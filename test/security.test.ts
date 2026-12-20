import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  compile,
  LiquidError,
  LiquidRenderError,
  render,
  safe,
  type Options,
} from '../src/index.ts';
import { bestTime, limitFailure, renderTemplate, thrown } from './helpers.ts';

/** `[a, a]` nested `levels` deep: 2^levels paths through few arrays. */
function dag(levels: number): unknown[] {
  let list: unknown[] = [1];
  for (let i = 0; i < levels; i++) list = [list, list];
  return list;
}

/** Arrays nested `levels` deep around 1. */
function nested(levels: number): unknown {
  let value: unknown = 1;
  for (let i = 0; i < levels; i++) value = [value];
  return value;
}

describe('each limit', () => {
  it('stops blocks nested past depth at the tag that opens one too many', () => {
    const template = `\n  ${'{% if true %}'.repeat(101)}${'{% endif %}'.repeat(101)}`;
    const error = limitFailure(() => compile(template));
    expect(error).toMatchObject({ limit: 'depth', line: 2, column: 1306 });
  });

  it('stops a billion-pass range loop at the for tag', () => {
    const error = limitFailure(() =>
      renderTemplate('\n  {% for i in (1..1000000000) %}{% endfor %}')
    );
    expect(error).toMatchObject({ limit: 'iterations', line: 2, column: 6 });
  });

  it('stops a string doubled by assigns at the assign', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% assign s = "x" %}{% for i in (1..40) %}\n {% assign s = s | append: s %}{% endfor %}'
      )
    );
    expect(error).toMatchObject({ limit: 'length', line: 2, column: 5 });
  });

  it('stops a BigInt grown by times in a loop', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% assign n = 10 %}{% for i in (1..100000) %}\n {% assign n = n | times: 1000000 %}{% endfor %}'
      )
    );
    expect(error).toMatchObject({ limit: 'work', line: 2, column: 5 });
  });

  it('stops repeated BigInt squaring before the squares get long', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% assign n = 3 %}{% for i in (1..40) %}\n {% assign n = n | times: n %}{% endfor %}'
      )
    );
    expect(error).toMatchObject({ limit: 'work', line: 2, column: 5 });
  });

  it('stops contains run over a 1 MB string a thousand times', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% for i in (1..1000) %}\n {% if s contains "y" %}{% endif %}{% endfor %}',
        { s: 'x'.repeat(1_000_000) }
      )
    );
    expect(error).toMatchObject({ limit: 'work', line: 2, column: 5 });
  });

  it('stops comparing data that shares arrays, which prints nothing', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% for i in (1..100000) %}\n {% if a == b %}{% endif %}{% endfor %}',
        { a: dag(20), b: dag(20) },
        // Lower than the default only to keep the test quick.
        { limits: { work: 10_000_000 } }
      )
    );
    expect(error).toMatchObject({ limit: 'work', line: 2, column: 5 });
  });

  it('charges each when a case tests', () => {
    // A million units would cover every pass if the whens cost nothing.
    const whens = Array.from({ length: 10_000 }, (_, i) => `{% when ${i} %}`);
    const template = `{% for i in (1..100000) %}{% case -1 %}${whens.join('')}{% endcase %}{% endfor %}`;
    const error = limitFailure(() =>
      renderTemplate(template, {}, { limits: { work: 1_000_000 } })
    );
    // Each pass tests all 10,000 whens, so the limit runs out at the first.
    expect(error).toMatchObject({
      limit: 'work',
      line: 1,
      column: template.indexOf('when 0 %}') + 1,
    });
  });

  it('stops plus on a long string across many passes', () => {
    const error = limitFailure(() =>
      renderTemplate(
        '{% for i in (1..100000) %}\n {% assign n = s | plus: 1 %}{% endfor %}',
        { s: '1'.repeat(10_000) }
      )
    );
    expect(error).toMatchObject({ limit: 'work', line: 2, column: 5 });
  });

  it('prices integer text past 1,000 digits by more than its length', () => {
    function plus(digits: number, work: number) {
      return () =>
        renderTemplate(
          '{{ s | plus: 1 }}',
          { s: '1'.repeat(digits) },
          {
            limits: { work },
          }
        );
    }
    expect(plus(100_000, 2_500_000)()).toMatch(/^1+2$/);
    expect(limitFailure(plus(100_000, 1_000_000))).toMatchObject({
      limit: 'work',
      max: 1_000_000,
    });
    expect(limitFailure(plus(1_000_000, 100_000_000))).toMatchObject({
      limit: 'work',
      max: 100_000_000,
    });
    expect(
      limitFailure(() =>
        renderTemplate('{% for i in (1..s) %}{% break %}{% endfor %}', {
          s: '1'.repeat(1_000_000),
        })
      )
    ).toMatchObject({ limit: 'work', max: 100_000_000 });
  });

  it('stops a template longer than the length limit before parsing it', () => {
    const error = limitFailure(() =>
      compile(`\n{% if %}${'x'.repeat(100)}`, { limits: { length: 100 } })
    );
    expect(error).toMatchObject({
      limit: 'length',
      max: 100,
      line: 1,
      column: 1,
    });
    expect(
      compile('x'.repeat(100), { limits: { length: 100 } })()
    ).toHaveLength(100);
  });

  it('counts static text inside a long loop toward the length', () => {
    const template = '{% for i in (1..100000) %}0123456789{% endfor %}';
    const fits = { limits: { length: 1_000_000 } };
    expect(renderTemplate(template, {}, fits)).toHaveLength(1_000_000);
    const error = limitFailure(() =>
      renderTemplate(`\n ${template}`, {}, { limits: { length: 999_999 } })
    );
    expect(error).toMatchObject({ limit: 'length', line: 2, column: 5 });
  });
});

describe('the work limit', () => {
  function wide() {
    return Object.fromEntries(
      Array.from({ length: 100_000 }, (_, i) => [`k${i}`, i])
    );
  }
  const long = 'x'.repeat(100_000);
  const texts = Array.from({ length: 10 }, () => 'x'.repeat(10_000));

  // Without their charges these would stay well under the limit: the loop
  // itself costs a few units a pass, and a key or item one each.
  it.each([
    [
      'a BigInt turned into text',
      '{% if "a" contains n %}{% endif %}',
      { n: 7n ** 50_000n },
      100_000,
    ],
    [
      'equal text compared',
      '{% if a == b %}{% endif %}',
      { a: long, b: 'x'.repeat(100_000) },
      100_000,
    ],
    [
      'text ordered',
      '{% if a < b %}{% endif %}',
      { a: long, b: `${long}y` },
      100_000,
    ],
    [
      'text a case tests',
      '{% case a %}{% when b %}{% endcase %}',
      { a: long, b: long },
      100_000,
    ],
    [
      'long text items sorted',
      '{% assign y = t | sort_natural %}',
      { t: texts },
      100_000,
    ],
    [
      'long text items made unique',
      '{% assign y = t | uniq %}',
      { t: texts },
      100_000,
    ],
    [
      'long text items searched',
      '{% assign y = t | find: "z" %}',
      { t: texts },
      100_000,
    ],
    ['the first pair of a wide hash', '{{ h.first }}', { h: wide() }, 20],
    ['the size of a wide hash', '{{ h.size }}', { h: wide() }, 20],
    [
      'wide hashes compared',
      '{% if h == g %}{% endif %}',
      { h: wide(), g: wide() },
      20,
    ],
    [
      'loops over a wide hash',
      '{% for x in h limit: 1 %}{% endfor %}',
      { h: wide() },
      20,
    ],
    [
      'a hash printed in inspect form',
      '{% if "a" contains t %}{% endif %}',
      { t: [wide()] },
      20,
    ],
  ])('counts %s', (_, body, variables, passes) => {
    const error = limitFailure(() =>
      renderTemplate(
        `{% for i in (1..${passes}) %}${body}{% endfor %}`,
        variables,
        {
          limits: { work: 10_000_000 },
        }
      )
    );
    expect(error.limit).toBe('work');
  });

  function repeated(part: string, count: number, join = ' and ') {
    return Array.from({ length: count }, () => part).join(join);
  }
  const digits = '9'.repeat(50_000);
  const wideHash = wide();

  // Each is one condition or output, which only a check between its operands
  // can stop before the render ends.
  it.each([
    ['ranges', `{% if ${repeated('(s..s)', 20)} %}y{% endif %}`],
    ['computed keys', `{{ a${repeated('[(s..s)]', 20, '')} }}`],
    [
      'keyword arguments',
      `{{ 1 | default: 2${Array.from({ length: 20 }, (_, i) => `, k${i}: (s..s)`).join('')} }}`,
    ],
    ['sizes of text', `{% if ${repeated('t.size', 200)} %}y{% endif %}`],
    ['sizes of a hash', `{% if ${repeated('h.size', 20)} %}y{% endif %}`],
    ['blank tests', `{% if ${repeated('w == blank', 200)} %}y{% endif %}`],
  ])('stops %s chained in one expression', (_, template) => {
    const variables = {
      s: digits,
      t: 'é'.repeat(100_000),
      w: ' '.repeat(100_000),
      h: wideHash,
      a: {},
    };
    const error = limitFailure(() =>
      renderTemplate(template, variables, { limits: { work: 1_000_000 } })
    );
    expect(error).toMatchObject({ limit: 'work', max: 1_000_000 });
  });

  describe('a power of ten as long as a 20,000-digit number', () => {
    const big = 10n ** 19_999n;
    const fraction = `1.${'0'.repeat(19_998)}5`;
    const limits = { work: 1_000_000 };

    // Each builds 10^20,000 and divides by it, as costly as multiplying two
    // such numbers: over 4,000,000 units.
    it.each([
      ['round', '{% assign r = n | round: p %}', { n: big, p: -19_999 }],
      ['floor', '{% assign r = s | floor %}', { s: fraction }],
      ['ceil', '{% assign r = s | ceil %}', { s: fraction }],
      ['a long float', '{% assign r = s | times: 1 %}', { s: fraction }],
    ])('is charged as multiplying for %s', (_, template, variables) => {
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits })
      );
      expect(error).toMatchObject({ limit: 'work', max: 1_000_000 });
    });
  });

  describe('a range with long bounds made into an array', () => {
    // 10,000 integers of 1,000 digits, 52 words each: about 4 MB, and 520,000
    // units of work.
    const variables = { a: 10n ** 999n, b: 10n ** 999n + 9999n };
    const limits = { work: 400_000 };

    it.each([
      ['an array filter', '{% assign x = (a..b) | reverse %}'],
      ['a custom filter', '{{ (a..b) | f }}'],
    ])('is charged for every word before %s gets it', (_, template) => {
      const f = vi.fn();
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits, filters: { f } })
      );
      expect(error).toMatchObject({ limit: 'work', max: 400_000 });
      expect(f).not.toHaveBeenCalled();
    });

    it('fits a budget that covers its words', () => {
      expect(
        renderTemplate('{{ (a..b) | reverse | size }}', variables, {
          limits: { work: 600_000 },
        })
      ).toBe('10000');
    });
  });

  it('lets outputs spend exactly the limit', () => {
    const limits = { work: 3 };
    const outputs = '{{ nil }}'.repeat(3);
    expect(renderTemplate(outputs, {}, { limits })).toBe('');
    const error = limitFailure(() =>
      renderTemplate(`${outputs}{{ nil }}`, {}, { limits })
    );
    expect(error).toMatchObject({ limit: 'work', column: 28 });
  });

  it('lets a loop start with the limit exactly spent', () => {
    const template = '{{ nil }}{% for i in a %}{% endfor %}';
    expect(renderTemplate(template, { a: [] }, { limits: { work: 1 } })).toBe(
      ''
    );
  });

  it('stops a loop that spends nothing but its passes when iterations are unlimited', () => {
    const limits = { iterations: Infinity, work: 1000 };
    function loop(n: number, body: string) {
      return `{% for i in (1..${n}) %}${body}{% endfor %}done`;
    }
    expect(renderTemplate(loop(1000, ''), {}, { limits })).toBe('done');
    for (const body of [
      '',
      '{% capture x %}{% endcapture %}',
      ' {%- # x -%} ',
    ]) {
      const start = performance.now();
      const error = limitFailure(() =>
        renderTemplate(loop(100_000_000, body), {}, { limits })
      );
      expect(error).toMatchObject({ limit: 'work', max: 1000, column: 4 });
      expect(performance.now() - start).toBeLessThan(100);
    }
  });

  it("charges a safe argument's text as it charges plain text", () => {
    const template = '{{ a | replace: s, "x" }}';
    for (const s of ['b'.repeat(100), safe('b'.repeat(100))]) {
      const variables = { a: 'a', s };
      expect(
        renderTemplate(template, variables, { limits: { work: 105 } })
      ).toBe('a');
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits: { work: 104 } })
      );
      expect(error.limit).toBe('work');
    }
  });

  it('checks the work a comparison spent before going on', () => {
    const a = Array.from({ length: 200 }, (_, i) => i);
    const error = limitFailure(() =>
      renderTemplate(
        '{% if a == b %}{% endif %}',
        { a, b: [...a] },
        { limits: { work: 100 } }
      )
    );
    expect(error).toMatchObject({ limit: 'work', column: 4 });
  });

  it('charges comparing hashes for each key looked up', () => {
    const a = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`k${i}`, i])
    );
    const template = '{% if a == b %}y{% endif %}';
    const variables = { a, b: { ...a } };
    expect(
      renderTemplate(template, variables, { limits: { work: 2100 } })
    ).toBe('y');
    const error = limitFailure(() =>
      renderTemplate(template, variables, { limits: { work: 2000 } })
    );
    expect(error.limit).toBe('work');
  });

  it('checks contains on a sparse array before scanning it', () => {
    const a: unknown[] = [];
    a.length = 2 ** 32 - 1;
    const error = limitFailure(() =>
      renderTemplate('{% if a contains 1 %}{% endif %}', { a })
    );
    expect(error).toMatchObject({ limit: 'work', line: 1, column: 4 });
  });
});

describe('a render started inside another', () => {
  const loop = '{% for i in (1..100) %}{{ i }}{% endfor %}';

  it("can't get around the outer work limit by rendering in a loop", () => {
    const filters = {
      nest: () => {
        for (let i = 0; i < 1000; i++) render(loop);
        return 'done';
      },
    };
    const error = limitFailure(() =>
      renderTemplate(
        '{{ 1 | nest }}',
        {},
        { filters, limits: { work: 10_000 } }
      )
    );
    // At the output inside the nested template.
    expect(error).toMatchObject({
      limit: 'work',
      max: 10_000,
      line: 1,
      column: 24,
    });
  });

  it('reports its own work limit when that runs out first', () => {
    const filters = {
      nest: () => render(loop, {}, { limits: { work: 50 } }),
    };
    expect(
      limitFailure(() => renderTemplate('{{ 1 | nest }}', {}, { filters }))
    ).toMatchObject({ limit: 'work', max: 50 });
  });

  it('reports the outer work limit when both run out at the same point', () => {
    function options(work: number) {
      const nest = { nest: () => render(loop, {}, { limits: { work } }) };
      return { filters: nest, limits: { work: 50 } };
    }
    // The outer output spends one unit before the filter runs.
    expect(
      limitFailure(() => renderTemplate('{{ 1 | nest }}', {}, options(48)))
    ).toMatchObject({ limit: 'work', max: 48 });
    expect(
      limitFailure(() => renderTemplate('{{ 1 | nest }}', {}, options(49)))
    ).toMatchObject({ limit: 'work', max: 50 });
  });

  it('shares the outer iterations limit', () => {
    const filters = { nest: () => render(loop) };
    const options = { filters, limits: { iterations: 250 } };
    const twice = '{{ 1 | nest }}{{ 1 | nest }}';
    expect(renderTemplate(twice, {}, options)).toHaveLength(2 * 192);
    const error = limitFailure(() =>
      renderTemplate(`${twice}{{ 1 | nest }}`, {}, options)
    );
    expect(error).toMatchObject({ limit: 'iterations', max: 250 });
  });

  it('reports the outer iterations limit when that runs out first', () => {
    const inner = { limits: { iterations: 1000 } };
    const filters = { nest: () => render(loop, {}, inner) };
    const error = limitFailure(() =>
      renderTemplate(
        '{{ 1 | nest }}',
        {},
        { filters, limits: { iterations: 10 } }
      )
    );
    expect(error).toMatchObject({ limit: 'iterations', max: 10 });
  });

  it('keeps its own limits', () => {
    const inner = { limits: { iterations: 5 } };
    const filters = { nest: () => render(loop, {}, inner) };
    expect(
      limitFailure(() => renderTemplate('{{ 1 | nest }}', {}, { filters }))
    ).toMatchObject({ limit: 'iterations', max: 5 });
  });

  it('leaves the outer render working after it throws', () => {
    const filters = {
      nest: () => {
        try {
          render(loop, {}, { limits: { iterations: 5 } });
        } catch {
          return 'caught';
        }
        return 'not caught';
      },
    };
    const template =
      '{{ 1 | nest }}{% for i in (1..3) %}{{ i }}{% endfor %}\n{{ x.y }}';
    const options = { filters, limits: { iterations: 9 } };
    expect(renderTemplate(template, { x: { y: 'z' } }, options)).toBe(
      'caught123\nz'
    );
    const error = limitFailure(() =>
      renderTemplate(
        `${template}{% for i in (1..1) %}{% endfor %}`,
        {},
        options
      )
    );
    expect(error).toMatchObject({ limit: 'iterations', line: 2 });
    expect(renderTemplate(loop)).toHaveLength(192);
  });
});

describe('the depth limit', () => {
  const deep = nested(4);
  const options: Options = {
    limits: { depth: 3 },
    filters: { same: (input: object) => input },
  };

  it.each([
    ['printing a hash', '{{ h }}', { h: { a: { a: { a: { a: 1 } } } } }],
    ['flattening an array', '{{ deep }}', { deep }],
    ['inspecting an array', '{{ deep | append: "" }}', { deep }],
    [
      'comparing',
      '{% if deep == other %}{% endif %}',
      { deep, other: nested(4) },
    ],
    ['reading items for a filter', '{{ deep | join }}', { deep }],
    ['copying data for a custom filter', '{{ deep | same }}', { deep }],
  ])('applies to %s', (_, template, variables) => {
    expect(nested(3)).toEqual([[[1]]]);
    const error = limitFailure(() =>
      renderTemplate(template, variables, options)
    );
    expect(error).toMatchObject({ limit: 'depth', max: 3 });
  });

  it('allows data as deep as the limit', () => {
    expect(renderTemplate('{{ deep }}', { deep: nested(3) }, options)).toBe(
      '1'
    );
  });

  it('prints a hash that holds itself as {...}, and fails to flatten a cycle', () => {
    const hash: Record<string, unknown> = {};
    hash.self = hash;
    expect(renderTemplate('{{ hash }}', { hash }, { escape: false })).toBe(
      '{"self"=>{...}}'
    );
    const list: unknown[] = [];
    list.push(list);
    expect(thrown(() => renderTemplate('{{ list }}', { list }))).toBeInstanceOf(
      LiquidRenderError
    );
  });
});

describe('with escaping on', () => {
  const payloads = [
    ['<img src=x onerror=alert(1)>', '&lt;img src=x onerror=alert(1)&gt;'],
    ['" onmouseover="alert(1)', '&quot; onmouseover=&quot;alert(1)'],
    ["' onmouseover='alert(1)", '&#39; onmouseover=&#39;alert(1)'],
  ];

  it.each(payloads)('escapes %s in text and attributes', (x, escaped) => {
    for (const template of [
      '<p>{{ x }}</p>',
      '<a title="{{ x }}">',
      "<a title='{{ x }}'>",
      '<p>{{ x | upcase | strip }}</p>',
      '{% assign y = x %}{{ y }}',
      '{% capture y %}{{ x }}{% endcapture %}{{ y }}',
    ]) {
      const output = renderTemplate(template, { x });
      expect(output).not.toMatch(/<img|["'] on/i);
      // upcase changes the case, never what is escaped.
      expect(output.toLowerCase()).toContain(escaped);
    }
  });

  it('inserts $ patterns in replace as text, before escaping', () => {
    expect(
      renderTemplate('{{ "a<b" | replace: "<", r }}', { r: "$&$1$`$'<" })
    ).toBe('a$&amp;$1$`$&#39;&lt;b');
  });
});

describe('scaling', () => {
  const heavy = [
    ['replace', '{{ s | replace: "a", "bb" }}'],
    ['split and join', '{{ s | split: "a" | join: "-" }}'],
    ['sort', '{{ s | split: "" | sort | join }}'],
    ['uniq', '{{ s | split: "" | uniq | join }}'],
    ['strip_html', '{{ s | strip_html }}'],
    ['url_encode', '{{ s | url_encode }}'],
    ['escape', '{{ s | escape }}'],
    ['newline_to_br', '{{ s | newline_to_br }}'],
    ['truncatewords', '{{ s | truncatewords: 1000000 }}'],
    ['contains', '{% if s contains "zz" %}{% endif %}'],
    ['a for loop', '{% for c in list %}{{ c }}{% endfor %}'],
  ];

  it.each(heavy)('takes linear time for %s', (_, template) => {
    const compiled = compile(template);
    function sample(size: number) {
      const s = 'a <b>c\n&'.repeat(size / 10).slice(0, size);
      const variables = { s, list: Array.from(s) };
      return bestTime(() => compiled(variables));
    }
    sample(10_000);
    // Ten times the input; quadratic work would take a hundred times longer.
    expect(sample(90_000)).toBeLessThan(sample(9_000) * 40 + 5);
  });
});

describe('native errors', () => {
  function throwing(key: string | symbol) {
    return {
      [key]: () => {
        throw new TypeError('host');
      },
    };
  }
  const hostile: [string, unknown][] = [
    ['a throwing toString', throwing('toString')],
    ['a throwing valueOf', throwing('valueOf')],
    ['a throwing Symbol.toPrimitive', throwing(Symbol.toPrimitive)],
    ['a throwing toLiquid', throwing('toLiquid')],
    ['a symbol', Symbol('x')],
    ['a null-prototype object', Object.create(null) as object],
  ];
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  hostile.push(['a revoked proxy', revoked.proxy]);
  class Thing {
    toString(): string {
      throw new TypeError('host');
    }
  }
  hostile.push(['a class instance', new Thing()]);

  const templates = [
    '{{ x }}',
    '{{ list }}',
    '{{ hash }}',
    '{{ map }}',
    '{{ x | append: "a" }}',
    '{{ "a" | append: x }}',
    '{{ x | plus: 1 }}',
    '{{ x | size }}',
    '{{ list | join: x }}',
    '{{ list | sort_natural }}',
    '{{ list | sort }}',
    '{{ list | uniq }}',
    '{{ list | where: "a", x }}',
    '{{ hash[x] }}',
    '{{ x.y }}',
    '{{ x | custom }}',
    '{{ "a" | custom: x }}',
    '{% if x contains "a" %}{% endif %}',
    '{% if "a" contains x %}{% endif %}',
    '{% if list contains x %}{% endif %}',
    '{% if x == list %}{% endif %}',
    '{% if x < 1 %}{% endif %}',
    '{% if x == empty %}{% endif %}',
    '{% for i in x %}{% endfor %}',
    '{% for i in (1..x) %}{% endfor %}',
    '{% for i in list limit: x %}{% endfor %}',
    '{% case x %}{% when "a" %}{% endcase %}',
  ];
  const options = { filters: { custom: (input: unknown) => String(input) } };

  it.each(hostile)('never escape from a render given %s', (_, x) => {
    const variables = {
      x,
      list: [x, x],
      hash: { a: x },
      map: new Map([[x, x]]),
    };
    const escaped = templates.filter((template) => {
      try {
        renderTemplate(template, variables, options);
        return false;
      } catch (error) {
        return !(error instanceof LiquidError);
      }
    });
    expect(escaped).toEqual([]);
  });

  it('loops over a range too long for a float to count', () => {
    const s = '1'.repeat(400);
    const unlimited = { limits: { iterations: Infinity } };
    expect(
      renderTemplate(
        '{% for i in (1..s) %}{% break %}{% endfor %}{% for i in (1..s) offset: continue limit: 1 %}{% endfor %}',
        { s },
        unlimited
      )
    ).toBe('');
  });

  it('loops over a range too long for a float from an offset as long', () => {
    const big = '9'.repeat(400);
    expect(
      renderTemplate(`{% for i in (1..${big}) offset: ${big} %}x{% endfor %}y`)
    ).toBe('y');
  });
});

describe('the source', () => {
  it('never evaluates code', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => `src/${file}`);
    // The build, when there is one, as bundling could bring code in.
    files.push(
      ...['dist/index.js', 'dist/index.cjs'].filter((file) => existsSync(file))
    );
    const evaluating = files.filter((file) =>
      /\bFunction\(|\beval\(|\bwith\s*\(|new Function/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(evaluating).toEqual([]);
  });
});
