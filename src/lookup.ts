import { isOwnError, LiquidLimitError, LiquidRenderError } from './errors.ts';
import { isSafe, unwrapSafe } from './escape.ts';
import type { Command, Expr, Key } from './expression.ts';
import { addItems, limits, meter, position, spend } from './limits.ts';
import { bitLength, WholeFloat } from './numbers.ts';
import { codePoints, isPair } from './text.ts';
import {
  firstEntry,
  get,
  hashKeys,
  hashSize,
  instance,
  isHash,
  isPlainObject,
  newWalk,
  Range,
  resolve,
  type Walk,
  walkInto,
} from './values.ts';

const MISSING = Symbol('missing');

/**
 * What `key` holds in `object` itself, or MISSING. Object keys are checked
 * with Object.hasOwn, so no template-supplied name reaches a prototype.
 */
function ownEntry(object: unknown, key: unknown): unknown {
  if (isPlainObject(object)) {
    return typeof key === 'string' && Object.hasOwn(object, key)
      ? resolve(object[key], object)
      : MISSING;
  }
  if (Array.isArray(object)) {
    return Number.isInteger(key)
      ? resolve(object.at(key as number), object)
      : MISSING;
  }
  return object instanceof Map && object.has(key)
    ? resolve(object.get(key), object)
    : MISSING;
}

type CommandName = Command['command'];

function find(object: unknown, key: unknown, command: boolean): unknown {
  const found = ownEntry(object, key);
  if (found !== MISSING) return found;
  return command && (key === 'first' || key === 'last' || key === 'size')
    ? applyCommand(object, key)
    : undefined;
}

/** A safe value's first, last and size are its text's. */
export function applyCommand(object: unknown, key: CommandName): unknown {
  const value = unwrapSafe(object);
  if (typeof value === 'string') return textCommand(value, key);
  if (Array.isArray(value)) return listCommand(value, key);
  if (value instanceof Range) {
    return key === 'size'
      ? value.length
      : key === 'first'
        ? value.from
        : value.to;
  }
  if (isHash(value)) {
    if (key === 'size') return hashSize(value);
    return key === 'first' ? firstEntry(value) : undefined;
  }
  return key === 'size' ? numberSize(value) : undefined;
}

function textCommand(text: string, key: CommandName): string | number {
  if (key === 'size') {
    spend(text.length);
    return codePoints(text);
  }
  return key === 'first'
    ? text.slice(0, isPair(text, 0) ? 2 : 1)
    : text.slice(isPair(text, text.length - 2) ? -2 : -1);
}

function listCommand(list: unknown[], key: CommandName): unknown {
  return key === 'size'
    ? list.length
    : resolve(list.at(key === 'first' ? 0 : -1), list);
}

/** An integer's size is its byte count, at least 8. */
function numberSize(value: unknown): number | undefined {
  if (Number.isSafeInteger(value)) return 8;
  if (typeof value !== 'bigint') return undefined;
  return Math.max(8, Math.ceil(bitLength(value) / 8));
}

/**
 * Looks up `key` in `object`, giving undefined (nil) when nothing is there.
 * - Objects match own keys only; Maps match any key.
 * - Arrays take integer indexes, with negatives counting from the end.
 * - `command` marks a dotted size, first or last, which applies when no key
 *   has the name.
 * - A function found is called with its owner as `this`, and a class
 *   instance becomes its toLiquid(), falling back to toJSON().
 * - Anything these throw becomes a LiquidRenderError.
 */
export function lookup(
  object: unknown,
  key: unknown,
  command = false
): unknown {
  try {
    return find(object, key, command);
  } catch (cause) {
    throw isOwnError(cause)
      ? cause
      : new LiquidRenderError('Lookup failed', position, { cause });
  }
}

/**
 * Looks up a variable: `root` in `scope`, then each key in turn, as lookup()
 * does. `evaluate` gives the value of a computed key, given `context`.
 * `plainScope` says the caller has found `scope` to be a plain object, or
 * the loop slots, whose own key `root` is then read whatever its type.
 */
