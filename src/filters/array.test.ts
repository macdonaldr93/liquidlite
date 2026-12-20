import {
  bestTime,
  growthRatio,
  limitFailure,
  renderFailure,
  renderTemplate,
  thrown,
  withLength,
} from '../../test/helpers.ts';
import { safe } from '../escape.ts';
import { LiquidLimitError, LiquidRenderError } from '../errors.ts';
import { Range } from '../values.ts';
import { concat, join, map, sort, sortNatural, sum, uniq } from './array.ts';

const off = { escape: false };

/** Renders with escaping off, so only the filters' results are seen. */
function run(template: string, variables?: object) {
  return renderTemplate(template, variables, off);
}

describe('array filters on Maps', () => {
  const m = new Map<unknown, unknown>([
    ['k', 'v'],
    [1, 'one'],
  ]);

  it('treat a Map input as one item', () => {
    expect(run('{{ m | first | join: "=" }}|{{ m | size }}', { m })).toBe(
      'k=v|2'
    );
    expect(
      run('{{ m | reverse | size }}|{{ m | map: "k" | join }}', { m })
    ).toBe('1|v');
    expect(
      run('{{ m | where: "k", "v" | size }}|{{ m | has: 1 }}', { m })
    ).toBe('1|true');
  });

  it('read Map items by any key', () => {
    const items = [new Map([['n', 2]]), new Map([['n', 1]]), new Map()];
    expect(
      run(
        '{{ items | sort: "n" | map: "n" | join: "," }}|{{ items | sum: "n" }}',
        {
          items,
        }
      )
    ).toBe('1,2,|3');
    expect(run('{{ items | find_index: "n", 1 }}', { items })).toBe('1');
  });
});

describe('property access', () => {
  class Product {
    title = 'own';
    get price(): number {
      return this.title.length;
    }
  }

  it('reads only own entries, as lookups do', () => {
    const items = [new Product(), Object.create({ title: 'inherited' })];
    expect(run('{{ items | map: "title" | join: "," }}', { items })).toBe(',');
    expect(run('{{ items | map: "price" | join: "," }}', { items })).toBe(',');
  });

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'gives nil for %s',
    (name) => {
      const items = [{ a: 1 }, Object.create(null) as object];
      const template = `{{ items | map: "${name}" | size }}|{{ items | where: "${name}" | size }}|{{ items | find: "${name}" }}|{{ items | uniq: "${name}" | size }}|{{ items | sum: "${name}" }}|{{ items | sort: "${name}" | size }}`;
      expect(run(template, { items })).toBe('2|0||1|0|2');
    }
  );

  it('calls functions found, with their owner as this', () => {
    const owner = {
      name: 'n',
      label(this: { name: string }) {
        return this.name;
      },
    };
    expect(run('{{ items | map: "label" | join }}', { items: [owner] })).toBe(
      'n'
    );
    expect(run('{{ items | first }}', { items: [() => 'called'] })).toBe(
      'called'
    );
  });

  it('converts items with toLiquid() before reading them', () => {
    const item = { toLiquid: () => ({ a: 'converted' }) };
    const items = [
      new (class {
        toLiquid() {
          return { a: 'converted' };
        }
      })(),
      item,
    ];
    expect(run('{{ items | map: "a" | join: "," }}', { items })).toBe(
      'converted,'
    );
  });

  it('gives an integer item its bit, however far the index', () => {
    expect(run('{{ n | map: 1 | join: "," }}', { n: [2, -1, 1n] })).toBe(
      '1,1,0'
    );
    expect(
      run('{{ n | map: i | join: "," }}', { n: [1, -1], i: 10n ** 20n })
    ).toBe('0,1');
  });

  it('rejects an index that is not finite, for integers as for text', () => {
    for (const i of [Infinity, -Infinity, NaN]) {
      for (const n of [[5], [5n], ['ab']]) {
        const error = renderFailure('{{ n | map: i }}', { n, i });
        expect(error.message).toMatch(/^Filter "map": Invalid integer/);
      }
    }
  });

  it('selects from text only by substring or index', () => {
    for (const property of ['true', 'nil']) {
      const error = renderFailure(`{{ s | map: ${property} }}`, { s: ['ab'] });
      expect(error.message).toMatch(
        /^Filter "map": Can't select that property/
      );
    }
  });

  it('carries no data in its error', () => {
    const error = renderFailure('{{ n | map: "<secret>" }}', { n: [1] });
    expect(error.message).not.toContain('secret');
    expect(error.message).toMatch(/^Filter "map": Can't select that property/);
  });
});

