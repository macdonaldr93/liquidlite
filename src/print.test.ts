import {
  depthError,
  nested,
  renderError,
  throwingCases,
  withLength,
} from '../test/helpers.ts';
import { compare } from './compare.ts';
import { LiquidLimitError } from './errors.ts';
import { toOutput, toText } from './print.ts';

describe('toOutput()', () => {
  it('prints scalars', () => {
    expect(toOutput(null)).toBe('');
    expect(toOutput(undefined)).toBe('');
    expect(toOutput('a')).toBe('a');
    expect(toOutput(true)).toBe('true');
    expect(toOutput(false)).toBe('false');
    expect(toOutput(5)).toBe('5');
    expect(toOutput(-0)).toBe('0');
    expect(toOutput(1.5)).toBe('1.5');
    expect(toOutput(12345678901234567890n)).toBe('12345678901234567890');
    expect(toOutput(Infinity)).toBe('Infinity');
    expect(toOutput(-Infinity)).toBe('-Infinity');
    expect(toOutput(Number.NaN)).toBe('NaN');
    expect(toOutput({ i: Infinity, j: -Infinity, n: Number.NaN })).toBe(
      '{"i"=>Infinity, "j"=>-Infinity, "n"=>NaN}'
    );
  });

  it('flattens arrays and joins them with nothing', () => {
    expect(toOutput([1, [2, null, [3, [true]]], 'a', []])).toBe('123truea');
    expect(toOutput([1, { a: [4, null] }])).toBe('1{"a"=>[4, nil]}');
    const shared = [1];
    expect(toOutput([shared, shared])).toBe('11');
  });

  it('throws on a recursive array', () => {
    const list: unknown[] = [1];
    list.push([list]);
    expect(renderError(() => toOutput(list)).message).toMatch(
      /^Array contains itself/
    );
  });

  it('throws a depth error for values nested past 100', () => {
    expect(toOutput(nested(100))).toBe('1');
    expect(depthError(() => toOutput(nested(101))).limit).toBe('depth');
    expect(depthError(() => toText(nested(101))).limit).toBe('depth');
    expect(
      depthError(() => toOutput(nested(101, (inner) => ({ a: inner })))).limit
    ).toBe('depth');
  });

  it('throws a depth error for a toLiquid that returns a new wrapper', () => {
    class Wrapper {
      toLiquid() {
        return { inner: new Wrapper() };
      }
    }
    expect(depthError(() => toOutput(new Wrapper())).limit).toBe('depth');
    expect(depthError(() => toOutput([new Wrapper()])).limit).toBe('depth');
  });

  it('wraps anything thrown in LiquidRenderError', () => {
    const boom = new Error('secret');
    for (const [, value] of throwingCases(boom)) {
      for (const fn of [toOutput, toText]) {
        expect(renderError(() => fn(value)).cause).toBeInstanceOf(Error);
      }
    }
  });

  it('prints hashes as {key=>value} pairs', () => {
    expect(
      toOutput({
        k: 1,
        n: [1, { z: null }],
        f: 1.5,
        t: true,
        b: 12345678901234567890n,
        e: {},
        l: [],
        u: undefined,
      })
    ).toBe(
      '{"k"=>1, "n"=>[1, {"z"=>nil}], "f"=>1.5, "t"=>true, "b"=>12345678901234567890, "e"=>{}, "l"=>[], "u"=>nil}'
    );
    expect(
      toOutput(
        new Map<unknown, unknown>([
          [1, 2],
          [null, 'x'],
        ])
      )
    ).toBe('{1=>2, nil=>"x"}');
  });

  it('escapes quotes, controls and #{ in strings inside hashes', () => {
    expect(
      toOutput({
        'a"b': 'q"\\',
        c: '\u0000\u0001\u0007\b\t\n\u000b\f\r\u001b\u001f\u007f\u0085\u009f\u00a0é\u2028\u2029😀',
        d: '#{x} #$x #@x #x',
      })
    ).toBe(
      [
        String.raw`{"a\"b"=>"q\"\\", "c"=>"\u0000\u0001\a\b\t\n\v\f\r\e\u001F\u007F\u0085\u009F`,
        '\u00a0é',
        String.raw`\u2028\u2029`,
        '😀',
        String.raw`", "d"=>"\#{x} \#$x \#@x #x"}`,
      ].join('')
    );
  });

  it('prints {...} and [...] for a hash or array that contains itself', () => {
    const hash: Record<string, unknown> = { x: 1 };
    hash.self = hash;
    expect(toOutput(hash)).toBe('{"x"=>1, "self"=>{...}}');
    const list: unknown[] = [1];
    list.push(list);
    expect(toOutput({ l: list })).toBe('{"l"=>[1, [...]]}');
    const shared = { a: 1 };
    expect(toOutput({ p: shared, q: shared })).toBe(
      '{"p"=>{"a"=>1}, "q"=>{"a"=>1}}'
    );
  });

  it('converts a Date, alone or nested, to its ISO string', () => {
    const date = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(toOutput(date)).toBe('2026-01-02T03:04:05.000Z');
    expect(toOutput([date])).toBe('2026-01-02T03:04:05.000Z');
    expect(toOutput({ d: date })).toBe('{"d"=>"2026-01-02T03:04:05.000Z"}');
  });

  it('prints functions as nil without calling them', () => {
    const logout = vi.fn(() => 'logged out');
    const user = { name: 'N', logout };
    expect(toOutput(user)).toBe('{"name"=>"N", "logout"=>nil}');
    expect(toOutput([user, logout])).toBe('{"name"=>"N", "logout"=>nil}');
    expect(toOutput(logout)).toBe('');
    expect(toText(logout)).toBe('');
    expect(toText([logout])).toBe('[nil]');
    expect(logout).not.toHaveBeenCalled();
  });

  it('prints a function that returns itself in a hash as nil', () => {
    function f(): unknown {
      return { f };
    }
    expect(toText(f)).toBe('');
    expect(toText(f())).toBe('{"f"=>nil}');
  });

  it('prints other class instances with toString', () => {
    class Tag {
      toString() {
        return 'tag';
      }
    }
    expect(toOutput(new Tag())).toBe('tag');
  });

  it('wraps a throwing toString, toJSON or getter', () => {
    const boom = new Error('secret');
    function throws(): never {
      throw boom;
    }
    for (const value of [
      new (class {
        toString = throws;
      })(),
      [
        new (class {
          toJSON = throws;
        })(),
      ],
      {
        get x() {
          return throws();
        },
      },
    ]) {
      const error = renderError(() => toOutput(value));
      expect(error.cause).toBe(boom);
      expect(error.message).not.toContain('secret');
    }
  });
});

