/**
 * A cache of at most `max` entries, and of entries weighing at most
 * `maxWeight` together, emptied whenever the next entry would pass either.
 * Emptying costs recompiling what was kept, but leaves get() a plain Map
 * lookup and set() no order to keep. An entry set again adds its weight
 * again, so the total can only overstate what is kept.
 */
export class Cache<K, V> extends Map<K, V> {
  readonly #max: number;
  readonly #maxWeight: number;
  #weight = 0;

  constructor(max: number, maxWeight = Infinity) {
    super();
    this.#max = max;
    this.#maxWeight = maxWeight;
  }

  override set(key: K, value: V, weight = 0): this {
    if (
      (this.size >= this.#max && !this.has(key)) ||
      this.#weight + weight > this.#maxWeight
    ) {
      this.clear();
      this.#weight = 0;
    }
    this.#weight += weight;
    return super.set(key, value);
  }
}