describe('recursive and deep arrays', () => {
  const recursive: unknown[] = [1];
  recursive.push(recursive);

  it.each(['join', 'sort', 'reverse', 'uniq', 'sum', 'map: "a"', 'concat: a'])(
    'fail cleanly in %s',
    (call) => {
      const error = renderFailure(`{{ a | ${call} }}`, { a: recursive });
      const name = call.split(':')[0];
      expect(error.message).toMatch(
        new RegExp(
          `^Filter "${name}": Array contains itself at line 1, column 8$`
        )
      );
    }
  );

  it('still give their first and last items', () => {
    expect(run('{{ a | first }}|{{ a | last | size }}', { a: recursive })).toBe(
      '1|2'
    );
  });

  it('stop at the depth limit', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 200; i++) deep = [deep];
    const error = limitFailure(() => run('{{ a | join }}', { a: deep }));
    expect(error.limit).toBe('depth');
  });
});

describe('hostile data', () => {
  const boom = new Error('boom');
  function throws(): never {
    throw boom;
  }

  it.each([
    [
      'a throwing getter',
      [
        {
          get a() {
            return throws();
          },
        },
      ],
    ],
    [
      'a throwing toLiquid',
      [
        new (class {
          toLiquid = throws;
        })(),
      ],
    ],
    [
      'a throwing toJSON',
      [
        new (class {
          toJSON = throws;
        })(),
      ],
    ],
    ['a Proxy get trap', new Proxy([1, 2], { get: throws })],
    ['a Proxy prototype trap', [new Proxy({}, { getPrototypeOf: throws })]],
  ])('turns %s into a LiquidRenderError', (_, items) => {
    for (const call of ['map: "a"', 'where: "a"', 'sort: "a"', 'sum: "a"']) {
      const error = thrown(() => run(`{{ items | ${call} }}`, { items }));
      expect(error).toBeInstanceOf(LiquidRenderError);
    }
  });

  it('turns a getter that throws mid-sort into a LiquidRenderError', () => {
    let reads = 0;
    const items = [3, 1, 2].map((n) => ({
      get n() {
        if (++reads > 2) throw boom;
        return n;
      },
    }));
    const error = renderFailure('{{ items | sort: "n" }}', { items });
    expect(error.cause).toBe(boom);
  });
});

describe('sort()', () => {
  it('keeps tied items in input order, as a deliberately stable sort', () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ k: i % 2, i }));
    const evens = Array.from({ length: 10 }, (_, i) => i * 2);
    const odds = evens.map((i) => i + 1);
    expect(
      run('{{ items | sort: "k" | map: "i" | join: "," }}', { items })
    ).toBe([...evens, ...odds].join(','));
    expect(sortNatural(['A', 'a', 'a', 'A', 'b', 'B'])).toEqual([
      'A',
      'a',
      'a',
      'A',
      'b',
      'B',
    ]);
  });

  it('fails for types that do not order, whatever their positions', () => {
    for (const items of [
      [1, 'a'],
      ['a', 1],
      [1, 2, 3, 'a', 4],
      [true, false],
      [{ a: 1 }, { a: 2 }],
      [1, NaN],
    ]) {
      expect(() => sort(items)).toThrow("Can't sort mixed types");
    }
  });

  it('orders numbers of every kind, and puts nil last', () => {
    expect(sort([2n, null, 1.5, -1, 10n ** 30n, undefined, 0])).toEqual([
      -1,
      0,
      1.5,
      2n,
      10n ** 30n,
      null,
      undefined,
    ]);
  });

  it('sorts large arrays in linear-logarithmic time', () => {
    function numbers(n: number) {
      return Array.from({ length: n }, (_, i) => (i * 7919) % 100_003);
    }
    expect((sort(numbers(1000)) as number[])[0]).toBe(0);
    const ratio = growthRatio((n) => {
      const items = numbers(n);
      return () => sort(items);
    }, 20_000);
    // n log n grows a little faster than linear; quadratic would give 100.
    expect(ratio).toBeLessThan(40);
  });

  it('sorts text by code point', () => {
    expect(sort(['\uffff', '😀', 'z'])).toEqual(['z', '\uffff', '😀']);
    expect(sortNatural(['\uffff', '😀', 'Z'])).toEqual(['Z', '\uffff', '😀']);
  });
});

