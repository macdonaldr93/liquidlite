import {
  growthRatio,
  limitFailure,
  renderFailure,
  renderTemplate,
  seed,
  thrown,
  withLength,
} from '../../test/helpers.ts';
import fc from 'fast-check';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LiquidLimitError } from '../errors.ts';
import {
  append,
  base64Decode,
  base64Encode,
  capitalize,
  defaultTo,
  downcase,
  newlineToBr,
  prepend,
  replace,
  replaceFirst,
  replaceLast,
  size,
  slice,
  split,
  stripHtml,
  truncate,
  truncatewords,
  upcase,
  urlDecode,
  urlEncode,
} from './string.ts';

const off = { escape: false };

describe('append()', () => {
  it('joins the text of both values', () => {
    expect(append('a', 'b')).toBe('ab');
    expect(append(2, 3)).toBe('23');
    expect(append(undefined, 1.5)).toBe('1.5');
    expect(append('x', null)).toBe('x');
    expect(append([1, ['b']], { k: null })).toBe('[1, ["b"]]{"k"=>nil}');
  });

  it('refuses a result past the length limit before joining', () => {
    withLength(4, () => {
      expect(append('ab', 'cd')).toBe('abcd');
      expect(() => append('ab', 'cde')).toThrow(LiquidLimitError);
    });
  });
});

describe('prepend()', () => {
  it('puts the text of the argument first', () => {
    expect(prepend('a', 'b')).toBe('ba');
    expect(prepend(1n, null)).toBe('1');
  });

  it('refuses a result past the length limit before joining', () => {
    withLength(4, () => {
      expect(prepend('ab', 'cd')).toBe('cdab');
      expect(() => prepend('abc', 'de')).toThrow(LiquidLimitError);
    });
  });
});

describe('newlineToBr()', () => {
  it('adds <br /> before each line break, dropping the \\r of \\r\\n', () => {
    expect(newlineToBr('<a>\r\nb\n\rc\r')).toBe('<a><br />\nb<br />\n\rc\r');
  });

  it('rejects a result past the length limit before adding tags', () => {
    withLength(28, () => {
      expect(newlineToBr('\n\n\n\n')).toBe('<br />\n'.repeat(4));
    });
    withLength(27, () => {
      expect(() => newlineToBr('\n\n\n\n')).toThrow(LiquidLimitError);
    });
    withLength(8, () => {
      expect(newlineToBr('a\r\n')).toBe('a<br />\n');
    });
    withLength(7, () => {
      expect(() => newlineToBr('a\r\n')).toThrow(LiquidLimitError);
    });
  });

  it('reads nil as empty text and any other value as its text', () => {
    expect(newlineToBr(undefined)).toBe('');
    expect(newlineToBr(5)).toBe('5');
    expect(newlineToBr([1, '\n'])).toBe('[1, "\\n"]');
  });
});

describe('case filters', () => {
  it('map every letter, including ones that change length', () => {
    expect(upcase('straße')).toBe('STRASSE');
    expect(downcase('İ')).toBe('i\u0307');
  });

  it('lowercase a final sigma as a plain sigma', () => {
    expect(downcase('ΟΔΟΣ')).toBe('οδοσ');
    expect(capitalize('ΟΔΟΣ')).toBe('Οδοσ');
  });

  it('capitalize with the title case form', () => {
    expect(capitalize('ǆEMAL')).toBe('ǅemal');
    expect(capitalize('ßa')).toBe('Ssa');
    expect(capitalize('ŉA')).toBe('ʼNa');
  });

  it('keep a surrogate pair whole', () => {
    expect(capitalize('𐐨𐐀')).toBe('𐐀𐐨');
    expect(capitalize('\ud801')).toBe('\ud801');
  });
});