describe('toText()', () => {
  it('prints arrays in inspect form, unflattened', () => {
    expect(toText([1, 'a', null, [2]])).toBe('[1, "a", nil, [2]]');
    expect(toText('a')).toBe('a');
    expect(toText(null)).toBe('');
  });
});

describe('the length limit on inspected strings', () => {
  it('inspects text as long as the limit', () => {
    withLength(9, () => {
      expect(toText(['ab"c'])).toBe('["ab\\"c"]');
    });
  });

  it('rejects a longer string before escaping it', () => {
    withLength(4, () => {
      const long = '"'.repeat(5);
      expect(() => toText([long])).toThrow(LiquidLimitError);
      expect(() => toOutput({ k: long })).toThrow(LiquidLimitError);
      expect(() => compare('contains', 'x', { k: long })).toThrow(
        LiquidLimitError
      );
    });
  });

  it('rejects inspect form that grows past the limit from short strings', () => {
    withLength(10, () => {
      const short = ['abcd', 'abcd', 'abcd'];
      expect(() => toText(short)).toThrow(LiquidLimitError);
      expect(() => toOutput({ k: short })).toThrow(LiquidLimitError);
      expect(() => toOutput({ a: 'abcd', b: 'abcd' })).toThrow(
        LiquidLimitError
      );
    });
  });
});