describe('uniq()', () => {
  it('treats values == finds equal as one', () => {
    expect(
      uniq([1, 1n, 'a', 'a', null, undefined, 10n ** 30n, 10n ** 30n])
    ).toEqual([1, 'a', null, 10n ** 30n]);
    expect(
      uniq([
        { a: 1 },
        new Map([['a', 1]]),
        { a: [1] },
        { a: [1n] },
        new Range(1, 2),
        new Range(1, 2),
      ])
    ).toEqual([{ a: 1 }, { a: [1] }, new Range(1, 2)]);
  });

  it('finds duplicates among many primitives in linear time', () => {
    function items(n: number) {
      return Array.from({ length: 2 * n }, (_, i) => i % n);
    }
    expect(uniq(items(1000))).toHaveLength(1000);
    const ratio = growthRatio((n) => {
      const list = items(n);
      return () => uniq(list);
    }, 20_000);
    expect(ratio).toBeLessThan(30);
  });

  it('charges work for every pair of objects it compares', () => {
    class Item {
      id: number;
      constructor(id: number) {
        this.id = id;
      }
    }
    const items = Array.from({ length: 2000 }, (_, i) => new Item(i));
    const tags = Array.from({ length: 2000 }, (_, i) => ({
      tags: Array<number>(i).fill(0),
    }));
    const limits = { work: 100_000 };
    for (const [template, variables] of [
      ['{{ items | uniq | size }}', { items }],
      ['{{ items | uniq: "tags" | size }}', { items: tags }],
    ] as const) {
      const error = limitFailure(() =>
        renderTemplate(template, variables, { limits })
      );
      expect(error.limit).toBe('work');
    }
  });

  it('caps the entries its comparisons of hashes visit', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ i }));
    withLength(10_000, () => {
      expect(uniq(items)).toHaveLength(100);
    });
    withLength(1_000, () => {
      expect(() => uniq(items)).toThrow(LiquidLimitError);
    });
  });
});

describe('comparisons of large or shared data', () => {
  function bigHashes(count: number) {
    return Array.from({ length: count }, (_, i) => {
      const hash: Record<string, number> = {};
      for (let key = 0; key < 200; key++) hash[`k${key}`] = key;
      hash.z = i;
      return hash;
    });
  }

  it('stop uniq on many large hashes within one budget', () => {
    withLength(1_000_000, () => {
      const fewer = bigHashes(1000);
      const more = bigHashes(2000);
      expect(() => uniq(fewer)).toThrow(LiquidLimitError);
      const ratio =
        bestTime(() => thrown(() => uniq(more)), 7) /
        bestTime(() => thrown(() => uniq(fewer)), 7);
      expect(ratio).toBeLessThan(3);
    });
  });

  /** An array `levels` deep, each level holding the one below twice. */
  function dag(levels: number): unknown[] {
    let list: unknown[] = [1, 2];
    for (let i = 0; i < levels; i++) list = [list, list];
    return list;
  }

  it('compare a shared sub-array once', () => {
    // Comparing every path would spend the length budget, as distinct copies
    // do below, so rendering at all shows the sub-array was compared once.
    const k = dag(30);
    const items = [{ k }, { k }];
    expect(
      run('{{ items | sort: "k" | size }}|{{ items | uniq | size }}', { items })
    ).toBe('2|1');
  });

  // Comparing these copies pair by pair would take minutes.
  it('stop comparing distinct copies of shared data quickly', () => {
    const items = [{ k: dag(30) }, { k: dag(30) }];
    for (const template of ['{{ items | sort: "k" }}', '{{ items | uniq }}']) {
      const start = performance.now();
      const error = limitFailure(() => run(template, { items }));
      expect(performance.now() - start).toBeLessThan(10_000);
      expect(error.limit).toBe('length');
    }
  });
});

describe('join()', () => {
  it('checks the length of the result before building it', () => {
    withLength(10, () => {
      expect(join(['ab', 'cd', 'ef'], '--')).toBe('ab--cd--ef');
      expect(() => join(['ab', 'cd', 'ef'], '---')).toThrow(LiquidLimitError);
    });
    const many = Array.from({ length: 1000 }, () => '');
    expect(() => join(many, 'x'.repeat(100_000))).toThrow(LiquidLimitError);
  });
});

describe('sum()', () => {
  it('adds BigInts exactly, and floats as decimals', () => {
    expect(sum([2n ** 64n, 1])).toBe(2n ** 64n + 1n);
    expect(String(sum([0.1, 0.2, '0.3']))).toBe('0.6');
    expect(String(sum([Infinity, 1]))).toBe('Infinity');
  });
});

