/**
 * A cache of at most `max` entries, and of entries weighing at most
 * `maxWeight` together, that drops the least recently used first. A Map
 * iterates in insertion order, so moving an entry to the end each time it's
 * used leaves the least recently used one first.
 */
export class Lru<K, V> {
  readonly #entries = new Map<K, V>();
  // Apart from the entries, so get() reads only what it returns.
  readonly #weights = new Map<K, number>();
  readonly #max: number;
  readonly #maxWeight: number;
  #weight = 0;

  constructor(max: number, maxWeight = Infinity) {
    this.#max = max;
    this.#maxWeight = maxWeight;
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

  set(key: K, value: V, weight = 0): void {
    this.#delete(key);
    while (
      this.#entries.size > 0 &&
      (this.#entries.size >= this.#max ||
        this.#weight + weight > this.#maxWeight)
    ) {
      this.#delete(this.#entries.keys().next().value as K);
    }
    this.#entries.set(key, value);
    this.#weights.set(key, weight);
    this.#weight += weight;
  }

  #delete(key: K): void {
    if (this.#entries.delete(key)) {
      this.#weight -= this.#weights.get(key) ?? 0;
      this.#weights.delete(key);
    }
  }
}
