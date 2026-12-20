import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decodeValue,
  escapeVariant,
  findDuplicateIds,
  hasDrifted,
  parseCaseFile,
} from './cases.mjs';

describe('parseCaseFile()', () => {
  it('accepts a well-formed case file', () => {
    const text = JSON.stringify([
      { id: 'a.one', template: 'x', variables: { n: { $bigint: '1' } } },
      { id: 'a.two', template: 'y', escape: false, todo: 'filters' },
    ]);
    expect(parseCaseFile('a.json', text).map(({ id }) => id)).toEqual([
      'a.one',
      'a.two',
    ]);
  });

  it('names the file when it is empty or not JSON', () => {
    expect(() => parseCaseFile('a.json', '')).toThrow(/a\.json/);
  });

  it('rejects a file holding an object rather than an array', () => {
    expect(() => parseCaseFile('a.json', '{}')).toThrow(
      /a\.json.*array of cases/
    );
  });

  it('rejects a case without an id', () => {
    expect(() => parseCaseFile('a.json', '[{ "template": "x" }]')).toThrow(
      /a\.json case 0.*id/
    );
  });

  it('rejects a non-string template', () => {
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": 1 }]')
    ).toThrow(/a\.json case "a\.x".*template/);
  });

  it('rejects variables that are not a plain object', () => {
    expect(() =>
      parseCaseFile(
        'a.json',
        '[{ "id": "a.x", "template": "", "variables": [] }]'
      )
    ).toThrow(/a\.json case "a\.x".*variables/);
  });

  it('rejects optional fields of the wrong type and unknown fields', () => {
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": "", "todo": true }]')
    ).toThrow(/a\.json case "a\.x".*todo/);
    expect(() =>
      parseCaseFile('a.json', '[{ "id": "a.x", "template": "", "vars": {} }]')
    ).toThrow(/a\.json case "a\.x".*vars/);
  });

  it('takes only a deviation that docs/COMPATIBILITY.md names', () => {
    const docs = readFileSync(
      new URL('../../docs/COMPATIBILITY.md', import.meta.url),
      'utf8'
    );
    const section = docs.slice(docs.indexOf('## Deviations'));
    const named = [
      ...section
        .slice(0, section.indexOf('\n## '))
        .matchAll(/^- \*\*.+?\*\*\s+\(`([a-z\d-]+)`\)/gm),
    ].map(([, name]) => name);
    expect(named).toHaveLength(9);
    /** @param {unknown} deviation */
    function parseWith(deviation) {
      const testCase = { id: 'a.x', template: '', note: 'n', deviation };
      const text = JSON.stringify([{ ...testCase, deviationOutput: '' }]);
      return parseCaseFile('a.json', text);
    }
    for (const name of named) expect(parseWith(name)).toHaveLength(1);
    for (const deviation of ['nope', 6]) {
      expect(() => parseWith(deviation)).toThrow(
        /deviation has the wrong type/
      );
    }
  });

  it('requires escape: false on a case that assigns or captures', () => {
    for (const template of [
      '{% assign a = 1 %}',
      '{%- capture a -%}{%- endcapture -%}',
    ]) {
      const text = JSON.stringify([{ id: 'a.x', template }]);
      expect(() => parseCaseFile('a.json', text)).toThrow(
        /a\.json case "a\.x".*escape: false/
      );
      const marked = JSON.stringify([{ id: 'a.x', template, escape: false }]);
      expect(parseCaseFile('a.json', marked)).toHaveLength(1);
    }
  });

  it('requires a deviation to give its note and one expected outcome', () => {
    const deviation = {
      id: 'a.x',
      template: '',
      deviation: 'compile-time-errors',
      note: 'n',
    };
    for (const outcome of [
      { deviationOutput: '' },
      { deviationError: 'LiquidSyntaxError' },
      { deviationError: 'LiquidSyntaxError', deviationMessage: 'm' },
    ]) {
      const text = JSON.stringify([{ ...deviation, ...outcome }]);
      expect(parseCaseFile('a.json', text)).toHaveLength(1);
    }
    for (const bad of [
      deviation,
      { ...deviation, deviationOutput: '', deviationError: 'LiquidError' },
      { ...deviation, note: undefined, deviationOutput: '' },
      { id: 'a.x', template: '', deviationOutput: '' },
      { ...deviation, deviationOutput: '', deviationMessage: 'm' },
    ]) {
      expect(() => parseCaseFile('a.json', JSON.stringify([bad]))).toThrow(
        /a\.json case "a\.x".*deviation/
      );
    }
  });

  it('rejects a bad tagged value in the variables', () => {
    const text =
      '[{ "id": "a.x", "template": "", "variables": { "n": { "$bigint": "1e3" } } }]';
    expect(() => parseCaseFile('a.json', text)).toThrow(
      /a\.json case "a\.x".*1e3/
    );
  });
});

