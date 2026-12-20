interface Entry<V> {
  item: V;
  weight: number;
  /** The clock reading when it was last set or got. */
  used: number;
}

/**
 * A cache of at most `max` entries, and of entries weighing at most
 * `maxWeight` together, that drops the least recently used first. get()
 * only stamps the entry it finds, and set() searches for the oldest stamp
 * when it must drop one, which costs far less than the compile that led to
 * the set.
 */
export class Cache<K, V> {
  readonly #entries = new Map<K, Entry<V>>();
  readonly #max: number;
  readonly #maxWeight: number;
  #weight = 0;
  #clock = 0;

  constructor(max: number, maxWeight = Infinity) {
    this.#max = max;
    this.#maxWeight = maxWeight;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: K): V | undefined {
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    entry.used = ++this.#clock;
    return entry.item;
  }

  /** Sets `key`, replacing the weight it had. */
  set(key: K, item: V, weight = 0): void {
    this.#delete(key);
    while (
      this.#entries.size > 0 &&
      (this.#entries.size >= this.#max ||
        this.#weight + weight > this.#maxWeight)
    ) {
      this.#delete(this.#leastRecentlyUsed());
    }
    this.#entries.set(key, { item, weight, used: ++this.#clock });
    this.#weight += weight;
  }

  #leastRecentlyUsed(): K {
    let oldest: K | undefined;
    let used = Infinity;
    for (const [key, entry] of this.#entries) {
      if (entry.used < used) {
        oldest = key;
        used = entry.used;
      }
    }
    return oldest as K;
  }

  #delete(key: K): void {
    const entry = this.#entries.get(key);
    if (entry !== undefined) {
      this.#entries.delete(key);
      this.#weight -= entry.weight;
    }
  }
}
