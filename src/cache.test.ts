import fc from 'fast-check';
import { Cache } from './cache.ts';

describe('Cache', () => {
  it('returns what was set, and undefined for a missing key', () => {
    const cache = new Cache<string, number>(2);
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBeUndefined();
  });

  it('empties itself when a new key would pass max entries', () => {
    const cache = new Cache<string, number>(3);
    for (const key of ['a', 'b', 'c']) cache.set(key, 0);
    cache.get('a');
    cache.set('d', 1);
    expect([...cache.keys()]).toEqual(['d']);
  });

  it('keeps its entries when a key it holds is set again', () => {
    const cache = new Cache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3);
    expect([...cache]).toEqual([
      ['a', 3],
      ['b', 2],
    ]);
  });

  it('empties itself when an entry would pass maxWeight', () => {
    const cache = new Cache<string, number>(10, 5);
    cache.set('a', 1, 2);
    cache.set('b', 2, 2);
    cache.set('c', 3, 3);
    expect([...cache.keys()]).toEqual(['c']);
  });

  it('adds the weight each time a key is set', () => {
    const cache = new Cache<string, number>(10, 5);
    cache.set('a', 1, 1);
    cache.set('b', 2, 2);
    cache.set('a', 1, 2);
    expect(cache.size).toBe(2);
    cache.set('a', 1, 1);
    expect([...cache.keys()]).toEqual(['a']);
  });

  it('never holds more than max entries, and keeps the one just set', () => {
    const sets = fc.array(
      fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 5 })),
      { maxLength: 200 }
    );
    fc.assert(
      fc.property(sets, (entries) => {
        const cache = new Cache<number, number>(4, 10);
        for (const [key, weight] of entries) {
          cache.set(key, -key, weight);
          expect(cache.size).toBeLessThanOrEqual(4);
          expect(cache.get(key)).toBe(-key);
        }
      })
    );
  });
});