// eslint-disable-next-line max-lines-per-function, max-params -- the hottest path, and slower split
export function lookupPath<C>(
  scope: object,
  root: unknown,
  keys: Key[],
  evaluate: (expr: Expr, context: C) => unknown,
  context: C,
  plainScope: boolean
): unknown {
  let value: unknown = scope;
  // Lookups dominate render time, so string keys skip lookup(). `plain`
  // marks a value already found to be a plain object, with no template or
  // data code run since.
  let plain = plainScope;
  for (let i = -1; i < keys.length; i++) {
    const key = i < 0 ? root : keys[i];
    if (typeof key !== 'string' && !(i < 0 && plainScope)) {
      value = lookupKey(value, key, i < 0, evaluate, context);
      plain = false;
      continue;
    }
    // A name, or the index of a loop slot, read as a name is.
    const name = key as string;
    try {
      if (!plain && !isPlainObject(value)) {
        value = mapEntry(value, name);
        continue;
      }
      const object = value as Record<string, unknown>;
      const found = Object.hasOwn(object, name) ? object[name] : undefined;
      plain = !Array.isArray(found) && isPlainObject(found);
      value = plain ? found : classifyFound(found, object);
    } catch (cause) {
      throw isOwnError(cause)
        ? cause
        : new LiquidRenderError('Lookup failed', position, { cause });
    }
  }
  return value;
}

/** Looks up a key that isn't a name: a computed root, an index, a command or a computed key. */
function lookupKey<C>(
  value: unknown,
  key: unknown,
  isRoot: boolean,
  evaluate: (expr: Expr, context: C) => unknown,
  context: C
): unknown {
  if (isRoot || typeof key === 'number') return lookup(value, key);
  if ('command' in (key as object)) {
    return lookup(value, (key as Command).command, true);
  }
  const name = evaluate(key as Expr, context);
  spend(0);
  return lookup(value, name);
}

function mapEntry(value: unknown, key: string): unknown {
  return !Array.isArray(value) && value instanceof Map && value.has(key)
    ? resolve(value.get(key), value)
    : undefined;
}

/** As resolve(), for a value found that isn't a plain object. */
function classifyFound(found: unknown, owner: object): unknown {
  if (typeof found === 'function') return resolve(found, owner);
  return Array.isArray(found) ||
    found instanceof Map ||
    typeof found !== 'object' ||
    found === null
    ? found
    : instance(found);
}

/** What a for loop visits, in the order it visits them. */
export interface Items {
  readonly length: number;
  at(index: number): unknown;
}

/**
 * The items a for loop visits, from index `start` up to `end`: an array's
 * elements, a range's integers, or a hash's [key, value] pairs. A non-empty
 * string or safe value is one item whatever the indexes, and the item a safe
 * value gives stays safe. Anything else has none.
 * Neither index may be negative. Only the first `most` items are copied, so
 * a huge or hostile collection costs no more than the passes it gets;
 * `length` still counts them all.
 */
export function loopItems(
  collection: unknown,
  start: number,
  end: number,
  reversed: boolean,
  most: number
): Items {
  try {
    if (typeof collection === 'string' || isSafe(collection)) {
      return unwrapSafe(collection) === '' ? [] : [collection];
    }
    const all = collectionOf(collection);
    const span = Math.min(end, all.length) - start;
    // Infinity less an Infinity offset is NaN, which holds nothing.
    const length = span > 0 ? span : 0;
    if (all instanceof Range) return rangeItems(all, start, length, reversed);
    const copied = Math.min(length, most);
    const items = reversed
      ? all.slice(start + length - copied, start + length).reverse()
      : all.slice(start, start + copied);
    return { length, at: (index) => items[index] };
  } catch (cause) {
    throw isOwnError(cause)
      ? cause
      : new LiquidRenderError('Reading a collection failed', position, {
          cause,
        });
  }
}

/** Items a loop can copy a stretch of. */
interface Sliceable {
  readonly length: number;
  slice(from: number, to: number): unknown[];
}

/** A hash's items are its [key, value] pairs. */
function collectionOf(collection: unknown): Sliceable | Range {
  return Array.isArray(collection) || collection instanceof Range
    ? collection
    : isHash(collection)
      ? hashPairs(collection)
      : [];
}

