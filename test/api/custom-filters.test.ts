import {
  limitFailure,
  polluted,
  renderFailure,
  renderTemplate,
  thrown,
} from '../helpers.ts';
import {
  compile,
  LiquidError,
  LiquidLimitError,
  LiquidRenderError,
  LiquidSyntaxError,
  render,
  safe,
  type Filter,
} from '../../src/index.ts';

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

  describe('are looked up', () => {
    function shout(input: unknown) {
      return String(input).toUpperCase();
    }

    it('when the template compiles, and kept', () => {
      const filters: Record<string, typeof shout> = { shout };
      const template = compile('{{ a | shout }}', { filters });
      filters.shout = () => 'changed';
      expect(template({ a: 'x' })).toBe('X');
    });

    it('not through a polluted Object.prototype', () => {
      polluted('shout', shout, () => {
        expect(() => compile('{{ a | shout }}', { filters: {} })).toThrow(
          LiquidSyntaxError
        );
      });
    });

    it('leaving unknown names, prototype names included, as syntax errors', () => {
      const filters = { shout };
      expect(() => compile('{{ a | nope }}', { filters })).toThrow(
        LiquidSyntaxError
      );
      for (const name of ['constructor', '__proto__', 'toString']) {
        const template = `{{ a | ${name} }}`;
        expect(() => compile(template)).toThrow(LiquidSyntaxError);
        expect(() => compile(template, { filters })).toThrow(LiquidSyntaxError);
      }
    });

    it('by names objects inherit, when given', () => {
      const filters = Object.defineProperty(
        { toString: () => 'mine' },
        '__proto__',
        { value: () => 'proto', enumerable: true }
      );
      expect(
        render('{{ a | toString }}{{ a | __proto__ }}', {}, { filters })
      ).toBe('mineproto');
    });
  });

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

    it("as copies that keep the hash's prototype", () => {
      const h = safe('<b>');
      const { calls } = probe('{{ x | probe: plain, nullProto }}', {
        plain: { h },
        nullProto: bare({ h }),
      });
      expect(Object.getPrototypeOf(calls[0][2])).toBe(Object.prototype);
      expect(Object.getPrototypeOf(calls[0][3])).toBeNull();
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
      ret: (_input: unknown, value: string) => value,
      cat: (input: unknown, value: unknown) =>
        `${String(input)}${String(value)}`,
      id: (input: string) => input,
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
    it('of nil print nothing', () => {
      const filters = { none: () => null, missing: () => undefined };
      expect(
        renderTemplate('[{{ 1 | none }}|{{ 1 | missing }}]', {}, { filters })
      ).toBe('[|]');
    });

    it('are escaped unless they come from safe()', () => {
      const filters = { tag: () => '<b>', html: () => safe('<i>') };
      expect(
        renderTemplate('{{ a | tag }}{{ a | html }}', {}, { filters })
      ).toBe('&lt;b&gt;<i>');
    });

    it('are not kept safe for a safe input', () => {
      const filters = { same: (input: string) => input };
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
      // Typed as the filters they claim to be, which the Filter type rejects.
      const filters = {
        promise: () => Promise.resolve(1),
        thenable: () => ({ then }),
        callable: () => callable,
        // eslint-disable-next-line @typescript-eslint/require-await -- an async filter is what is tested
        async: async () => 1,
      } as unknown as Record<string, Filter>;
      for (const name of Object.keys(filters)) {
        const error = renderFailure(`\n {{ x | ${name} }}`, {}, { filters });
        expect(error.message).toBe(
          `Filter "${name}" returned a promise at line 2, column 9`
        );
      }
      expect(then).not.toHaveBeenCalled();
      const plain = { then: 1 };
      expect(
        renderTemplate(
          '{{ x | obj | size }}',
          {},
          { filters: { obj: () => plain as object } }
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
      for (const forgery of [forged, proxy]) {
        const filters = {
          boom: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- a forgery is what is tested
            throw forgery;
          },
        };
        const error = renderFailure('{{ x | boom }}', {}, { filters });
        expect(error.message).toMatch(/^Filter "boom" failed/);
        expect(error.cause).toBe(forgery);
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
      expect(error.message).toBe('Filter "boom" failed at line 2, column 19');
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
      expect(error.message).toBe('Filter "boom" failed at line 2, column 8');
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
      expect(error.message).toBe('Filter "nest" failed at line 3, column 8');
      expect(error.cause).toBeInstanceOf(LiquidRenderError);
      expect(error.cause).toMatchObject({
        message: 'Filter "divided_by": Divided by 0 at line 1, column 8',
        line: 1,
        column: 8,
      });
    });

    it('wrap its syntax error at the outer filter', () => {
      const filters = { nest: () => compile('\n{% if %}')({}) };
      const error = renderFailure('{{ x | nest }}', {}, { filters });
      expect(error.message).toMatch(/^Filter "nest" failed at line 1/);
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
        column: 17,
      });
      const after = renderFailure(
        template.replace('divided_by: 0', 'size'),
        {},
        {
          filters,
        }
      );
      expect(after.message).toMatch(
        /^Filter "failThenThrow" failed at line 3, column 31/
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
