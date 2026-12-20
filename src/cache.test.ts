import fc from 'fast-check';
import { seed } from '../test/helpers.ts';
import { Cache } from './cache.ts';

describe('Cache', () => {
  it('returns what was set, and undefined for a missing key', () => {
    const cache = new Cache<string, number>(2);
    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBeUndefined();
  });

  it('holds at most max entries, dropping the least recently used', () => {
    const cache = new Cache<number, number>(3);
    for (let i = 0; i < 100; i++) {
      cache.set(i, i);
      expect(cache.size).toBe(Math.min(i + 1, 3));
    }
    expect(cache.get(96)).toBeUndefined();
    expect([97, 98, 99].map((key) => cache.get(key))).toEqual([97, 98, 99]);
  });

  it('keeps an entry that is used while others pass through', () => {
    const cache = new Cache<string, number>(2);
    cache.set('hot', 0);
    for (let i = 0; i < 50; i++) {
      cache.set(`cold${i}`, i);
      expect(cache.get('hot')).toBe(0);
    }
  });

  it('counts a set as a use', () => {
    const cache = new Cache<string, number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 3);
    expect(cache.size).toBe(2);
    cache.set('c', 4);
    expect(cache.get('a')).toBe(3);
    expect(cache.get('b')).toBeUndefined();
  });

  it('holds entries weighing at most maxWeight, dropping the least recently used', () => {
    const cache = new Cache<string, number>(10, 5);
    cache.set('a', 1, 2);
    cache.set('b', 2, 2);
    cache.get('a');
    cache.set('c', 3, 3);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    cache.set('c', 4, 3);
    expect(cache.size).toBe(2);
  });

  it('replaces the weight of an entry set again', () => {
    const cache = new Cache<string, number>(10, 5);
    cache.set('a', 1, 1);
    cache.set('b', 2, 1);
    cache.set('a', 1, 4);
    expect(cache.get('b')).toBe(2);
    cache.set('a', 1, 5);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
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
      }),
      { seed }
    );
  });
});
