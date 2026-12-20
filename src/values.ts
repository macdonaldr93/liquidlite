import { LiquidLimitError } from './errors.ts';
import { limits, meter, position, spend } from './limits.ts';
import { bigText, narrow, numberText, WholeFloat } from './numbers.ts';

/** An integer range, such as `(1..3)`. A reversed range holds nothing. */
export class Range {
  declare readonly from: number | bigint;
  declare readonly to: number | bigint;

  constructor(from: number | bigint, to: number | bigint) {
    // Bounds share a type so they can be subtracted.
    const big = typeof from === 'bigint' || typeof to === 'bigint';
    this.from = big ? BigInt(from) : from;
    this.to = big ? BigInt(to) : to;
  }

  /** How many integers it holds, exactly. */
  get size(): number | bigint {
    const { from, to } = this;
    return typeof from === 'bigint' && to >= from
      ? narrow((to as bigint) - from + 1n)
      : this.length;
  }

  /** How many integers it holds; imprecise past 2^53. */
  get length(): number {
    const { from, to } = this;
    const length =
      typeof from === 'bigint'
        ? Number((to as bigint) - from) + 1
        : (to as number) - from + 1;
    return Math.max(length, 0);
  }

  /** The integer `index` places after the first. */
  at(index: number): number | bigint {
    const { from } = this;
    return typeof from === 'bigint' ? from + BigInt(index) : from + index;
  }

  toString(): string {
    return `${scalarText(this.from)}..${scalarText(this.to)}`;
  }
}

/** What reading text costs, or nothing for another value. */
export function textCost(value: unknown): number {
  return typeof value === 'string' ? value.length : 0;
}

/**
 * An object made by a literal or Object.create(null). Anything else could
 * hand over keys from its prototype.
 */
export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/** A Liquid hash: a plain or null-prototype object, or a Map. */
export function isHash(value: unknown): value is object {
  return value instanceof Map || isPlainObject(value);
}

/**
 * A hash's keys. Listing keys takes time in their number, so it costs that
 * much: measured, an object's take about twelve item reads each, as a wide
 * object's keys are sorted into insertion order, and a Map's about one.
 */
export function hashKeys(hash: object): unknown[] {
  const keys = hash instanceof Map ? [...hash.keys()] : Object.keys(hash);
  // Checked at once, as listing can't be priced before it is done.
  spend(hash instanceof Map ? keys.length : keys.length * 12);
  return keys;
}

export function hashSize(hash: object): number {
  return hash instanceof Map ? hash.size : hashKeys(hash).length;
}

/** Pairs from keys, as Object.entries takes about three times as long. */
function entries(hash: object): [unknown, unknown][] {
  return hashKeys(hash).map((key) => [key, get(hash, key)]);
}

/** A hash's first [key, value] pair. A Map's is found without the rest. */
export function firstEntry(hash: object): [unknown, unknown] | undefined {
  if (hash instanceof Map) return hash.entries().next().value;
  const [key] = hashKeys(hash);
  return key === undefined ? undefined : [key, get(hash, key)];
}

export function has(hash: object, key: unknown): boolean {
  return hash instanceof Map
    ? hash.has(key)
    : typeof key === 'string' && Object.hasOwn(hash, key);
}

export function get(hash: object, key: unknown): unknown {
  return hash instanceof Map
    ? hash.get(key)
    : (hash as Record<string, unknown>)[key as string];
}

/** Functions are only called by an explicit lookup; elsewhere they are nil. */
export function isNil(value: unknown): boolean {
  return value == null || typeof value === 'function';
}

/** A class instance becomes its toLiquid(), falling back to toJSON(). */
export function convert(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'function' ? undefined : value;
  }
  return Array.isArray(value) || isHash(value) ? value : instance(value);
}

export function instance(value: object): unknown {
  const { toLiquid, toJSON } = value as Record<string, unknown>;
  return typeof toLiquid === 'function'
    ? (toLiquid.call(value) as unknown)
    : typeof toJSON === 'function'
      ? (toJSON.call(value) as unknown)
      : value;
}

export function resolve(value: unknown, owner: unknown): unknown {
  return convert(
    typeof value === 'function'
      ? (value as (this: unknown) => unknown).call(owner)
      : value
  );
}

/**
 * The arrays and hashes a walk is inside, and how many items it has read.
 * Calls that share a walk read no more items together than the length
 * limit, so data that shares nested arrays or holds many large hashes
 * can't take exponential or quadratic time.
 */
export interface Walk {
  seen: unknown[];
  read: number;
}

export function newWalk(): Walk {
  return { seen: [], read: 0 };
}

/**
 * Counts `count` more items read on `walk`. Holes count, so a sparse array
 * can't make a walk loop for billions of steps.
 */
export function readItems(walk: Walk, count: number): void {
  meter.workSpent += count;
  if ((walk.read += count) > limits.length) {
    throw new LiquidLimitError('length', limits.length, position);
  }
}

/** Steps `walk` into `node`, one level deeper. */
export function descend(walk: Walk, node: unknown): void {
  if (walk.seen.push(node) > limits.depth) {
    throw new LiquidLimitError('depth', limits.depth, position);
  }
}

/**
 * Steps `walk` into an array or hash, giving its items or [key, value]
 * pairs, or undefined when the walk is already inside it. Checking lets
 * one that holds itself stop cleanly rather than recurse until the stack
 * overflows.
 */
export function walkInto(walk: Walk, node: object): unknown[] | undefined {
  if (walk.seen.includes(node)) return undefined;
  descend(walk, node);
  const children: unknown[] = Array.isArray(node) ? node : entries(node);
  readItems(walk, children.length);
  return children;
}

/** Only nil and false are falsy. */
export function truthy(value: unknown): boolean {
  return value != null && value !== false;
}

export function isNumber(
  value: unknown
): value is number | bigint | WholeFloat {
  return (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value instanceof WholeFloat
  );
}

export function scalarText(value: unknown): string {
  return typeof value === 'number'
    ? numberText(value)
    : typeof value === 'bigint'
      ? bigText(value)
      : String(value);
}