/**
 * A hash's pairs, made only for the stretch a loop copies, since a wide
 * hash's pairs can take far more memory than its keys.
 */
function hashPairs(hash: object): Sliceable {
  const keys = hashKeys(hash);
  return {
    length: keys.length,
    slice(from, to) {
      meter.workSpent += to - from;
      return keys.slice(from, to).map((key) => [key, get(hash, key)]);
    },
  };
}

function rangeItems(
  range: Range,
  start: number,
  length: number,
  reversed: boolean
): Items {
  return {
    length,
    at: (index) => range.at(start + (reversed ? length - 1 - index : index)),
  };
}

/**
 * The items an array filter works on: an array's elements with nested arrays
 * spread in place, a range's integers, nothing for nil, or else the value
 * itself, a hash included. No one call reads more items than the length
 * limit, so data that shares nested arrays can't spread without bound.
 */
export function itemsOf(input: unknown): unknown[] {
  if (input == null) return [];
  if (input instanceof Range) {
    if (input.length > limits.length) {
      throw new LiquidLimitError('length', limits.length, position);
    }
    return rangeList(input);
  }
  if (!Array.isArray(input)) return [input];
  const items: unknown[] = [];
  spreadItems(input, items, newWalk());
  return items;
}

function spreadItems(list: unknown[], items: unknown[], walk: Walk): void {
  if (!walkInto(walk, list)) {
    throw new LiquidRenderError('Array contains itself', position);
  }
  for (const element of list) {
    const item = resolve(element, list);
    if (Array.isArray(item)) spreadItems(item, items, walk);
    else items.push(item);
  }
  walk.seen.pop();
}

/** Counted before it is built, so a huge range fails rather than hangs. */
function rangeArray(range: Range): unknown[] {
  if (addItems(range.length)) {
    throw new LiquidLimitError('length', limits.length, position);
  }
  return rangeList(range);
}

/**
 * A range's integers, charged for first at one unit per 64-bit word of each,
 * since every one is a new BigInt as long as the bounds and enough of them
 * fill the heap, which no error can recover from.
 */
function rangeList(range: Range): unknown[] {
  const { length, from, to } = range;
  spend(
    typeof from === 'bigint'
      ? length * ((Math.max(bitLength(from), bitLength(to)) >> 6) + 1)
      : length
  );
  return Array.from({ length }, (_, index) => range.at(index));
}

/**
 * `value` as a custom filter receives it: safe values as their HTML, whole
 * floats as numbers and ranges as arrays, inside arrays and hashes too. An
 * array or hash is copied only when something in it changes, and is left as
 * it is where it holds itself.
 */
export function toPlainJs(value: unknown, walk?: Walk): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (isSafe(value)) return value.html;
  if (value instanceof WholeFloat) return value.valueOf();
  if (value instanceof Range) return rangeArray(value);
  const list = Array.isArray(value);
  return list || isHash(value)
    ? plainCollection(value, list, walk ?? newWalk())
    : value;
}

/** An array, or a hash if not `list`, as toPlainJs() gives it. */
function plainCollection(value: object, list: boolean, inner: Walk): unknown {
  const children = walkInto(inner, value);
  if (!children) return value;
  let changed = false;
  const copy: unknown[] = [];
  for (const child of children) {
    const pair = child as [unknown, unknown];
    const item = list ? child : pair[1];
    const plainItem = toPlainJs(item, inner);
    changed ||= !Object.is(plainItem, item);
    copy.push(list ? plainItem : [pair[0], plainItem]);
  }
  inner.seen.pop();
  if (!changed) return value;
  return list ? copy : plainHash(value, copy as [unknown, unknown][]);
}

/** A hash like `hash` holding `pairs`. */
function plainHash(hash: object, pairs: [unknown, unknown][]): object {
  if (hash instanceof Map) return new Map(pairs);
  const copy = Object.fromEntries(pairs as [string, unknown][]);
  return Object.getPrototypeOf(hash) === null
    ? (Object.setPrototypeOf(copy, null) as object)
    : copy;
}