describe('escapeVariant()', () => {
  it.each([
    ['{{ x }}', '{{ x | escape }}'],
    ['a{{ x | append: y }}b', 'a{{ x | append: y | escape }}b'],
    ['{{- x -}}|{{x}}', '{{- x | escape -}}|{{x | escape}}'],
    ['{{ "a|b" | append: "{" }}', '{{ "a|b" | append: "{" | escape }}'],
    ['{{ x }}{{ y }}', '{{ x | escape }}{{ y | escape }}'],
    ['{% if a %}{{ x }}{% endif %}', '{% if a %}{{ x | escape }}{% endif %}'],
  ])('appends escape to %j', (template, variant) => {
    expect(escapeVariant(template)).toBe(variant);
  });

  it.each([
    '{{ x | escape }}',
    '{{ x | escape_once | append: y }}',
    '{{ x | raw }}',
    '{{ x | h }}',
    '{{ x | newline_to_br | escape }}',
  ])('leaves %j, which takes charge of escaping, alone', (template) => {
    expect(escapeVariant(template)).toBe(template);
  });

  it('escapes the result of newline_to_br like any other filter', () => {
    expect(escapeVariant('{{ x | newline_to_br | append: y }}')).toBe(
      '{{ x | newline_to_br | append: y | escape }}'
    );
  });

  it('leaves empty outputs, raw bodies and comments alone', () => {
    const template =
      '{{ }}{% raw %}{{ x }}{% endraw %}{% comment %}{{ x }}{% endcomment %}';
    expect(escapeVariant(template)).toBe(template);
  });

  it.each([
    [
      '{% comment %}{% comment %}{{ x }}{% endcomment %}{{ z }}{% endcomment %}{{ y }}',
      '{% comment %}{% comment %}{{ x }}{% endcomment %}{{ z }}{% endcomment %}{{ y | escape }}',
    ],
    [
      '{% comment %}{% raw %}{{ x }}{% endraw %}{% endcomment %}{{ y }}',
      '{% comment %}{% raw %}{{ x }}{% endraw %}{% endcomment %}{{ y | escape }}',
    ],
    [
      '{%- raw -%} {{ x }} {%- endraw -%}{{ y }}',
      '{%- raw -%} {{ x }} {%- endraw -%}{{ y | escape }}',
    ],
    ['{{-}}{{ y }}', '{{-}}{{ y | escape }}'],
    ['{{\n  x\n  | append: y\n}}', '{{\n  x\n  | append: y | escape\n}}'],
    ['{{\tx\r}}', '{{\tx | escape\r}}'],
    ['{{ "a|b" }}', '{{ "a|b" | escape }}'],
  ])('finds the outputs of %j', (template, variant) => {
    expect(escapeVariant(template)).toBe(variant);
  });

  it('leaves templates and outputs that do not parse alone', () => {
    expect(escapeVariant('{{ x')).toBe('{{ x');
    expect(escapeVariant('{{ x | }}{{ y }}')).toBe('{{ x | }}{{ y | escape }}');
  });
});

describe('findDuplicateIds()', () => {
  it('names the id and both files', () => {
    const one = [{ id: 'x.same', template: '' }];
    expect(() => {
      findDuplicateIds([
        ['a.json', one],
        ['b.json', one],
      ]);
    }).toThrow(/x\.same.*a\.json.*b\.json/);
  });
});

describe('decodeValue()', () => {
  it('decodes tags anywhere in the value', () => {
    expect(
      decodeValue({
        list: [{ $bigint: '-12345678901234567890' }],
        price: { $float: '10.0' },
        plain: { name: 'x' },
      })
    ).toEqual({
      list: [-12345678901234567890n],
      price: 10,
      plain: { name: 'x' },
    });
  });

  it.each([
    [{ $bigint: '1.5' }, /1\.5/],
    [{ $bigint: '0x10' }, /0x10/],
    [{ $bigint: 12 }, /12/],
    [{ $float: '10' }, /"10"/],
    [{ $float: '1e3' }, /1e3/],
  ])('rejects the bad tag %o', (value, message) => {
    expect(() => decodeValue(value)).toThrow(message);
  });

  it('rejects a tag mixed with other keys', () => {
    expect(() => decodeValue({ $bigint: '1', other: 2 })).toThrow(/other/);
  });
});

describe('hasDrifted()', () => {
  const plain = { id: 'a.x', template: '' };
  const deviation = {
    ...plain,
    deviation: 'stable-sort',
    note: 'n',
    deviationOutput: '0,1',
  };

  it('compares a plain case exactly', () => {
    expect(hasDrifted(plain, { output: 'a' }, { output: 'a' })).toBe(false);
    expect(hasDrifted(plain, { output: 'a' }, { output: 'b' })).toBe(true);
    expect(hasDrifted(plain, { output: 'a' }, undefined)).toBe(true);
  });

  // Ruby's unstable sort leaves ties in an order that depends on the platform.
  it('lets a deviation record whatever Shopify prints, as long as it still deviates', () => {
    expect(hasDrifted(deviation, { output: '1,0' }, { output: '0,1,x' })).toBe(
      false
    );
    expect(hasDrifted(deviation, { output: '0,1' }, { output: '1,0' })).toBe(
      true
    );
    expect(hasDrifted(deviation, { output: '1,0' }, undefined)).toBe(true);
  });

  it('compares a deviation that throws exactly', () => {
    const thrower = {
      ...plain,
      deviation: 'strict-markup',
      note: 'n',
      deviationError: 'LiquidSyntaxError',
    };
    expect(hasDrifted(thrower, { output: '' }, { output: 'x' })).toBe(true);
  });
});