describe('filters that make arrays', () => {
  it('count the items they create toward the length limit', () => {
    withLength(5, () => {
      expect(() => concat([1, 2, 3], [4, 5, 6])).toThrow(LiquidLimitError);
    });
    withLength(5, () => {
      expect(map([{}, {}, {}], 'a')).toHaveLength(3);
      expect(() => map([{}, {}, {}], 'a')).toThrow(LiquidLimitError);
    });
  });

  it('count nothing for items they only read', () => {
    withLength(5, () => {
      for (let i = 0; i < 10; i++) {
        expect(join([1, 2, 3], '')).toBe('123');
        expect(sum([1, 2, 3])).toBe(6);
      }
    });
    const template =
      '{% for i in (1..100) %}{% assign j = a | join: "" %}{% assign n = a | sum %}{% endfor %}{{ j.size }}|{{ n }}';
    const a = Array.from({ length: 1000 }, () => 1);
    expect(
      renderTemplate(template, { a }, { ...off, limits: { length: 50_000 } })
    ).toBe('1000|1000');
  });

  it('read no more items in one call than the length limit', () => {
    withLength(5, () => {
      expect(() => map(new Range(1, 6), 'a')).toThrow(LiquidLimitError);
      expect(() =>
        join([
          [1, 2, 3],
          [4, 5, 6],
        ])
      ).toThrow(LiquidLimitError);
    });
  });

  it('refuse a huge range before building it', () => {
    // Building the range first would run out of memory, so the error alone
    // shows it was refused.
    expect(() => sum(new Range(1, 10 ** 15))).toThrow(LiquidLimitError);
  });

  it('stop arrays doubled by assigns before they exhaust memory', () => {
    const template =
      '{% assign x = "a" | split: "," %}{% for i in (1..40) %}{% assign x = x | concat: x %}{% endfor %}{{ x.size }}';
    const error = limitFailure(() => run(template));
    expect(error.limit).toBe('length');
  });

  it('stop data that shares nested arrays from spreading without bound', () => {
    let shared: unknown = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
    for (let i = 0; i < 9; i++) shared = Array(10).fill(shared);
    const error = limitFailure(() => run('{{ a | sum }}', { a: shared }));
    expect(error.limit).toBe('length');
  });
});

describe('join with escaping on and hostile data', () => {
  it('turns a throwing length or item into a LiquidRenderError', () => {
    const items: unknown[] = [];
    Object.defineProperty(items, 0, {
      get() {
        throw new Error('secret');
      },
    });
    const length = new Proxy([1], {
      get(target, key) {
        if (key === 'length') throw new Error('secret');
        return Reflect.get(target, key) as unknown;
      },
    });
    for (const a of [items, length]) {
      for (const options of [undefined, off]) {
        const error = renderFailure('{{ a | join }}', { a }, options);
        expect(error.message).not.toContain('secret');
      }
    }
  });

  it("reads each item once, so a getter can't pass for safe", () => {
    let reads = 0;
    const items: unknown[] = [];
    Object.defineProperty(items, 0, {
      enumerable: true,
      get: () => (reads++ === 0 ? safe('ok') : '<script>'),
    });
    expect(renderTemplate('{{ a | join }}', { a: items })).toBe('ok');
    expect(reads).toBe(1);
  });
});

describe('array filters with escaping on', () => {
  const capture =
    '{% capture c %}<b> <i>{% endcapture %}{% assign p = c | split: " " %}';

  it('escape the items join gives', () => {
    expect(renderTemplate('{{ a | join: ", " }}', { a: ['<b>', 'a&'] })).toBe(
      '&lt;b&gt;, a&amp;'
    );
  });

  it('keep each part of a split safe value as it was through join', () => {
    expect(renderTemplate(`${capture}{{ p | join: "" }}`)).toBe('<b><i>');
    expect(renderTemplate(`${capture}{{ p | join: " & " }}`)).toBe(
      '<b> &amp; <i>'
    );
  });

  it('escape the separator when the input is safe', () => {
    expect(
      renderTemplate('{% capture c %}<b>{% endcapture %}{{ c | join: "<" }}')
    ).toBe('<b>');
    expect(
      renderTemplate(
        '{% capture c %}<b>{% endcapture %}{{ c | split: "" | join: "<" }}'
      )
    ).toBe('<&lt;b&lt;>');
  });

  it('escape the plain items of a join that has safe ones', () => {
    const a = [safe('&amp;'), '<i>'];
    expect(renderTemplate('{{ a | join }}', { a })).toBe('&amp; &lt;i&gt;');
    expect(renderTemplate('{{ a | join }}', { a }, off)).toBe('&amp; <i>');
  });

  it('escape a printed array result per item', () => {
    expect(renderTemplate('{{ a | sort }}', { a: ['<i>', '<b>'] })).toBe(
      '&lt;b&gt;&lt;i&gt;'
    );
    expect(renderTemplate(`${capture}{{ p | reverse }}`)).toBe('<i><b>');
    expect(renderTemplate(`${capture}{{ p | sort | first }}`)).toBe('<b>');
  });

  it('escape a safe array that other filters print in inspect form', () => {
    expect(renderTemplate(`${capture}{{ p | append: "" }}`)).toBe(
      '[&quot;&lt;b&gt;&quot;, &quot;&lt;i&gt;&quot;]'
    );
  });

  it('join safe items as text with escaping off', () => {
    expect(
      renderTemplate(
        '{{ a | join: "&" }}',
        { a: [safe('<b>'), safe('<i>')] },
        off
      )
    ).toBe('<b>&<i>');
  });
});
