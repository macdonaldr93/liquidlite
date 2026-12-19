import { Lru } from './lru.ts';

describe('Lru', () => {
  it('returns what was set, and undefined for a missing key', () => {
    const lru = new Lru<string, number>(2);
    lru.set('a', 1);
    expect(lru.get('a')).toBe(1);
    expect(lru.get('b')).toBeUndefined();
  });

  it('holds at most max entries, dropping the least recently used', () => {
    const lru = new Lru<number, number>(3);
    for (let i = 0; i < 100; i++) {
      lru.set(i, i);
      expect(lru.size).toBe(Math.min(i + 1, 3));
    }
    expect(lru.get(96)).toBeUndefined();
    expect([97, 98, 99].map((key) => lru.get(key))).toEqual([97, 98, 99]);
  });

  it('keeps an entry that is used while others pass through', () => {
    const lru = new Lru<string, number>(2);
    lru.set('hot', 0);
    for (let i = 0; i < 50; i++) {
      lru.set(`cold${i}`, i);
      expect(lru.get('hot')).toBe(0);
    }
  });

  it('counts a set as a use', () => {
    const lru = new Lru<string, number>(2);
    lru.set('a', 1);
    lru.set('b', 2);
    lru.set('a', 3);
    expect(lru.size).toBe(2);
    lru.set('c', 4);
    expect(lru.get('a')).toBe(3);
    expect(lru.get('b')).toBeUndefined();
  });

  it('holds keys weighing at most maxWeight, dropping the least recently used', () => {
    const lru = new Lru<string, number>(10, 5, (key) => key.length);
    lru.set('aa', 1);
    lru.set('bb', 2);
    lru.get('aa');
    lru.set('ccc', 3);
    expect(lru.get('bb')).toBeUndefined();
    expect(lru.get('aa')).toBe(1);
    expect(lru.get('ccc')).toBe(3);
    lru.set('ccc', 4);
    expect(lru.size).toBe(2);
  });
});
