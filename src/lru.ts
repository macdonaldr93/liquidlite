/**
 * A cache of at most `max` entries that drops the least recently used first.
 * A Map iterates in insertion order, so moving an entry to the end each time
 * it's used leaves the least recently used one first.
 */
export class Lru<K, V> {
  readonly #entries = new Map<K, V>();
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    const value = this.#entries.get(key);
    if (value !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    const entries = this.#entries;
    entries.delete(key);
    if (entries.size >= this.#max) {
      entries.delete(entries.keys().next().value as K);
    }
    entries.set(key, value);
  }
}