describe('replace filters', () => {
  it('replace every match, the first or the last', () => {
    expect(replace('a.b.c', '.', '-')).toBe('a-b-c');
    expect(replaceFirst('a.b.c', '.', '-')).toBe('a-b.c');
    expect(replaceLast('a.b.c', '.', '-')).toBe('a.b-c');
  });

  it('insert between code points for an empty pattern', () => {
    expect(replace('a😀', '', '-')).toBe('-a-😀-');
    expect(replace('\udc00a', '', '-')).toBe('-\udc00-a-');
    expect(replace('', '', '-')).toBe('-');
  });

  it('expand backslash escapes, except in replace_last', () => {
    expect(replace('a.b', '.', "[\\0\\`\\'\\\\\\1]")).toBe('a[.ab\\]b');
    expect(replaceLast('a.b', '.', '[\\0]')).toBe('a[\\0]b');
  });

  it('reject a named group without quoting the replacement', () => {
    const error = renderFailure('{{ "a.b" | replace: ".", "\\k<secret>" }}');
    expect(error.message).toBe(
      'Filter "replace": Named group in replacement isn\'t supported at line 1, column 12'
    );
  });

  it('refuse to grow past the length limit, long replacement or not', () => {
    withLength(10, () => {
      expect(replace('aaaaa', 'a', 'bb')).toBe('b'.repeat(10));
      expect(() => replace('aaaaaa', 'a', 'bb')).toThrow(LiquidLimitError);
      expect(() => replace('a', 'a', 'b'.repeat(11))).toThrow(LiquidLimitError);
      expect(() => replaceLast('a', 'a', 'b'.repeat(11))).toThrow(
        LiquidLimitError
      );
    });
  });

  it('replace the last match, even one that overlaps an earlier one', () => {
    const cases: [string, string][] = [
      ['aaaa', 'aa'],
      ['abcabcab', 'abcab'],
      ['abc', 'abcd'],
      ['abc', ''],
      ['', ''],
      ['a😀b😀', '😀'],
      ['xyx', 'y'],
    ];
    for (const [text, pattern] of cases) {
      const at = text.lastIndexOf(pattern);
      expect(replaceLast(text, pattern, '-')).toBe(
        at === -1
          ? text
          : `${text.slice(0, at)}-${text.slice(at + pattern.length)}`
      );
    }
  });

  it('replace the last match wherever lastIndexOf finds it', () => {
    function ab(maxLength: number) {
      return fc.string({ unit: fc.constantFrom('a', 'b'), maxLength });
    }
    fc.assert(
      fc.property(ab(16), ab(6), (text, pattern) => {
        const at = text.lastIndexOf(pattern);
        expect(replaceLast(text, pattern, '-')).toBe(
          at === -1
            ? text
            : `${text.slice(0, at)}-${text.slice(at + pattern.length)}`
        );
      }),
      { seed, numRuns: 2000 }
    );
  });

  it('find the last match in linear time, however long the pattern', () => {
    const ratio = growthRatio((n) => {
      const text = 'a'.repeat(n);
      const pattern = `${'a'.repeat(n / 2)}b`;
      return () => replaceLast(text, pattern, '');
    }, 20_000);
    expect(ratio).toBeLessThan(30);
  });

  it('stop text before each match from growing quadratically', () => {
    const ratio = growthRatio((n) => {
      const text = 'a'.repeat(n);
      return () => limitFailure(() => replace(text, 'a', '\\`\\`'));
    }, 10_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('stripHtml()', () => {
  it('removes script and style bodies, comments and tags', () => {
    expect(stripHtml('a<script>1<b></script>b<style>2</style>c<!--3-->d')).toBe(
      'abcd'
    );
  });

  // Each input has openers with no closer, which a backtracking pattern
  // would rescan to the end from every opener.
  it.each([
    ['<', '<'],
    ['<script', '<script'],
    ['<!--', '<!--'],
    ['<style', '<style'],
    ['<script>', '<script>'],
    ['<a<!--<style', '<a<!--<style'],
  ])('strips runs of %s with no closer in linear time', (_, unit) => {
    const ratio = growthRatio((n) => {
      const text = unit.repeat(n / unit.length);
      return () => stripHtml(text);
    }, 100_000);
    expect(ratio).toBeLessThan(30);
  });

  it('strips many spans with distant closers in linear time', () => {
    const ratio = growthRatio((n) => {
      const text = `${'<script><a'.repeat(n)}</script>${'x>'.repeat(5 * n)}`;
      return () => stripHtml(text);
    }, 300_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('split()', () => {
  it('drops trailing empty strings but keeps leading ones', () => {
    expect(split(',a,,b,,', ',')).toEqual(['', 'a', '', 'b']);
  });

  it('splits on runs of ASCII whitespace for a single space', () => {
    expect(split(' a\t\n b\u00a0c ', ' ')).toEqual(['a', 'b\u00a0c']);
  });

  it('splits into code points for an empty separator', () => {
    expect(split('a😀', '')).toEqual(['a', '😀']);
  });

  it('splits long whitespace in linear time', () => {
    const ratio = growthRatio((n) => {
      const text = `${' \t'.repeat(n)}a`;
      return () => split(text, ' ');
    }, 2_000_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('slice()', () => {
  it('counts code points in strings and items in arrays', () => {
    expect(slice('😀a😀', 1, 2)).toBe('a😀');
    expect(slice([1, 2, 3], -2, 5)).toEqual([2, 3]);
  });

  it('takes BigInt offsets and lengths', () => {
    expect(slice('hello', 1n, 10n ** 30n)).toBe('ello');
    expect(slice('hello', -(10n ** 30n))).toBe('');
  });

  it('reads integer text, with spaces, underscores and radix prefixes', () => {
    expect(slice('hello', ' 1 ', '0x2')).toBe('el');
    expect(slice('hello', '0b1', '1_0')).toBe('ello');
  });

  it('rejects an offset that is not an integer, without quoting it', () => {
    const error = renderFailure('{{ "a" | slice: "secret" }}');
    expect(error.message).toBe(
      'Filter "slice": Invalid integer at line 1, column 10'
    );
  });
});

describe('truncate()', () => {
  it('counts code points, the ellipsis included', () => {
    expect(truncate('😀😀😀😀', 3, '…')).toBe('😀😀…');
  });

  it('gives the ellipsis alone when it is longer than the length', () => {
    expect(truncate('abcdef', 2, '1234')).toBe('1234');
    expect(truncate('abcdef', -1)).toBe('...');
  });
});

describe('truncatewords()', () => {
  it('joins the words it keeps with single spaces', () => {
    expect(truncatewords('a \t\n b  c', 2)).toBe('a b...');
  });

  it('refuses a result past the length limit before joining', () => {
    withLength(5, () => {
      expect(() => truncatewords('ab cd', 1, 'xyzw')).toThrow(LiquidLimitError);
    });
  });

  it('counts long whitespace in linear time', () => {
    const ratio = growthRatio((n) => {
      const text = `a${' '.repeat(n)}`;
      return () => truncatewords(text, 2);
    }, 4_000_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('strip filters', () => {
  it('trim long runs of whitespace in linear time', () => {
    const template = '{{ t | strip }}{{ t | rstrip }}{{ t | squish }}';
    const ratio = growthRatio((n) => {
      const t = `${' '.repeat(n)}a${' '.repeat(n)}a`;
      return () => renderTemplate(template, { t }, off);
    }, 200_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('urlEncode()', () => {
  it('encodes a lone surrogate as U+FFFD', () => {
    expect(urlEncode('a\ud800 \udc00')).toBe('a%EF%BF%BD+%EF%BF%BD');
  });

  it('refuses to grow past the length limit', () => {
    withLength(18, () => {
      expect(urlEncode('ééé')).toBe('%C3%A9'.repeat(3));
    });
    withLength(17, () => {
      expect(() => urlEncode('ééé')).toThrow(LiquidLimitError);
    });
  });
});

describe('urlDecode()', () => {
  it('rejects bytes that are not UTF-8, without quoting them', () => {
    const error = renderFailure('{{ "%FFsecret" | url_decode }}');
    expect(error.message).toBe(
      'Filter "url_decode": Invalid byte sequence in UTF-8 at line 1, column 18'
    );
  });

  it('decodes long input in linear time', () => {
    const ratio = growthRatio((n) => {
      const text = '%'.repeat(n) + '%41'.repeat(n);
      return () => urlDecode(text);
    }, 300_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('base64 filters', () => {
  it('encode the UTF-8 bytes of the text', () => {
    expect(base64Encode('✓ à')).toBe('4pyTIMOg');
    expect(base64Encode('\ud800')).toBe('77+9');
  });

  it('refuse a result past the length limit before encoding', () => {
    withLength(8, () => {
      expect(base64Encode('abcdef')).toBe('YWJjZGVm');
      expect(() => base64Encode('abcdefg')).toThrow(LiquidLimitError);
    });
  });

  it('decode bytes that are not UTF-8 to U+FFFD', () => {
    expect(base64Decode('/w==')).toBe('\ufffd');
  });

  it('keep a byte order mark', () => {
    expect(base64Decode('77u/YQ==')).toBe('\ufeffa');
  });

  it('reject invalid input with a render error, without quoting it', () => {
    const error = renderFailure('{{ "secret" | base64_decode }}');
    expect(error.message).toBe(
      'Filter "base64_decode": Invalid base64 at line 1, column 15'
    );
  });

  it('check long input in linear time', () => {
    const ratio = growthRatio((n) => {
      // A whole number of blocks, so the pattern rather than the length
      // check rejects it.
      const text = `${'AAAA'.repeat(n)}A===`;
      return () => thrown(() => base64Decode(text));
    }, 300_000);
    expect(ratio).toBeLessThan(30);
  });
});

describe('defaultTo()', () => {
  it('reads allow_false from the keyword object', () => {
    const keywords = Object.assign(Object.create(null) as object, {
      allow_false: true,
    });
    expect(defaultTo(false, 'x', keywords)).toBe(false);
    expect(defaultTo(false, 'x', new Map([['allow_false', true]]))).toBe(false);
    expect(defaultTo(false, 'x', [true])).toBe('x');
  });

  it('treats undefined as nil', () => {
    expect(defaultTo(undefined, 'x')).toBe('x');
    expect(defaultTo(new Map(), 'x')).toBe('x');
  });
});

describe('size()', () => {
  it('counts code points, items, entries and integer bytes', () => {
    expect(size('a😀')).toBe(2);
    expect(size(new Map([[1, 2]]))).toBe(1);
    expect(size(2n ** 64n)).toBe(9);
    expect(size(1.5)).toBe(0);
  });
});

describe('string filters with escaping on', () => {
  const x = '<b>&';

  it('escape the result of a filter on plain text', () => {
    expect(renderTemplate('{{ x | upcase }}', { x })).toBe('&lt;B&gt;&amp;');
  });

  it('uppercase the escaped HTML when escape comes first', () => {
    expect(renderTemplate('{{ x | escape | upcase }}', { x })).toBe(
      '&LT;B&GT;&AMP;'
    );
  });

  it('escape an argument before replacing in a safe value', () => {
    const template =
      '{% capture c %}<b>{% endcapture %}{{ c | replace: "<b>", "<i>" }}|{{ c | replace: "b", "<i>" }}';
    expect(renderTemplate(template)).toBe('<b>|<&lt;i&gt;>');
    expect(renderTemplate(template, {}, off)).toBe('<i>|<<i>>');
  });

  it('keep the parts a safe value splits into safe', () => {
    const template =
      '{% capture c %}<b> <i>{% endcapture %}{% assign p = c | split: " " %}{{ p[1] }}';
    expect(renderTemplate(template)).toBe('<i>');
  });

  // The capture holds a&amp;b, and the separator is escaped to &amp; too,
  // so the second part is b rather than amp;b.
  it('escape a string argument when the input is safe, even a separator', () => {
    const template =
      '{% capture c %}{{ x }}{% endcapture %}{% assign p = c | split: "&" %}{{ p.size }}:{{ p[1] }}';
    expect(renderTemplate(template, { x: 'a&b' })).toBe('2:b');
    expect(renderTemplate(template, { x: 'a&b' }, off)).toBe('2:b');
  });
});

describe('decoding filters with escaping on', () => {
  const encoded = { u: '%3Cscript%3E', b: 'PGI+' };
  const capture =
    '{% capture u %}{{ u }}{% endcapture %}{% capture b %}{{ b }}{% endcapture %}';
  function run(template: string) {
    return renderTemplate(capture + template, encoded);
  }

  it.each([
    ['{{ u | url_decode }}', '&lt;script&gt;'],
    ['{{ u | url_decode | escape }}', '&lt;script&gt;'],
    ['{{ u | url_decode | upcase }}', '&lt;SCRIPT&gt;'],
    ['{{ b | base64_decode }}', '&lt;b&gt;'],
    ['{{ b | base64_decode | escape }}', '&lt;b&gt;'],
    ['{{ b | base64_url_safe_decode }}', '&lt;b&gt;'],
    ['{% assign e = u | escape %}{{ e | url_decode }}', '&lt;script&gt;'],
    ['{% assign e = u | escape | url_decode %}{{ e }}', '&lt;script&gt;'],
    ['{% assign e = u | url_decode %}{{ e }}', '&lt;script&gt;'],
    ['{{ u | escape | url_decode }}', '&lt;script&gt;'],
    ['{{ nothing | default: u | url_decode }}', '&lt;script&gt;'],
    [
      '{% assign p = u | split: "," %}{% for x in p %}{{ x | url_decode }}{% endfor %}',
      '&lt;script&gt;',
    ],
  ])('never print raw HTML from %s', (template, printed) => {
    expect(run(template)).toBe(printed);
  });

  it('still print as they are when an escaping filter follows', () => {
    expect(run('{{ u | url_decode | escape }}')).toBe('&lt;script&gt;');
    expect(run('{{ u | url_decode | raw }}')).toBe('<script>');
  });
});

describe('split() with many parts', () => {
  it('counts parts against the length limit for the whole render', () => {
    const limits = { length: 100 };
    const s = Array(51).fill('a').join(',');
    const template =
      '{% assign p = s | split: "," %}{% assign q = s | split: "," %}{{ p.size }}';
    expect(
      renderTemplate(
        '{% assign p = s | split: "," %}{{ p.size }}',
        { s },
        {
          limits,
        }
      )
    ).toBe('51');
    const error = limitFailure(() =>
      renderTemplate(template, { s }, { limits })
    );
    expect(error.limit).toBe('length');
  });

  it('refuses a huge split before building it', () => {
    withLength(5, () => {
      expect(() => split('abcdef', '')).toThrow(LiquidLimitError);
    });
  });

  // Without a limit these assigns exhaust the heap, which kills the process
  // rather than throwing, so they run in a child.
  it('stops repeated splits before they exhaust memory', () => {
    const script = fileURLToPath(
      new URL('../../test/split-memory.mjs', import.meta.url)
    );
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', script],
      { encoding: 'utf8' }
    );
    expect(result.stdout.trim()).toBe('LiquidLimitError');
  }, 60_000);
});

describe('filters that can grow their input', () => {
  it('refuse newline_to_br output past the limit before building it', () => {
    withLength(13, () => {
      expect(newlineToBr('a\nb')).toBe('a<br />\nb');
      expect(() => newlineToBr('a\nb\n')).toThrow(LiquidLimitError);
    });
  });

  it.each([
    ['upcase', upcase, 'FFI'],
    ['downcase', downcase, 'ﬃ'],
    ['capitalize', capitalize, 'Ffi'],
  ])('%s refuses input past the limit before mapping it', (_, fn, mapped) => {
    withLength(3, () => {
      expect(() => fn('abcd')).toThrow(LiquidLimitError);
      expect(fn('ﬃ')).toBe(mapped);
    });
  });

  it('upcase stops a result past the limit at its output', () => {
    const limits = { length: 14 };
    const s = 'ß'.repeat(8);
    const error = limitFailure(() =>
      renderTemplate('x\n{{s|upcase}}', { s }, { limits })
    );
    expect(error.message).toBe('Length exceeded 14 at line 2, column 1');
  });
});

describe('arguments from missing variables', () => {
  it('arrive as nil, so only an argument left out takes the default', () => {
    expect(renderFailure('{{ "abc" | truncate: missing }}').message).toBe(
      'Filter "truncate": Invalid integer at line 1, column 12'
    );
    expect(renderTemplate('{{ "abcdef" | truncate: 4, missing }}')).toBe(
      'abcd'
    );
    expect(renderTemplate('{{ "abcdef" | truncate: 4 }}')).toBe('a...');
  });

  it('reach custom filters as null', () => {
    const seen: unknown[] = [];
    const filters = {
      spy: (...args: unknown[]) => {
        seen.push(args);
        return '';
      },
    };
    renderTemplate(
      '{{ 1 | spy }}{{ 1 | spy: missing }}{{ 1 | spy: a, b, k: missing }}',
      { a: 2 },
      { filters }
    );
    expect(seen[0]).toEqual([1]);
    expect(seen[1]).toEqual([1, null]);
    expect(seen[2]).toEqual([1, 2, null, expect.objectContaining({ k: null })]);
  });
});
