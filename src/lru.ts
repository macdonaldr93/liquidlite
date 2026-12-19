/**
 * A cache of at most `max` entries, and of keys weighing at most `maxWeight`
 * together, that drops the least recently used first. A Map iterates in
 * insertion order, so moving an entry to the end each time it's used leaves
 * the least recently used one first.
 */
export class Lru<K, V> {
  readonly #entries = new Map<K, V>();
  readonly #max: number;
  readonly #maxWeight: number;
  readonly #weigh: (key: K) => number;
  #weight = 0;

  constructor(
    max: number,
    maxWeight = Infinity,
    weigh: (key: K) => number = () => 0
  ) {
    this.#max = max;
    this.#maxWeight = maxWeight;
    this.#weigh = weigh;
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
    this.#delete(key);
    const weight = this.#weigh(key);
    while (
      this.#entries.size > 0 &&
      (this.#entries.size >= this.#max ||
        this.#weight + weight > this.#maxWeight)
    ) {
      this.#delete(this.#entries.keys().next().value as K);
    }
    this.#entries.set(key, value);
    this.#weight += weight;
  }

  #delete(key: K): void {
    if (this.#entries.delete(key)) this.#weight -= this.#weigh(key);
  }
}
