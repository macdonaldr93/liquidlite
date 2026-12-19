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

  it('holds entries weighing at most maxWeight, dropping the least recently used', () => {
    const lru = new Lru<string, number>(10, 5);
    lru.set('a', 1, 2);
    lru.set('b', 2, 2);
    lru.get('a');
    lru.set('c', 3, 3);
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe(1);
    expect(lru.get('c')).toBe(3);
    lru.set('c', 4, 3);
    expect(lru.size).toBe(2);
  });

  it('weighs an entry again each time it is set', () => {
    const lru = new Lru<string, number>(10, 5);
    lru.set('a', 1, 1);
    lru.set('b', 2, 1);
    lru.set('a', 1, 4);
    expect(lru.get('b')).toBe(2);
    lru.set('a', 1, 5);
    expect(lru.get('b')).toBeUndefined();
    expect(lru.get('a')).toBe(1);
  });
});
